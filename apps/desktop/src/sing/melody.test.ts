import { describe, expect, it } from 'vitest';
import { catFreq, MelodyTracker } from './melody';

const RATE = 48000;
const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/** Детерминированный шум. */
function noise(): () => number {
  let s = 1;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return (s / 0x7fffffff) * 2 - 1;
  };
}

/** Мелодия с обертонами и вибрато, по желанию с басом, аккордом и ударными. */
function song(notes: number[], noteSec: number, full: boolean): Float32Array {
  const out = new Float32Array(Math.round(notes.length * noteSec * RATE));
  const rnd = noise();
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    const k = Math.floor(t / noteSec);
    const into = t - k * noteSec;
    phase += (hz(notes[k]!) * (1 + 0.008 * Math.sin(2 * Math.PI * 5.5 * t))) / RATE;
    const env = Math.min(1, into / 0.02) * (into > noteSec * 0.92 ? 0.2 : 1);
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * phase * h) / h;
    out[i] = 0.12 * v * env;
    if (full) {
      const chord = [48, 52, 55];
      for (const m of chord) out[i]! += 0.03 * Math.sin(2 * Math.PI * hz(m) * t);
      out[i]! += 0.1 * Math.sin(2 * Math.PI * hz(36) * t);
      out[i]! += 0.15 * rnd() * Math.exp(-(t % 0.5) * 30);
    }
  }
  return out;
}

/** Доля времени, когда последняя услышанная нота совпадает с настоящей (задержка `lag` с). */
function accuracy(notes: number[], noteSec: number, full: boolean, lag = 0.2): number {
  const audio = song(notes, noteSec, full);
  const tr = new MelodyTracker();
  let cur: number | null = null;
  let good = 0;
  let total = 0;
  for (let o = 0; o + 1024 <= audio.length; o += 1024) {
    for (const e of tr.push(RATE, audio.subarray(o, o + 1024))) {
      cur = e.kind === 'note' ? e.pitchClass : null;
    }
    const at = (o + 1024) / RATE - lag;
    if (at < 0.2) continue;
    total++;
    if (cur === notes[Math.min(notes.length - 1, Math.floor(at / noteSec))]! % 12) good++;
  }
  return good / total;
}

const TUNE = [67, 69, 71, 72, 71, 69, 67, 64, 65, 67, 72, 74, 76, 74, 72, 71];

describe('мелодия', () => {
  it('находит известную мелодию соло', () => {
    const a = accuracy(TUNE, 0.45, false);
    expect(a).toBeGreaterThan(0.85);
  });

  it('находит её и с басом, аккордом и ударными', () => {
    const a = accuracy(TUNE, 0.45, true);
    expect(a).toBeGreaterThan(0.7);
  });

  it('на шуме нот почти нет, в тишине нет совсем', () => {
    const rnd = noise();
    const x = new Float32Array(RATE * 3).map(() => rnd() * 0.2);
    const notes = new MelodyTracker().push(RATE, x).filter((e) => e.kind === 'note');
    expect(notes.length).toBeLessThan(4);
    expect(new MelodyTracker().push(RATE, new Float32Array(RATE))).toEqual([]);
  });
});

describe('октава кота', () => {
  it('остаётся в голосе и рядом с прошлой нотой', () => {
    for (let pc = 0; pc < 12; pc++) {
      const f = catFreq(pc, null);
      expect(f).toBeGreaterThanOrEqual(439);
      expect(f).toBeLessThanOrEqual(900);
      expect(Math.round(69 + 12 * Math.log2(f / 440)) % 12).toBe(pc);
    }
    // Си после до: вниз на полтона, а не вверх на септиму.
    expect(catFreq(11, hz(72))).toBeCloseTo(hz(71));
  });
});
