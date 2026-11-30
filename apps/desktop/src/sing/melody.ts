/**
 * Ведущая нота музыки: по спектру ищем, какая нота (и её обертоны) звучит сильнее всего,
 * и следим за ней во времени. Октаву не различаем: кот всё равно поёт в своей.
 * Чистая логика без Web Audio и Tauri, её проверяют тесты.
 */
import { fft } from './analysis';
import { ChordTracker } from './harmony';

/** Частота, до которой прореживаем звук: мелодия и её обертоны живут ниже 5 кГц. */
const TARGET_RATE = 12000;
const WINDOW = 2048;
const HOP = 256;
/** Ноты мелодии: от соль малой октавы до до третьей (MIDI). */
const LOW = 55;
const HIGH = 84;
const HARMONICS = 6;
/** Во сколько раз нота должна быть заметнее средней, чтобы считать, что она есть. */
const PRESENT = 1.25;
/** Насколько новая нота должна быть сильнее прежней, чтобы перейти на неё. */
const SWITCH = 1.07;
/** Столько кадров подряд должна держаться новая нота (21 мс каждый). */
const CONFIRM = 4;
/** Через столько кадров без ноты считаем, что она кончилась. */
const RELEASE = 6;
/** Тише этого (RMS) мелодию не ищем. */
const SILENCE = 0.004;

/** Событие мелодии: началась или сменилась нота (класс 0..11, до = 0), либо нота кончилась. */
export type MelodyEvent = { kind: 'note'; pitchClass: number; strength: number } | { kind: 'end' };

export class MelodyTracker {
  /** Аккорд, который звучит сейчас. */
  readonly chords = new ChordTracker();
  private rate = 0;
  private factor = 1;
  private taps = new Float32Array(0);
  /** Недообработанные отсчёты исходной частоты. */
  private raw = new Float32Array(0);
  /** Прорежённый звук. */
  private buf = new Float32Array(0);
  private current: number | null = null;
  private candidate: number | null = null;
  private candidateFrames = 0;
  private lost = 0;

  push(rate: number, samples: Float32Array): MelodyEvent[] {
    if (rate !== this.rate) this.setRate(rate);
    this.decimate(samples);
    const out: MelodyEvent[] = [];
    let o = 0;
    while (this.buf.length - o >= WINDOW) {
      const e = this.frame(this.buf.subarray(o, o + WINDOW));
      if (e) out.push(e);
      o += HOP;
    }
    this.buf = this.buf.slice(o);
    return out;
  }

  private setRate(rate: number): void {
    this.rate = rate;
    this.factor = Math.max(1, Math.round(rate / TARGET_RATE));
    const n = 8 * this.factor + 1;
    const cut = 0.45 / this.factor;
    this.taps = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const t = i - (n - 1) / 2;
      const sinc = t === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * t) / (Math.PI * t);
      this.taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
      sum += this.taps[i]!;
    }
    for (let i = 0; i < n; i++) this.taps[i]! /= sum;
    this.raw = new Float32Array(0);
    this.buf = new Float32Array(0);
  }

  private decimate(samples: Float32Array): void {
    const joined = new Float32Array(this.raw.length + samples.length);
    joined.set(this.raw);
    joined.set(samples, this.raw.length);
    const n = this.taps.length;
    const count = Math.max(0, Math.floor((joined.length - n) / this.factor) + 1);
    const next = new Float32Array(this.buf.length + count);
    next.set(this.buf);
    for (let k = 0; k < count; k++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += joined[k * this.factor + i]! * this.taps[i]!;
      next[this.buf.length + k] = s;
    }
    this.buf = next;
    this.raw = joined.slice(count * this.factor);
  }

  private frame(x: Float32Array): MelodyEvent | null {
    const sal = this.salience(x);
    this.chords.push(sal);
    let best = 0;
    if (sal) for (let i = 1; i < 12; i++) if (sal[i]! > sal[best]!) best = i;
    const mean = sal ? sal.reduce((s, v) => s + v, 0) / 12 : 0;
    const present = !!sal && sal[best]! > mean * PRESENT;
    let target = present ? best : null;
    // Прежняя нота почти так же сильна — остаёмся на ней.
    if (sal && target !== null && this.current !== null && target !== this.current) {
      if (sal[this.current]! * SWITCH > sal[target]!) target = this.current;
    }
    const held = target !== null && target === this.current;
    if (held) {
      this.lost = 0;
      this.candidate = null;
      return null;
    }
    if (target !== null) {
      this.candidateFrames = target === this.candidate ? this.candidateFrames + 1 : 1;
      this.candidate = target;
      if (this.candidateFrames >= CONFIRM) {
        this.current = target;
        this.candidate = null;
        this.lost = 0;
        const strength = Math.min(1, (sal![target]! / mean - 1) / 1.5);
        return { kind: 'note', pitchClass: target, strength };
      }
    } else {
      this.candidate = null;
    }
    if (this.current !== null && ++this.lost >= RELEASE) {
      this.current = null;
      this.lost = 0;
      return { kind: 'end' };
    }
    return null;
  }

  /** Заметность каждой из 12 нот или null, если тихо. */
  private salience(x: Float32Array): number[] | null {
    let energy = 0;
    for (const v of x) energy += v * v;
    if (Math.sqrt(energy / x.length) < SILENCE) return null;
    const n = x.length;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0; i < n; i++) re[i] = x[i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
    fft(re, im);
    // Корень из громкости приближает тихие обертоны к громким басам.
    const mag = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) mag[i] = Math.sqrt(Math.hypot(re[i]!, im[i]!));
    const rate = this.rate / this.factor;
    const at = (f: number) => {
      const b = Math.round((f * n) / rate);
      return Math.max(mag[b - 1] ?? 0, mag[b] ?? 0, mag[b + 1] ?? 0);
    };
    const classes = new Array<number>(12).fill(0);
    for (let m = LOW; m <= HIGH; m++) {
      const f = 440 * Math.pow(2, (m - 69) / 12);
      let s = 0;
      let w = 1;
      for (let h = 1; h <= HARMONICS; h++) {
        s += at(f * h) * w;
        w *= 0.8;
      }
      classes[m % 12] = Math.max(classes[m % 12]!, s);
    }
    return classes;
  }
}

/** Частота ноты класса `pitchClass` в диапазоне кота, ближайшая к прошлой ноте. */
export function catFreq(pitchClass: number, previous: number | null): number {
  // Ниже ля первой октавы записи мяуканий звучат сипло, поэтому весь голос выше.
  const around = previous ?? 620;
  let best = 0;
  // Четыре октавы с запасом, из них выбираем попадающие в голос кота.
  for (let m = 60 + pitchClass - 12; m <= 96; m += 12) {
    const f = 440 * Math.pow(2, (m - 69) / 12);
    if (f < 439 || f > 900) continue;
    if (best === 0 || Math.abs(Math.log(f / around)) < Math.abs(Math.log(best / around))) best = f;
  }
  return best;
}
