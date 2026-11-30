import { describe, expect, it } from 'vitest';
import { BOB_BASE, bobFrame, Groove, type GrooveOutput } from './groove';

const PERIOD = 600;

/** Кадры по 10 мс; ритм есть с `from` до `to`, idle крутится на 12 кадрах в секунду. */
function run(from: number, to: number, until: number, ready: (t: number) => boolean = () => true) {
  const g = new Groove();
  const log: (GrooveOutput & { t: number })[] = [];
  for (let t = 0; t < until; t += 10) {
    const beat = t >= from && t < to ? { position: t / PERIOD, periodMs: PERIOD } : null;
    const idleFrame = Math.floor((t / 1000) * 12) % 61;
    log.push({ ...g.update({ beat, ready: ready(t), idleFrame, now: t }), t });
  }
  return log;
}

/** Насколько место в такте далеко от середины между долями. */
const offMiddle = (bob: number) => Math.abs((bob % 1) - 0.5);

describe('качание головой', () => {
  it('начинается и кончается между долями, где кадр совпадает с idle', () => {
    const log = run(1000, 8000, 10_000);
    const on = log.filter((x) => x.bob !== null);
    expect(on.length).toBeGreaterThan(100);
    expect(offMiddle(on[0]!.bob!)).toBeLessThan(0.05);
    expect(offMiddle(on[on.length - 1]!.bob!)).toBeLessThan(0.05);
    expect(log.filter((x) => x.ended).length).toBe(1);
    // После конца ритма доигрывает не дольше одной доли.
    expect(on[on.length - 1]!.t).toBeLessThan(8000 + PERIOD + 20);
  });

  it('ждёт нужного кадра idle и держит его', () => {
    const log = run(0, 8000, 8000);
    const first = log.findIndex((x) => x.hold);
    expect(Math.abs(Math.floor((log[first]!.t / 1000) * 12) - BOB_BASE)).toBeLessThanOrEqual(1);
  });

  it('на каждую долю один удар, и движение без скачков', () => {
    const log = run(0, 12_000, 12_000).filter((x) => x.bob !== null);
    const hits = log.filter((x) => x.hit !== null);
    expect(hits.length).toBeGreaterThan(10);
    for (let i = 1; i < hits.length; i++) expect(hits[i]!.hit! - hits[i - 1]!.hit!).toBe(1);
    for (const h of hits) expect(h.t % PERIOD).toBeLessThan(20);
    for (let i = 1; i < log.length; i++) {
      const d = (log[i]!.bob! - log[i - 1]!.bob! + 2) % 2;
      expect(d).toBeLessThan(0.03);
    }
  });

  it('если кот занялся другим, сразу перестаёт', () => {
    const log = run(0, 9000, 9000, (t) => t < 6000);
    expect(log.some((x) => x.bob !== null && x.t < 6000)).toBe(true);
    expect(log.some((x) => x.bob !== null && x.t >= 6000)).toBe(false);
  });

  it('кадр анимации', () => {
    expect(bobFrame(0, 40)).toBe(0);
    expect(bobFrame(0.5, 40)).toBe(10);
    expect(bobFrame(1.999, 40)).toBe(0);
  });
});
