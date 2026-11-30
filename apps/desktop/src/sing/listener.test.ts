import { describe, expect, it } from 'vitest';
import { PcmAnalyser, type HeardOnset } from './listener';
import type { MelodyEvent } from './melody';

/** Щелчки-ноты с тоном 660 Гц каждые 500 мс, отдаём кусками по 2048 отсчётов. */
function music(seconds: number, rate = 48000): Float32Array {
  const out = new Float32Array(seconds * rate);
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const sinceBeat = t % 0.5;
    const env = Math.exp(-sinceBeat * 12);
    out[i] = 0.5 * env * Math.sin(2 * Math.PI * 660 * t);
  }
  return out;
}

describe('разбор системного звука', () => {
  it('слышит ноты, их тон и темп', () => {
    const notes: HeardOnset[] = [];
    const melody: MelodyEvent[] = [];
    const a = new PcmAnalyser(
      (n) => notes.push(n),
      (e) => melody.push(e),
    );
    const rate = 48000;
    const pcm = music(10, rate);
    for (let i = 0; i + 2048 <= pcm.length; i += 2048) {
      a.push(rate, pcm.subarray(i, i + 2048), ((i + 2048) / rate) * 1000);
    }
    expect(notes.length).toBeGreaterThan(12);
    const sung = melody.filter((e) => e.kind === 'note');
    expect(sung.length).toBeGreaterThan(0);
    // 660 Гц — это ми.
    expect(sung.every((e) => e.kind === 'note' && e.pitchClass === 4)).toBe(true);
    const tempo = a.tempo(10_000)!;
    expect(tempo.bpm).toBeGreaterThan(112);
    expect(tempo.bpm).toBeLessThan(128);
    expect(a.level).toBeGreaterThan(0.003);
  });
});
