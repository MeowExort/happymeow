/**
 * Подпевание: слушаем музыку, находим начала нот и их высоту и мяукаем на эту же ноту
 * в кошачьей октаве.
 *
 * Источники звука:
 *  - системный звук: то, что играет компьютер (музыка, видео). Его снимает приложение
 *    (src-tauri/src/listen.rs) и присылает сюда кусками; микрофон не нужен.
 *  - демо-песенка: встроенная мелодия, чтобы проверить пение без музыки.
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import type { Voice } from '../sound/meow';
import { detectPitch, OnsetDetector, spectralFlux, toCatRange } from './analysis';
import { PcmAnalyser, type HeardNote } from './listener';

export type SingSource = 'system' | 'demo';

/** Где окно кота оставляет окну настроек причину, по которой не вышло подпевать. */
export const SING_ERROR_KEY = 'happymeow.singError';

export interface SingerEvents {
  /** Кот мяукнул в такт. strength 0..1. */
  onNote: (strength: number, freq: number) => void;
  onError?: (message: string) => void;
  /** Доля такта: кот качается. `index` растёт с каждой долей, `period` — длина доли, мс. */
  onBeat?: (index: number, period: number) => void;
  /** Резкий громкий звук, когда петь нельзя (кот смотрит видео). */
  onStartle?: () => void;
  /** Громкость услышанного звука (0..1) и темп, если он слышен. Несколько раз в секунду. */
  onLevel?: (level: number, bpm: number | null) => void;
}

/** Короткая мелодия собственного сочинения (ноты MIDI и длительности в долях). */
const DEMO_TUNE: [number, number][] = [
  [67, 1],
  [67, 1],
  [69, 1],
  [71, 1],
  [72, 2],
  [71, 1],
  [69, 1],
  [67, 2],
  [64, 1],
  [65, 1],
  [67, 2],
  [0, 1],
  [72, 1],
  [74, 1],
  [76, 2],
  [74, 1],
  [72, 1],
  [71, 2],
  [69, 1],
  [67, 1],
  [72, 3],
  [0, 1],
];
const DEMO_BPM = 112;

export class Singer {
  private enabled = false;
  /** Подпевание включено в настройках (демо-песенка его временно прерывает). */
  private wanted = false;
  private source: SingSource = 'system';
  /** Для демо: анализатор Web Audio (демо играет сам браузер). */
  private analyser: AnalyserNode | null = null;
  private inputNode: AudioNode | null = null;
  /** Для системного звука: разбор отсчётов, которые присылает приложение. */
  private pcm: PcmAnalyser | null = null;
  private listening = false;
  private timer: number | null = null;
  private prevSpectrum: Float32Array<ArrayBuffer> | null = null;
  private detector = new OnsetDetector();
  private demoStartsAt = 0;
  private demoEndsAt = 0;
  private lastMeow = -Infinity;
  private lastBeat = -Infinity;
  private beatIndex = 0;
  private lastLevelReport = 0;
  /** Можно ли сейчас мяукать (например, не во время фильма). */
  canSing: () => boolean = () => true;

  constructor(
    private voice: Voice,
    private events: SingerEvents,
  ) {}

  setEnabled(on: boolean): void {
    this.wanted = on;
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) void this.start();
    else this.stop();
  }

  /** Сыграть демо-песенку и подпевать ей. */
  async playDemo(): Promise<void> {
    this.stop();
    this.enabled = true;
    this.source = 'demo';
    const ctx = this.voice.context;
    await ctx.resume();
    const analyser = this.makeAnalyser(ctx);
    const bus = ctx.createGain();
    bus.gain.value = 0.35;
    bus.connect(ctx.destination);
    bus.connect(analyser);
    this.inputNode = bus;
    const beat = 60 / DEMO_BPM;
    let t = ctx.currentTime + 0.3;
    this.demoStartsAt = performance.now() + 300;
    for (const [midi, beats] of DEMO_TUNE) {
      if (midi > 0) pluck(ctx, bus, 440 * Math.pow(2, (midi - 69) / 12), t, beat * beats * 0.9);
      t += beat * beats;
    }
    this.demoEndsAt = performance.now() + (t - ctx.currentTime) * 1000 + 500;
    this.loop();
  }

  /** Слушать звук компьютера. Звуковой движок браузера здесь не нужен. */
  private async start(): Promise<void> {
    this.source = 'system';
    const pcm = new PcmAnalyser((note) => this.heard(note));
    this.pcm = pcm;
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (chunk) => {
      if (this.pcm !== pcm) return;
      try {
        pcm.pushChunk(chunk);
      } catch (e) {
        // Иначе в настройках была бы вечная «Тишина» без объяснений.
        this.stop();
        this.enabled = false;
        this.events.onError?.(`Не удалось разобрать звук компьютера: ${String(e)}`);
      }
    };
    this.listening = true;
    try {
      await invoke('start_listening', { onAudio: channel });
    } catch (e) {
      this.listening = false;
      this.stop();
      this.enabled = false;
      this.events.onError?.(String(e));
      return;
    }
    if (!this.enabled || this.pcm !== pcm) {
      this.stop();
      return;
    }
    this.loop();
  }

  /** Услышали начало ноты в системном звуке: подпеваем, но не на каждую. */
  private heard(note: HeardNote): void {
    const pcm = this.pcm;
    if (!pcm) return;
    if (!this.canSing()) {
      // Кот смотрит видео: на резкий громкий звук только вздрагивает.
      if (note.strength > 0.9) this.events.onStartle?.();
      return;
    }
    if (note.strength < 0.45 || note.time - this.lastMeow < 650) return;
    const tempo = pcm.tempo();
    if (tempo && tempo.confidence > 0.3) {
      // Ритм слышен: мяукаем только на долю, а не между ними.
      const period = 60000 / tempo.bpm;
      const phase = (((note.time - tempo.lastBeat) % period) + period) % period;
      if (Math.min(phase, period - phase) > 90) return;
    }
    if (Math.random() > 0.75) return;
    this.sing(note.strength, note.pitch);
  }

  private makeAnalyser(ctx: AudioContext): AnalyserNode {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    this.analyser = analyser;
    this.prevSpectrum = null;
    this.detector = new OnsetDetector();
    return analyser;
  }

  private loop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 15);
  }

  private tick(): void {
    const now = performance.now();
    if (this.source === 'system') {
      this.tickSystem(now);
      return;
    }
    const analyser = this.analyser;
    if (!analyser) return;
    if (now > this.demoEndsAt) {
      this.stop();
      if (this.wanted) this.setEnabled(true);
      return;
    }
    // Темп демо известен заранее: качаемся ровно в такт.
    const period = 60000 / DEMO_BPM;
    if (now >= this.demoStartsAt) {
      const k = Math.floor((now - this.demoStartsAt) / period);
      this.beat(this.demoStartsAt + k * period, period);
    }
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(spectrum);
    // Смотрим только на полосу, где живут мелодия и ударные (примерно до 5 кГц).
    const band = spectrum.subarray(0, Math.floor(spectrum.length * 0.23));
    if (this.prevSpectrum) {
      const strength = this.detector.push(spectralFlux(this.prevSpectrum, band), now);
      if (strength !== null) {
        // Высоту берём чуть позже начала ноты, когда звук устоялся.
        window.setTimeout(() => {
          const a = this.analyser;
          if (!a) return;
          const samples = new Float32Array(a.fftSize);
          a.getFloatTimeDomainData(samples);
          this.sing(strength, detectPitch(samples, a.context.sampleRate));
        }, 35);
      }
    }
    this.prevSpectrum = band.slice();
  }

  private tickSystem(now: number): void {
    const pcm = this.pcm;
    if (!pcm) return;
    const tempo = pcm.tempo(now);
    const loud = pcm.level > 0.004;
    if (now - this.lastLevelReport > 200) {
      this.lastLevelReport = now;
      const bpm = tempo && tempo.confidence > 0.3 && loud ? Math.round(tempo.bpm) : null;
      this.events.onLevel?.(pcm.level, bpm);
    }
    if (!tempo || tempo.confidence <= 0.3 || !loud) return;
    const period = 60000 / tempo.bpm;
    const k = Math.floor((now - tempo.lastBeat) / period);
    this.beat(tempo.lastBeat + k * period, period);
  }

  /** Доля в момент `at`: сообщаем один раз, если она только что наступила. */
  private beat(at: number, period: number): void {
    const now = performance.now();
    if (now - at > 80 || at - this.lastBeat < period * 0.5) return;
    this.lastBeat = at;
    this.beatIndex++;
    this.events.onBeat?.(this.beatIndex, period);
  }

  private sing(strength: number, freq: number | null): void {
    const pitch = toCatRange(freq ?? 520 + Math.random() * 200);
    const duration = 0.22 + strength * 0.25;
    this.lastMeow = performance.now();
    this.voice.meow({ pitch, duration, sung: true, short: duration < 0.3 });
    // Собственное мяуканье тоже звучит из колонок: его не слушаем.
    if (this.source === 'system') this.pcm?.mute(performance.now() + duration * 1000 + 120);
    this.events.onNote(strength, pitch);
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.inputNode?.disconnect();
    this.inputNode = null;
    this.analyser = null;
    this.pcm = null;
    if (this.listening) {
      this.listening = false;
      void invoke('stop_listening').catch(() => {});
    }
    if (this.source === 'system') this.events.onLevel?.(0, null);
    if (this.source === 'demo') this.enabled = false;
  }
}

/** Простой «щипковый» инструмент для демо-мелодии. */
function pluck(ctx: AudioContext, dest: AudioNode, freq: number, at: number, dur: number): void {
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(0.9, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(g).connect(dest);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}
