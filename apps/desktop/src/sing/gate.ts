/**
 * Когда и как часто петь. Чистая логика: время приходит снаружи.
 *  - MusicGate решает, что играет музыка, а не уведомление, речь или шум.
 *  - Phrases раскладывает слоги по долям: короткими фразами с паузами, а не подряд.
 */
import type { Tempo } from './analysis';

/** Сколько звук должен идти без перерыва, прежде чем петь, мс. */
const STEADY_MS = 5000;
/** Тишина дольше этого — музыка кончилась, ритм забываем, мс. */
const SILENCE_MS = 700;
/** Уверенность темпа: у музыки 0,4–0,6, у речи не выше 0,2. */
const CONFIDENT = 0.3;
/** Сколько оценок темпа подряд (раз в полсекунды) должны совпасть. */
const AGREE = 5;
/** Насколько могут расходиться соседние оценки темпа. */
const SAME_TEMPO = 0.06;
/** Сколько ещё поём, если ритм на время пропал, мс. */
const RHYTHM_HOLD = 3000;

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

/** Не чаще двух слогов в секунду. */
const MIN_GAP_MS = 500;
/** В фразе от 4 до 8 слогов, потом пауза такт или два (по 4 доли). */
const PHRASE: [number, number] = [4, 8];
/** Длина слога, мс. */
export const SYLLABLE_MS: [number, number] = [200, 350];
/** Какую долю времени кот может петь: не больше трети. */
const MAX_SHARE = 1 / 3;

export class Phrases {
  private slot = -1;
  private left = 0;
  private lastAt = -Infinity;
  private phraseStart = 0;
  private sungMs = 0;
  private restUntil = -Infinity;

  constructor(private readonly random: () => number = Math.random) {
    this.left = this.length();
  }

  private length(): number {
    return PHRASE[0] + Math.floor(this.random() * (PHRASE[1] - PHRASE[0] + 1));
  }

  /**
   * Вызывать часто. `position` — место в долях. Возвращает длину слога в мс, если пора
   * спеть, иначе null. Поём только на доле или полдоле.
   */
  next(position: number, periodMs: number, now: number): number | null {
    const slot = Math.floor(position * 2);
    if (slot === this.slot) return null;
    this.slot = slot;
    if (now < this.restUntil || now - this.lastAt < MIN_GAP_MS) return null;
    if (this.sungMs === 0) this.phraseStart = now;
    const span = SYLLABLE_MS[1] - SYLLABLE_MS[0];
    const length = SYLLABLE_MS[0] + Math.round(this.random() * span);
    this.lastAt = now;
    this.sungMs += length;
    if (--this.left <= 0) {
      const bars = 1 + Math.floor(this.random() * 2);
      const end = now + length;
      const balance = this.sungMs / MAX_SHARE - (end - this.phraseStart);
      this.restUntil = end + Math.max(bars * 4 * periodMs, balance);
      this.left = this.length();
      this.sungMs = 0;
    }
    return length;
  }

  reset(): void {
    this.slot = -1;
    this.left = this.length();
    this.sungMs = 0;
    this.lastAt = -Infinity;
    this.restUntil = -Infinity;
  }
}
