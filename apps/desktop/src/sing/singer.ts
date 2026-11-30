/**
 * Подпевание: слушаем музыку, находим ведущую ноту и коротко мяукаем её в кошачьей октаве
 * на доли, фразами с паузами. Заодно держим ровные часы доли, по ним кот кивает.
 *
 * Источники:
 *  - системный звук: то, что играет компьютер (музыка, видео). Его снимает приложение
 *    (src-tauri/src/listen.rs) и присылает сюда кусками; микрофон не нужен.
 *  - демо-песенка: встроенная мелодия, чтобы проверить пение без музыки.
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import type { Voice } from '../sound/meow';
import type { Tempo } from './analysis';
import { BeatClock, type BeatState } from './beat';
import { MusicGate, Phrases, SYLLABLE_MS } from './gate';
import { PcmAnalyser, type HeardOnset } from './listener';
import { catFreq, type MelodyEvent } from './melody';

export type SingSource = 'system' | 'demo';

/** Где окно кота оставляет окну настроек причину, по которой не вышло подпевать. */
export const SING_ERROR_KEY = 'happymeow.singError';

/** После такой паузы октаву выбираем заново, мс. */
const PHRASE_GAP = 3000;

export interface SingerEvents {
  /** Кот начал слог. strength 0..1. */
  onNote: (strength: number, freq: number) => void;
  /** Кот запел или замолчал. */
  onSinging?: (on: boolean) => void;
  onError?: (message: string) => void;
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
  private demoBus: GainNode | null = null;
  private demoTimers: number[] = [];
  private demoStartsAt = 0;
  private demoEndsAt = 0;
  /** Для системного звука: разбор отсчётов, которые присылает приложение. */
  private pcm: PcmAnalyser | null = null;
  private listening = false;
  /** Слышно ли в захвате самого кота (тогда, пока он поёт, не слушаем). */
  private hearsSelf = true;
  private timer: number | null = null;
  private clock = new BeatClock();
  private lastTempo: Tempo | null = null;
  private gate = new MusicGate();
  private phrases = new Phrases();
  /** Нота, которая сейчас звучит в музыке (класс 0..11), и её сила. */
  private heard: { pitchClass: number; strength: number } | null = null;
  private singing = false;
  private singingUntil = -Infinity;
  private lastNoteAt = -Infinity;
  private freq: number | null = null;
  private lastLevelReport = 0;
  /** Можно ли сейчас петь (например, не во время фильма). */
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

  /** Где сейчас доля: по ней кот кивает. null — ритма нет. */
  beat(now = performance.now()): BeatState | null {
    if (!this.enabled) return null;
    if (this.source === 'demo') {
      const periodMs = 60000 / DEMO_BPM;
      if (now < this.demoStartsAt) return null;
      return { position: (now - this.demoStartsAt) / periodMs, periodMs };
    }
    if (!this.pcm || this.pcm.level <= 0.004) return null;
    return this.clock.state(now);
  }

  /** Сыграть демо-песенку и подпевать ей: ноты известны заранее. */
  async playDemo(): Promise<void> {
    this.stop();
    this.enabled = true;
    this.source = 'demo';
    const ctx = this.voice.context;
    await ctx.resume();
    const bus = ctx.createGain();
    bus.gain.value = 0.35;
    bus.connect(ctx.destination);
    this.demoBus = bus;
    const beat = 60 / DEMO_BPM;
    let delay = 0.3;
    this.demoStartsAt = performance.now() + delay * 1000;
    const at = (seconds: number, run: () => void) =>
      this.demoTimers.push(window.setTimeout(run, seconds * 1000));
    for (const [midi, beats] of DEMO_TUNE) {
      const length = beat * beats;
      if (midi > 0) {
        const t = ctx.currentTime + delay;
        pluck(ctx, bus, 440 * Math.pow(2, (midi - 69) / 12), t, length * 0.9);
        at(delay, () => this.syllable(midi % 12, 0.7, SYLLABLE_MS[1]));
      }
      delay += length;
    }
    this.demoEndsAt = performance.now() + delay * 1000 + 500;
    this.loop();
  }

  /** Слушать звук компьютера. Звуковой движок браузера здесь не нужен. */
  private async start(): Promise<void> {
    this.source = 'system';
    const pcm = new PcmAnalyser(
      (onset) => this.heardOnset(onset),
      (event) => this.heardMelody(event),
    );
    this.pcm = pcm;
    this.clock.reset();
    this.forget();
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
      this.hearsSelf = await invoke<boolean>('start_listening', { onAudio: channel });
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

  private heardOnset(onset: HeardOnset): void {
    // Кот смотрит видео: на резкий громкий звук только вздрагивает.
    if (!this.canSing() && onset.strength > 0.9) this.events.onStartle?.();
  }

  private heardMelody(event: MelodyEvent): void {
    this.heard =
      event.kind === 'note' ? { pitchClass: event.pitchClass, strength: event.strength } : null;
  }

  /** Спеть один короткий слог. */
  private syllable(pitchClass: number, strength: number, lengthMs: number): void {
    const now = performance.now();
    if (now - this.lastNoteAt > PHRASE_GAP) this.freq = null;
    this.freq = catFreq(pitchClass, this.freq);
    this.lastNoteAt = now;
    this.voice.meow({ pitch: this.freq, duration: lengthMs / 1000, sung: true, short: true });
    this.singingUntil = now + lengthMs;
    this.setSinging(true);
    this.events.onNote(strength, this.freq);
    // Себя слышно в захвате: пока поём, не слушаем.
    if (this.source === 'system' && this.hearsSelf) this.pcm?.mute(now + lengthMs + 120);
  }

  /** Музыка кончилась: забыть ритм, ноту и фразу. */
  private forget(): void {
    this.gate.reset();
    this.clock.reset();
    this.phrases.reset();
    this.heard = null;
    this.lastTempo = null;
  }

  private setSinging(on: boolean): void {
    if (on === this.singing) return;
    this.singing = on;
    this.events.onSinging?.(on);
  }

  private loop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 30);
  }

  private tick(): void {
    const now = performance.now();
    if (this.singing && now > this.singingUntil) this.setSinging(false);
    if (this.source === 'demo') {
      if (now > this.demoEndsAt) {
        this.stop();
        if (this.wanted) this.setEnabled(true);
      }
      return;
    }
    const pcm = this.pcm;
    if (!pcm) return;
    if (now - pcm.loudAt < 100) this.gate.loud(now);
    if (this.gate.silence(now)) {
      pcm.forget();
      this.forget();
    }
    const tempo = pcm.tempo(now);
    const loud = pcm.level > 0.004;
    if (tempo !== this.lastTempo) {
      this.lastTempo = tempo;
      if (loud) {
        this.clock.update(tempo, now);
        this.gate.tempo(tempo, now);
      }
    }
    if (now - this.lastLevelReport > 200) {
      this.lastLevelReport = now;
      const bpm = tempo && tempo.confidence > 0.3 && loud ? Math.round(tempo.bpm) : null;
      this.events.onLevel?.(pcm.level, bpm);
    }
    this.maybeSing(now);
  }

  private maybeSing(now: number): void {
    const beat = this.clock.state(now);
    if (!beat || !this.heard || !this.gate.isMusic(now)) return;
    if (!this.canSing()) return;
    const length = this.phrases.next(beat.position, beat.periodMs, now);
    if (length !== null) this.syllable(this.heard.pitchClass, this.heard.strength, length);
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    for (const t of this.demoTimers) window.clearTimeout(t);
    this.demoTimers = [];
    this.setSinging(false);
    this.demoBus?.disconnect();
    this.demoBus = null;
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
