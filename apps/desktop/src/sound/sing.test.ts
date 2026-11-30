import { describe, expect, it } from 'vitest';
import { grainOffset, pickForNote, rateFor } from './sing';
import type { MeowSample } from './meow';

const sample = (pitch: number, kind: 'short' | 'long'): MeowSample => ({
  file: `${pitch}.wav`,
  pitch,
  duration: 1,
  kind,
});
const samples = [sample(600, 'short'), sample(333, 'long'), sample(604, 'long')];

describe('протяжная нота', () => {
  it('берёт длинную запись, ближайшую по высоте', () => {
    expect(pickForNote(samples, 620, () => 0)).toBe(2);
    expect(pickForNote(samples, 340, () => 0)).toBe(1);
    expect(pickForNote([samples[0]!], 600)).toBeNull();
  });

  it('скорость попадает в ноту, но не выходит за пределы', () => {
    expect(rateFor(samples[2]!, 755) * 604).toBeCloseTo(755);
    expect(rateFor(samples[1]!, 900)).toBe(1.7);
  });

  it('кусочки берутся из середины и в нужной фазе', () => {
    for (const spread of [0, 0.3, 0.99]) {
      const at = grainOffset(samples[2]!, 1, 5.25, spread);
      expect(at).toBeGreaterThanOrEqual(0.35);
      expect(at).toBeLessThan(0.6);
      const turns = (at - 0.35) * 604;
      expect(turns - Math.floor(turns)).toBeCloseTo(0.25);
    }
  });
});
