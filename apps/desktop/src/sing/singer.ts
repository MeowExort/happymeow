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

export type SingSource = 'system' | 'demo';

/** Где окно кота оставляет окну настроек причину, по которой не вышло подпевать. */
export const SING_ERROR_KEY = 'happymeow.singError';

export interface SingerEvents {
  /** Кот мяукнул в такт. strength 0..1. */
  onNote: (strength: number, freq: number) => void;
  onError?: (message: string) => void;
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
  private analyser: AnalyserNode | null = null;
  private inputNode: AudioNode | null = null;
  private listening = false;
  /** Когда в AudioContext начнётся следующий присланный кусок звука. */
  private nextAt = 0;
  private timer: number | null = null;
  private prevSpectrum: Float32Array<ArrayBuffer> | null = null;
  private detector = new OnsetDetector();
  private demoEndsAt = 0;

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
    for (const [midi, beats] of DEMO_TUNE) {
      if (midi > 0) pluck(ctx, bus, 440 * Math.pow(2, (midi - 69) / 12), t, beat * beats * 0.9);
      t += beat * beats;
    }
    this.demoEndsAt = performance.now() + (t - ctx.currentTime) * 1000 + 500;
    this.loop();
  }

  private async start(): Promise<void> {
    this.source = 'system';
    const ctx = this.voice.context;
    await ctx.resume();
    const analyser = this.makeAnalyser(ctx);
    // Анализатор должен быть подключён к выходу, чтобы звук через него шёл,
    // но сами куски не слышны: громкость ноль.
    const silent = ctx.createGain();
    silent.gain.value = 0;
    analyser.connect(silent).connect(ctx.destination);
    this.inputNode = silent;
    this.nextAt = 0;
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (chunk) => this.feed(analyser, chunk);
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
    if (!this.enabled || this.analyser !== analyser) {
      this.stop();
      return;
    }
    this.loop();
  }

  /** Кусок системного звука: частота (u32) и отсчёты f32. Ставим в очередь за предыдущим. */
  private feed(analyser: AnalyserNode, chunk: ArrayBuffer): void {
    if (this.analyser !== analyser || chunk.byteLength <= 4) return;
    const ctx = analyser.context;
    const rate = new DataView(chunk).getUint32(0, true);
    const samples = new Float32Array(chunk, 4, (chunk.byteLength - 4) >> 2);
    const buffer = ctx.createBuffer(1, samples.length, rate);
    buffer.copyToChannel(samples, 0);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(analyser);
    // Если отстали или убежали вперёд (система притормозила), начинаем очередь заново.
    const now = ctx.currentTime;
    if (this.nextAt < now || this.nextAt > now + 0.5) this.nextAt = now + 0.05;
    node.start(this.nextAt);
    this.nextAt += buffer.duration;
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
    const analyser = this.analyser;
    if (!analyser) return;
    if (this.source === 'demo' && performance.now() > this.demoEndsAt) {
      this.stop();
      if (this.wanted) this.setEnabled(true);
      return;
    }
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(spectrum);
    // Смотрим только на полосу, где живут мелодия и ударные (примерно до 5 кГц).
    const band = spectrum.subarray(0, Math.floor(spectrum.length * 0.23));
    const now = performance.now();
    if (this.prevSpectrum) {
      const strength = this.detector.push(spectralFlux(this.prevSpectrum, band), now);
      if (strength !== null) {
        // Высоту берём чуть позже начала ноты, когда звук устоялся.
        window.setTimeout(() => this.sing(strength), 35);
      }
    }
    this.prevSpectrum = band.slice();
  }

  private sing(strength: number): void {
    const analyser = this.analyser;
    if (!analyser) return;
    const samples = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(samples);
    const freq = detectPitch(samples, analyser.context.sampleRate);
    const pitch = toCatRange(freq ?? 520 + Math.random() * 200);
    const duration = 0.22 + strength * 0.25;
    this.voice.meow({ pitch, duration, sung: true, short: duration < 0.3 });
    // Собственное мяуканье тоже звучит из колонок: его не слушаем.
    if (this.source === 'system') this.detector.mute(performance.now() + duration * 1000 + 80);
    this.events.onNote(strength, pitch);
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.inputNode?.disconnect();
    this.inputNode = null;
    this.analyser = null;
    if (this.listening) {
      this.listening = false;
      void invoke('stop_listening').catch(() => {});
    }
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
