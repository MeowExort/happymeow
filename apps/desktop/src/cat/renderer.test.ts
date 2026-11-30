import { describe, expect, it } from 'vitest';
import { nodAt, swayAt } from './renderer';

describe('кивок в такт', () => {
  it('ниже всего ровно на доле и без скачков', () => {
    expect(nodAt(3)).toBeCloseTo(1);
    expect(nodAt(3.5)).toBeCloseTo(0);
    for (let b = 0; b < 4; b += 0.01) {
      expect(Math.abs(nodAt(b + 0.01) - nodAt(b))).toBeLessThan(0.04);
      expect(Math.abs(swayAt(b + 0.01) - swayAt(b))).toBeLessThan(0.04);
    }
  });
});
