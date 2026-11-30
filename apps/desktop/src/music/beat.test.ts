import { describe, expect, it } from 'vitest';
import { BeatClock } from './beat';

/** Оценки раз в 500 мс при доле 600 мс; `wrong(i)` — сдвиг доли в этой оценке. */
function run(wrong: (i: number) => number): { maxJump: number; finalError: number } {
  const clock = new BeatClock();
  let prev = 0;
  let maxJump = 0;
  let last = 0;
  for (let t = 0; t <= 20000; t += 10) {
    if (t % 500 === 0 && t >= 1000) {
      const lastBeat = Math.floor(t / 600) * 600 + wrong(t / 500);
      clock.update({ bpm: 100, confidence: 0.5, lastBeat }, t);
    }
    const s = clock.state(t);
    if (!s) continue;
    if (t > 1500) maxJump = Math.max(maxJump, Math.abs(s.position - prev - 10 / 600));
    prev = s.position;
    last = s.position;
  }
  const error = last - 20000 / 600;
  return { maxJump, finalError: Math.abs(error - Math.round(error)) };
}

describe('часы доли', () => {
  it('идут ровно, даже если каждая третья оценка путает долю', () => {
    const { maxJump, finalError } = run((i) => (i % 3 === 0 ? -200 : 0));
    expect(maxJump).toBeLessThan(0.006);
    expect(finalError).toBeLessThan(0.05);
  });

  it('верят новой доле, если она держится, и переходят на неё плавно', () => {
    const { maxJump, finalError } = run((i) => (i < 10 ? -200 : 0));
    expect(maxJump).toBeLessThan(0.006);
    expect(finalError).toBeLessThan(0.05);
  });

  it('без оценок останавливаются', () => {
    const clock = new BeatClock();
    expect(clock.state(0)).toBeNull();
    clock.update({ bpm: 100, confidence: 0.5, lastBeat: 0 }, 100);
    expect(clock.state(3000)).not.toBeNull();
    expect(clock.state(9000)).toBeNull();
  });
});
