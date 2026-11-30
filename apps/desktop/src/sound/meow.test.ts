import { describe, expect, it } from 'vitest';
import { pickSample, type MeowSample } from './meow';

const samples: MeowSample[] = [
  { file: 'a.wav', pitch: 600, duration: 0.3, kind: 'short' },
  { file: 'b.wav', pitch: 500, duration: 0.8, kind: 'long' },
  { file: 'c.wav', pitch: 700, duration: 1.2, kind: 'long' },
];

describe('выбор записи мяуканья', () => {
  it('без записей — синтез', () => {
    expect(pickSample([], {})).toBeNull();
  });

  it('короткое берёт из коротких', () => {
    expect(pickSample(samples, { short: true }, () => 0.5)?.index).toBe(0);
  });

  it('для пения подгоняет скорость под ноту', () => {
    const pick = pickSample(samples, { pitch: 750, sung: true }, () => 0)!;
    const s = samples[pick.index]!;
    expect(pick.rate).toBeCloseTo(750 / s.pitch);
  });

  it('скорость не выходит за естественные пределы', () => {
    const pick = pickSample(samples, { pitch: 5000 }, () => 0)!;
    expect(pick.rate).toBeLessThanOrEqual(1.7);
  });

  it('для ноты берёт запись подходящей длины', () => {
    const pick = pickSample(samples, { pitch: 600, duration: 0.65 }, () => 0)!;
    expect(pick.index).toBe(1);
  });
});
