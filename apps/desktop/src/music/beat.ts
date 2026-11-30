/**
 * Ровные часы доли. Оценка темпа (analysis.ts) раз в полсекунды немного скачет и иногда
 * путает долю со слабой; часы подстраиваются к ней плавно и не верят разовым скачкам.
 */
import type { Tempo } from './analysis';
import { CONFIDENT } from './gate';

/** Сколько согласных оценок подряд нужно, чтобы поверить в новую долю или темп. */
const AGREE = 4;
/** Чтобы перейти на другую долю, нужно больше: полтакта раньше или позже слышно сразу. */
const AGREE_PHASE = 8;
/** Ошибка фазы (в долях такта), которую исправляем сразу, без подтверждения. */
const NEAR = 0.12;
/** Столько живём без уверенной оценки, мс. */
const COAST_MS = 8000;

export interface BeatState {
  /** Номер доли с начала и место внутри неё (0 — сама доля). */
  position: number;
  periodMs: number;
}

export class BeatClock {
  private period = 0;
  /** Позиция в долях и момент, когда она измерена. */
  private position = 0;
  private at = 0;
  private lastGood = -Infinity;
  /** Отклонение, к которому часы постепенно сдвигаются. */
  private slew = 0;
  private far: number[] = [];
  private tempoVotes: number[] = [];

  /** Новая оценка темпа. Вызывать по разу на каждую оценку. */
  update(tempo: Tempo | null, now: number): void {
    if (!tempo || tempo.confidence < CONFIDENT) return;
    const period = 60000 / tempo.bpm;
    if (this.state(now) === null) {
      this.period = period;
      this.position = 0;
      this.at = tempo.lastBeat;
      this.slew = 0;
      this.far = [];
      this.tempoVotes = [];
      this.lastGood = now;
      return;
    }
    this.advance(now);
    this.lastGood = now;
    if (Math.abs(period / this.period - 1) > 0.06) {
      const prev = this.tempoVotes[this.tempoVotes.length - 1];
      if (prev && Math.abs(period / prev - 1) > 0.04) this.tempoVotes = [];
      this.tempoVotes.push(period);
      if (this.tempoVotes.length < AGREE) return;
      this.period = period;
    } else {
      this.period += (period - this.period) * 0.2;
    }
    this.tempoVotes = [];
    // Ошибка фазы: где по оценке доля и где она по нашим часам, от −0,5 до 0,5.
    const beat = this.position - (now - tempo.lastBeat) / this.period;
    const error = Math.round(beat) - beat;
    if (Math.abs(error) < NEAR) {
      this.slew = error * 0.3;
      this.far = [];
      return;
    }
    const prev = this.far[this.far.length - 1];
    if (prev !== undefined && Math.abs(prev - error) > 0.12) this.far = [];
    this.far.push(error);
    if (this.far.length >= AGREE_PHASE) {
      this.slew = error;
      this.far = [];
    }
  }

  private advance(now: number): void {
    const beats = Math.max(0, (now - this.at) / this.period);
    // Сдвигаемся не быстрее четверти скорости, чтобы движение не дёргалось.
    const limit = beats * 0.25;
    const shift = Math.max(-limit, Math.min(limit, this.slew));
    this.slew -= shift;
    this.position += beats + shift;
    this.at = now;
  }

  /** Где мы сейчас; null — ритма нет. */
  state(now: number): BeatState | null {
    if (now - this.lastGood > COAST_MS) return null;
    this.advance(now);
    return { position: this.position, periodMs: this.period };
  }

  reset(): void {
    this.lastGood = -Infinity;
    this.slew = 0;
    this.far = [];
    this.tempoVotes = [];
  }
}
