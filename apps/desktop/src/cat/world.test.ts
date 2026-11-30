import { describe, expect, it } from 'vitest';
import { climbs, floorSurface, follow, ledgesFrom, surfaceBelow, type WindowBox } from './world';

const area = { floorY: 1000, topY: 30, minX: 0, maxX: 1600 };
const floor = floorSurface(area);
const box = (id: string, x: number, y: number, width: number, height: number): WindowBox => ({
  id,
  x,
  y,
  width,
  height,
});

describe('полки из окон', () => {
  it('верхний край окна — полка, развёрнутое окно — нет', () => {
    const ledges = ledgesFrom(
      [box('max', 0, 30, 1600, 970), box('a', 200, 400, 600, 400)],
      area,
      150,
      120,
    );
    // Развёрнутое окно сверху закрывает всё, что под ним.
    expect(ledges).toEqual([]);
    const free = ledgesFrom([box('a', 200, 400, 600, 400)], area, 150, 120);
    expect(free).toEqual([{ id: 'a', y: 400, x0: 200, x1: 800, left: 200 }]);
  });

  it('окно сверху вырезает кусок полки', () => {
    const ledges = ledgesFrom(
      [box('top', 400, 300, 200, 300), box('a', 100, 400, 800, 400)],
      area,
      150,
      120,
    );
    expect(ledges.map((l) => [l.id, l.x0, l.x1])).toEqual([
      ['top', 400, 600],
      ['a', 100, 400],
      ['a', 600, 900],
    ]);
  });

  it('окно под котом не обрезается краем экрана', () => {
    const boxes = [box('a', -500, 400, 600, 400)];
    expect(ledgesFrom(boxes, area, 150, 120)).toEqual([]);
    expect(ledgesFrom(boxes, area, 150, 120, 'a')).toEqual([
      { id: 'a', y: 400, x0: -500, x1: 100, left: -500 },
    ]);
  });

  it('узкие куски и края у самого пола не годятся', () => {
    expect(ledgesFrom([box('a', 0, 950, 600, 50)], area, 150, 120)).toEqual([]);
    expect(ledgesFrom([box('a', 0, 400, 100, 300)], area, 150, 120)).toEqual([]);
  });
});

describe('куда падать и прыгать', () => {
  const a = { id: 'a', y: 400, x0: 200, x1: 800, left: 200 };
  const b = { id: 'b', y: 700, x0: 100, x1: 500, left: 100 };

  it('падает на ближайшую поверхность под собой', () => {
    expect(surfaceBelow([a, b], floor, 300, 100)).toBe(a);
    expect(surfaceBelow([a, b], floor, 300, 450)).toBe(b);
    expect(surfaceBelow([a, b], floor, 900, 100)).toBe(floor);
  });

  it('едет вместе со сдвинутым окном', () => {
    const moved = { ...a, x0: 300, x1: 900, left: 300 };
    expect(follow([moved], a, 500)).toBe(moved);
    expect(follow([b], a, 500)).toBeNull();
  });

  it('запрыгивает только на то, что не слишком высоко', () => {
    const walk = { minX: 50, maxX: 1550 };
    expect(climbs([a, b], floor, walk, 450, 40).map((c) => c.id)).toEqual(['b']);
    expect(climbs([a, b], floor, walk, 700, 40).map((c) => c.id)).toEqual(['a', 'b']);
    // С окна b видно окно a (на 300 выше), а само b — не цель.
    const fromB = climbs([a, b], b, { minX: 130, maxX: 470 }, 450, 40);
    expect(fromB).toEqual([{ id: 'a', x: (240 + 470) / 2 }]);
  });
});
