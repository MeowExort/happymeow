/** Играет ли музыка, а не уведомление, речь или шум. Чистая логика: время приходит снаружи. */
import type { Tempo } from './analysis';

/** Сколько звук должен идти без перерыва, прежде чем поверить, что это музыка, мс. */
const STEADY_MS = 5000;
/** Тишина дольше этого — музыка кончилась, ритм забываем, мс. */
const SILENCE_MS = 700;
/** Уверенность темпа: у музыки 0,4–0,6, у речи не выше 0,2. */
export const CONFIDENT = 0.24;
/** Сколько оценок темпа подряд (раз в полсекунды) должны совпасть. */
const AGREE = 4;
/** Насколько могут расходиться соседние оценки темпа. */
const SAME_TEMPO = 0.06;
/** Сколько ещё верим, если ритм на время пропал, мс. */
const RHYTHM_HOLD = 8000;

export class MusicGate {
  private since: number | null = null;
  private lastLoud = -Infinity;
  private agreed = 0;
  private lastBpm = 0;
  private lastRhythm = -Infinity;
  private open = false;

  /** Пришёл громкий звук. */
  loud(now: number): void {
    if (this.since === null) this.since = now;
    this.lastLoud = now;
  }

  /** Новая оценка темпа (по разу на каждую). */
  tempo(tempo: Tempo | null, now: number): void {
    if (!tempo || tempo.confidence < CONFIDENT) {
      this.agreed = 0;
      return;
    }
    const same = this.lastBpm > 0 && Math.abs(tempo.bpm / this.lastBpm - 1) < SAME_TEMPO;
    this.agreed = same ? this.agreed + 1 : 1;
    this.lastBpm = tempo.bpm;
    if (same) this.lastRhythm = now;
  }

  /** Наступила тишина: вернёт true один раз, когда пора забыть ритм. */
  silence(now: number): boolean {
    if (this.since === null || now - this.lastLoud < SILENCE_MS) return false;
    this.reset();
    return true;
  }

  isMusic(now: number): boolean {
    if (this.since === null || now - this.lastLoud >= SILENCE_MS) return false;
    if (!this.open) {
      this.open = now - this.since >= STEADY_MS && this.agreed >= AGREE;
    } else if (now - this.lastRhythm > RHYTHM_HOLD) {
      this.open = false;
    }
    return this.open;
  }

  reset(): void {
    this.since = null;
    this.agreed = 0;
    this.lastBpm = 0;
    this.lastRhythm = -Infinity;
    this.open = false;
  }
}
