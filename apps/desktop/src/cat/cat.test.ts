import { describe, expect, it } from 'vitest';
import { Cat } from './cat';
import { seededRng } from './brain';

const bounds = { floorY: 1000, topY: 0, minX: 0, maxX: 1600 };
const ledge = { id: 'w', y: 600, x0: 300, x1: 900, left: 300 };

/** Прогоняет кота по времени шагами по 50 мс. */
function run(cat: Cat, from: number, ms: number): number {
  let t = from;
  for (; t < from + ms; t += 50) cat.update(t, 0.05);
  return t;
}

describe('кот и окна', () => {
  it('отпущенный над окном падает на окно, а когда окно закрыли — на пол', () => {
    const cat = new Cat(bounds, seededRng(1), () => 12);
    cat.setLedges([ledge]);
    cat.grab();
    cat.dragTo(500, 300);
    cat.release();
    expect(cat.surface.id).toBe('w');
    const t = run(cat, 0, 2000);
    expect(cat.lift).toBe(0);
    expect(cat.groundY()).toBe(600);

    // Окно сдвинули — кот едет с ним.
    const x = cat.x;
    cat.setLedges([{ ...ledge, x0: 400, x1: 1000, left: 400, y: 550 }]);
    expect(cat.x).toBeCloseTo(x + 100);
    expect(cat.groundY()).toBe(550);
    expect(cat.lift).toBe(0);

    // Окно закрыли — падает на пол.
    cat.setLedges([]);
    expect(cat.mode).toBe('falling');
    run(cat, t, 2000);
    expect(cat.surface.id).toBe('floor');
    expect(cat.lift).toBe(0);
  });

  it('едет с окном между опросами и переживает переезд на другой монитор', () => {
    const cat = new Cat(bounds, seededRng(1), () => 12);
    cat.setLedges([ledge]);
    cat.surface = ledge;
    cat.x = 500;
    cat.ride('w', -300, 620);
    expect(cat.x).toBe(-100);
    expect(cat.groundY()).toBe(620);
    // Окно кота переехало на монитор слева (шириной 1920).
    cat.rebase(
      (x) => x + 1920,
      (y) => y,
    );
    expect(cat.x).toBe(1820);
    cat.setLedges([{ id: 'w', y: 620, x0: 1620, x1: 2220, left: 1620 }]);
    expect(cat.x).toBe(1820);
    expect(cat.mode).toBe('normal');
  });

  it('уходит на соседний монитор', () => {
    const cat = new Cat(
      bounds,
      () => 0.99,
      () => 12,
    );
    cat.exits = ['right'];
    let crossed: string | null = null;
    cat.onCross = (side) => (crossed = side);
    // Достаточно долго, чтобы рано или поздно решил уйти.
    for (let i = 0; i < 20 && !crossed; i++) run(cat, i * 60_000, 60_000);
    expect(crossed).toBe('right');
    expect(cat.mode).toBe('away');
    cat.arrive(null, 'left');
    expect(cat.mode).toBe('normal');
    expect(cat.x).toBeLessThan(bounds.minX);
  });
});
