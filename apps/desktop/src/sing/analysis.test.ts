import { describe, expect, it } from 'vitest';
import { detectPitch, noteName, OnsetDetector, spectralFlux, toCatRange } from './analysis';

const RATE = 44_100;

function tone(freq: number, n = 2048, harmonics = [1, 0.5, 0.25]): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    harmonics.forEach((a, h) => (v += a * Math.sin((2 * Math.PI * freq * (h + 1) * i) / RATE)));
    out[i] = v * 0.3;
  }
  return out;
}

describe('высота ноты', () => {
  it.each([110, 220, 261.63, 440, 659.25, 880])('узнаёт %d Гц', (f) => {
    const got = detectPitch(tone(f), RATE);
    expect(got).not.toBeNull();
    // Точность лучше четверти полутона.
    expect(Math.abs(12 * Math.log2(got! / f))).toBeLessThan(0.25);
  });

  it('молчит на тишине и шуме', () => {
    expect(detectPitch(new Float32Array(2048), RATE)).toBeNull();
    let seed = 1;
    const noise = new Float32Array(2048).map(() => {
      seed = (seed * 16807) % 2147483647;
      return (seed / 2147483647 - 0.5) * 0.5;
    });
    expect(detectPitch(noise, RATE)).toBeNull();
  });

  it('переносит ноту в кошачью октаву, сохраняя её название', () => {
    expect(toCatRange(110)).toBeCloseTo(440);
    expect(toCatRange(1760)).toBeCloseTo(440);
    expect(noteName(toCatRange(261.63))).toBe('C5');
    expect(toCatRange(0)).toBe(440);
  });
});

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
