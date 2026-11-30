import { describe, expect, it } from 'vitest';
import { fft, spectrumDb, TempoTracker } from './analysis';

describe('спектр', () => {
  it('находит частоту синуса', () => {
    const n = 1024;
    const rate = 48000;
    const frame = new Float32Array(n);
    for (let i = 0; i < n; i++) frame[i] = Math.sin((2 * Math.PI * 1500 * i) / rate);
    const db = spectrumDb(frame);
    let peak = 0;
    for (let i = 1; i < db.length; i++) if (db[i]! > db[peak]!) peak = i;
    expect((peak * rate) / n).toBeCloseTo(1500, -2);
  });

  it('fft единичного импульса — ровный спектр', () => {
    const re = new Float32Array(8);
    const im = new Float32Array(8);
    re[0] = 1;
    fft(re, im);
    for (const v of re) expect(v).toBeCloseTo(1);
  });
});

describe('темп', () => {
  it('слышит 120 ударов в минуту и момент доли', () => {
    const frameMs = 10;
    const t = new TempoTracker(frameMs);
    for (let i = 0; i < 800; i++) {
      const time = i * frameMs;
      // Удар каждые 500 мс, первая доля в 30 мс.
      t.push((time - 30) % 500 === 0 ? 1 : 0.05, time);
    }
    const tempo = t.estimate()!;
    expect(tempo.bpm).toBeGreaterThan(115);
    expect(tempo.bpm).toBeLessThan(125);
    expect(tempo.confidence).toBeGreaterThan(0.3);
    expect((tempo.lastBeat - 30) % 500).toBeLessThan(30);
  });

  it('в шуме ритма нет', () => {
    const t = new TempoTracker(10);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 800; i++) t.push(rnd(), i * 10);
    const tempo = t.estimate();
    expect(tempo === null || tempo.confidence < 0.3).toBe(true);
  });
});
