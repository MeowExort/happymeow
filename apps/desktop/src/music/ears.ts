/**
 * Кот слушает музыку: ловит ритм и ведёт ровные часы доли, по ним он качает головой.
 *
 * Источники:
 *  - системный звук: то, что играет компьютер. Его снимает приложение
 *    (src-tauri/src/listen.rs) и присылает сюда кусками; микрофон не нужен.
 *  - демо-мелодия: встроенная, чтобы посмотреть на качание без музыки.
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import type { Voice } from '../sound/meow';
import type { Tempo } from './analysis';
import { BeatClock, type BeatState } from './beat';
import { CONFIDENT, MusicGate } from './gate';
import { PcmAnalyser } from './listener';

/** Где окно кота оставляет окну настроек причину, по которой не вышло слушать. */
export const SING_ERROR_KEY = 'happymeow.singError';

export interface EarsEvents {
  onError?: (message: string) => void;
  /** Резкий громкий звук. */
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

export class Ears {
  private enabled = false;
  /** Включено в настройках (демо его временно прерывает). */
  private wanted = false;
  private demoBus: GainNode | null = null;
  private demoStartsAt = 0;
  private demoEndsAt = 0;
  private pcm: PcmAnalyser | null = null;
  private listening = false;
  private timer: number | null = null;
  private clock = new BeatClock();
  private gate = new MusicGate();
  private lastTempo: Tempo | null = null;
  private lastLevelReport = 0;

  constructor(
    private voice: Voice,
    private events: EarsEvents,
  ) {}

  setEnabled(on: boolean): void {
    this.wanted = on;
    // Демо доиграет и само включит слух, если он нужен.
    if (this.demo || on === this.enabled) return;
    this.enabled = on;
    if (on) void this.start();
    else this.stop();
  }

  /** Играет демо-мелодия. */
  get demo(): boolean {
    return this.demoBus !== null;
  }

  /** Где сейчас доля. null — музыки или ритма нет. */
  beat(now = performance.now()): BeatState | null {
    if (this.demo) {
      const periodMs = 60000 / DEMO_BPM;
      if (now < this.demoStartsAt) return null;
      return { position: (now - this.demoStartsAt) / periodMs, periodMs };
    }
    if (!this.pcm || !this.gate.isMusic(now)) return null;
    return this.clock.state(now);
  }

  /** Сыграть демо-мелодию. */
  async playDemo(): Promise<void> {
    this.stop();
    this.enabled = false;
    const ctx = this.voice.context;
    await ctx.resume();
    const bus = ctx.createGain();
    bus.gain.value = 0.35;
    bus.connect(ctx.destination);
    this.demoBus = bus;
    const beat = 60 / DEMO_BPM;
    let delay = 0.3;
    this.demoStartsAt = performance.now() + delay * 1000;
    // Мелодию играем дважды: коту нужно время, чтобы начать качать головой.
    for (const [midi, beats] of [...DEMO_TUNE, ...DEMO_TUNE]) {
      const length = beat * beats;
      const t = ctx.currentTime + delay;
      if (midi > 0) pluck(ctx, bus, 440 * Math.pow(2, (midi - 69) / 12), t, length * 0.9);
      delay += length;
    }
    this.demoEndsAt = performance.now() + delay * 1000 + 300;
    this.loop();
  }

  /** Слушать звук компьютера. Звуковой движок браузера здесь не нужен. */
  private async start(): Promise<void> {
    const pcm = new PcmAnalyser((onset) => {
      if (onset.strength > 0.9) this.events.onStartle?.();
    });
    this.pcm = pcm;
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

  /** Музыка кончилась: забыть ритм. */
  private forget(): void {
    this.gate.reset();
    this.clock.reset();
    this.lastTempo = null;
  }

  private loop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 30);
  }

  private tick(): void {
    const now = performance.now();
    if (this.demo) {
      if (now > this.demoEndsAt) {
        this.stop();
        this.setEnabled(this.wanted);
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
      const bpm = tempo && tempo.confidence >= CONFIDENT && loud ? Math.round(tempo.bpm) : null;
      this.events.onLevel?.(pcm.level, bpm);
    }
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.demoBus?.disconnect();
    this.demoBus = null;
    this.pcm = null;
    if (this.listening) {
      this.listening = false;
      void invoke('stop_listening').catch(() => {});
    }
    this.events.onLevel?.(0, null);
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
