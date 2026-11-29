/**
 * Подпевание: слушаем музыку, находим начала нот и их высоту и мяукаем на эту же ноту
 * в кошачьей октаве.
 *
 * Источники звука:
 *  - микрофон: кот слышит то же, что и вы (музыку из колонок, пение). Работает везде.
 *  - демо-песенка: встроенная мелодия, чтобы проверить пение без музыки.
 * Захват системного звука напрямую (без микрофона) — отдельная задача на потом:
 * на каждой системе он устроен по-своему.
 */
import type { Voice } from '../sound/meow';
import { detectPitch, OnsetDetector, spectralFlux, toCatRange } from './analysis';

export type SingSource = 'mic' | 'demo';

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
  private source: SingSource = 'mic';
  private analyser: AnalyserNode | null = null;
  private micStream: MediaStream | null = null;
  private inputNode: AudioNode | null = null;
  private timer: number | null = null;
  private prevSpectrum: Float32Array<ArrayBuffer> | null = null;
  private detector = new OnsetDetector();
  private demoEndsAt = 0;

  constructor(
    private voice: Voice,
    private events: SingerEvents,
  ) {}

  setEnabled(on: boolean): void {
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
    this.source = 'mic';
    const ctx = this.voice.context;
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch {
      this.events.onError?.('Нет доступа к микрофону: разрешите его в настройках системы.');
      this.enabled = false;
      return;
    }
    if (!this.enabled) {
      this.stopMic();
      return;
    }
    await ctx.resume();
    const analyser = this.makeAnalyser(ctx);
    const mic = ctx.createMediaStreamSource(this.micStream);
    mic.connect(analyser);
    this.inputNode = mic;
    this.loop();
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
    // Не слушаем собственное мяуканье через микрофон.
    if (this.source === 'mic') this.detector.mute(performance.now() + duration * 1000 + 80);
    this.events.onNote(strength, pitch);
  }

  private stopMic(): void {
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.inputNode?.disconnect();
    this.inputNode = null;
    this.analyser = null;
    this.stopMic();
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
