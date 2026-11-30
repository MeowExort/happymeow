/**
 * Разбор системного звука, который присылает приложение (src-tauri/src/listen.rs).
 * Работает прямо на отсчётах, без звукового движка браузера: тот до первого клика по окну
 * может стоять на паузе, и тогда кот ничего бы не услышал.
 */
import { OnsetDetector, spectralFlux, spectrumDb, TempoTracker, type Tempo } from './analysis';
import type { ChordTracker } from './harmony';
import { MelodyTracker, type MelodyEvent } from './melody';

const FRAME = 2048;
const HOP = 1024;
/** Мелодия и ударные живут примерно до 5 кГц. */
const BAND_HZ = 5000;

/** Резкое начало звука (удар, хлопок). */
export interface HeardOnset {
  /** Сила 0..1. */
  strength: number;
  /** Когда (performance.now()). */
  time: number;
}

export class PcmAnalyser {
  private rate = 0;
  private buf = new Float32Array(0);
  private prev: Float32Array | null = null;
  private detector = new OnsetDetector();
  private tracker: TempoTracker | null = null;
  /** Время первого необработанного отсчёта буфера. */
  private clock = 0;
  private tempoCache: { at: number; value: Tempo | null } = { at: 0, value: null };
  /** Громкость (RMS) последних кадров, сглаженная. */
  level = 0;
  /** Когда последний раз звук был громче тишины. */
  loudAt = -Infinity;
  /** Когда пришёл последний кусок звука. */
  heardAt = -Infinity;

  private melody = new MelodyTracker();
  private deafUntil = -Infinity;

  /** Аккорд, который сейчас звучит. */
  get chords(): ChordTracker {
    return this.melody.chords;
  }

  constructor(
    private onOnset: (onset: HeardOnset) => void,
    private onMelody: (event: MelodyEvent) => void = () => {},
  ) {}

  /** Кусок от приложения: частота (u32) и отсчёты f32. */
  pushChunk(data: ArrayBuffer | number[], now = performance.now()): void {
    // Если прямой канал Tauri недоступен, он присылает байты обычным массивом чисел.
    const chunk = Array.isArray(data) ? new Uint8Array(data).buffer : data;
    if (chunk.byteLength <= 4) return;
    const rate = new DataView(chunk).getUint32(0, true);
    const samples = new Float32Array(chunk.slice(4));
    this.push(rate, samples, now);
  }

  push(rate: number, samples: Float32Array, now: number): void {
    this.heardAt = now;
    if (rate !== this.rate) {
      this.rate = rate;
      this.buf = new Float32Array(0);
      this.prev = null;
      this.tracker = new TempoTracker((HOP / rate) * 1000);
    }
    if (now >= this.deafUntil) {
      for (const e of this.melody.push(rate, samples)) this.onMelody(e);
    }
    const ms = (n: number) => (n / this.rate) * 1000;
    // Часы звука: конец куска — «сейчас». Если сильно разошлись (была пауза), выравниваем.
    const expected = now - ms(this.buf.length + samples.length);
    if (Math.abs(this.clock - expected) > 300) this.clock = expected;
    const joined = new Float32Array(this.buf.length + samples.length);
    joined.set(this.buf);
    joined.set(samples, this.buf.length);
    let offset = 0;
    while (joined.length - offset >= FRAME) {
      this.frame(joined.subarray(offset, offset + FRAME), this.clock + ms(offset + FRAME));
      offset += HOP;
    }
    this.clock += ms(offset);
    this.buf = joined.slice(offset);
  }

  private frame(frame: Float32Array, time: number): void {
    let energy = 0;
    for (let i = 0; i < frame.length; i++) energy += frame[i]! * frame[i]!;
    const rms = Math.sqrt(energy / frame.length);
    this.level = this.level * 0.8 + rms * 0.2;
    if (rms > 0.004) this.loudAt = this.heardAt;
    const bins = Math.min(FRAME / 2, Math.floor((BAND_HZ / this.rate) * FRAME));
    const spectrum = spectrumDb(frame, bins);
    const flux = this.prev ? spectralFlux(this.prev, spectrum) : 0;
    this.prev = spectrum;
    this.tracker?.push(flux, time);
    const strength = this.detector.push(flux, time);
    if (strength !== null && rms > 0.003) {
      this.onOnset({ strength, time });
    }
  }

  /** Темп и момент доли, пересчитываем не чаще двух раз в секунду. */
  tempo(now = performance.now()): Tempo | null {
    if (now - this.tempoCache.at > 500) {
      this.tempoCache = { at: now, value: this.tracker?.estimate() ?? null };
    }
    return this.tempoCache.value;
  }

  /** Не слышать себя, пока кот мяукает. */
  mute(untilMs: number): void {
    this.detector.mute(untilMs);
    this.deafUntil = untilMs;
  }

  /** Музыка кончилась: забыть ритм и мелодию, чтобы следующий звук не выдать за музыку. */
  forget(): void {
    this.tracker?.reset();
    this.tempoCache = { at: 0, value: null };
    this.melody = new MelodyTracker();
    this.level = 0;
  }

  reset(): void {
    this.rate = 0;
    this.buf = new Float32Array(0);
    this.prev = null;
    this.detector = new OnsetDetector();
    this.melody = new MelodyTracker();
    this.tracker = null;
    this.level = 0;
    this.tempoCache = { at: 0, value: null };
  }
}
