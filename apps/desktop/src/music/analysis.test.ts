import { describe, expect, it } from 'vitest';
import { OnsetDetector, spectralFlux } from './analysis';

describe('ритм', () => {
  it('находит удары и не срабатывает на ровном звуке', () => {
    const det = new OnsetDetector({ minGapMs: 100 });
    const hits: number[] = [];
    // 4 секунды по 15 мс: тихий фон и удар каждые 500 мс.
    for (let t = 0; t < 4000; t += 15) {
      const beat = t % 500 < 15;
      const flux = beat ? 0.05 : 0.001 + 0.0005 * Math.sin(t);
      if (det.push(flux, t) !== null) hits.push(t);
    }
    expect(hits.length).toBeGreaterThanOrEqual(6);
    expect(hits.length).toBeLessThanOrEqual(8);
    for (const h of hits) expect(h % 500).toBeLessThan(15);
  });

  it('спектральный поток считает только рост громкости', () => {
    const quiet = new Float32Array([-80, -80, -80]);
    const loud = new Float32Array([-20, -20, -20]);
    expect(spectralFlux(quiet, loud)).toBeGreaterThan(0.05);
    expect(spectralFlux(loud, quiet)).toBe(0);
  });

  it('молчит, пока кот поёт сам', () => {
    const det = new OnsetDetector({ minGapMs: 100 });
    for (let t = 0; t < 300; t += 15) det.push(0.001, t);
    det.mute(1000);
    expect(det.push(0.5, 600)).toBeNull();
    expect(det.push(0.5, 1200)).not.toBeNull();
  });
});
