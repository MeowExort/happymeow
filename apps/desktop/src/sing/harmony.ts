/**
 * Какой аккорд звучит: копим громкость 12 нот за последние полсекунды и ищем самое похожее
 * мажорное или минорное трезвучие. Мелодию в плотной музыке надёжно не расслышать, а аккорд
 * можно, поэтому кот поёт его ноты. Чистая логика.
 */

/** Насколько быстро копим: доля нового кадра (кадр — 21 мс). */
const FOLLOW = 0.06;
/** Новый аккорд должен быть похож больше прежнего во столько раз. */
const SWITCH = 1.06;
/** Сколько кадров звука нужно, прежде чем верить. */
const WARMUP = 60;

export interface Chord {
  /** Тоника, 0..11 (до = 0). */
  root: number;
  minor: boolean;
}

export function chordTones(c: Chord): [number, number, number] {
  return [c.root, (c.root + (c.minor ? 3 : 4)) % 12, (c.root + 7) % 12];
}

export class ChordTracker {
  private avg = new Float32Array(12);
  private frames = 0;
  private chord: Chord | null = null;

  /** Заметность 12 нот в очередном кадре; null — тихо. */
  push(salience: number[] | null): void {
    if (!salience) return;
    const mean = salience.reduce((s, v) => s + v, 0) / 12;
    if (mean <= 0) return;
    this.frames++;
    for (let i = 0; i < 12; i++) {
      const v = (salience[i]! / mean) ** 2;
      this.avg[i]! += (v - this.avg[i]!) * FOLLOW;
    }
    let best: Chord | null = null;
    let bestScore = -Infinity;
    for (let root = 0; root < 12; root++) {
      for (const minor of [false, true]) {
        const s = this.score({ root, minor });
        if (s > bestScore) {
          bestScore = s;
          best = { root, minor };
        }
      }
    }
    if (!this.chord || bestScore > this.score(this.chord) * SWITCH) this.chord = best;
  }

  private score(c: Chord): number {
    const [a, b, d] = chordTones(c);
    // Тоника и квинта слышны лучше терции.
    return this.avg[a]! * 1.1 + this.avg[b]! + this.avg[d]!;
  }

  current(): Chord | null {
    return this.frames >= WARMUP ? this.chord : null;
  }

  /** Насколько нота класса `pc` слышна сейчас. */
  weight(pc: number): number {
    return this.avg[pc]!;
  }
}

/**
 * Какую ноту аккорда спеть: ту, что лучше слышна, но не одну и ту же больше двух раз подряд
 * и поближе к прошлой, чтобы получался напев.
 */
export function pickTone(
  chord: Chord,
  weight: (pc: number) => number,
  previous: number[],
  random: () => number = Math.random,
): number {
  const last = previous[previous.length - 1];
  const stuck = previous.length >= 2 && previous[previous.length - 2] === last;
  const tones = chordTones(chord).filter((t) => !(stuck && t === last));
  const weights = tones.map((t) => {
    const near = last === undefined ? 0 : Math.min((t - last + 12) % 12, (last - t + 12) % 12);
    return Math.max(0.05, weight(t)) * (1 - near / 24);
  });
  let r = random() * weights.reduce((s, v) => s + v, 0);
  for (let i = 0; i < tones.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return tones[i]!;
  }
  return tones[tones.length - 1]!;
}
