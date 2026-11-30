/**
 * Где кот может стоять: пол экрана (над панелью задач) и верхние края окон других программ.
 * Чистая логика без DOM: на вход прямоугольники окон, на выход «полки», по которым можно ходить.
 */

/** Окно другой программы в координатах окна кота (логические пиксели), сверху вниз по слоям. */
export interface WindowBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Программа, заголовок и признак «на весь экран», если система их сообщает. */
  exe?: string;
  title?: string;
  fullscreen?: boolean;
}

/** Горизонтальная поверхность: пол или видимый кусок верхнего края окна. */
export interface Surface {
  /** 'floor' для пола, иначе номер окна. У одного окна может быть несколько кусков. */
  id: string;
  y: number;
  x0: number;
  x1: number;
  /** Левый край окна: по его сдвигу понимаем, что окно перетащили, и везём кота с ним. */
  left: number;
}

export const FLOOR = 'floor';

export interface Area {
  floorY: number;
  /** Верх рабочей области (ниже строки меню macOS). */
  topY: number;
  minX: number;
  maxX: number;
}

export function floorSurface(area: Area): Surface {
  return { id: FLOOR, y: area.floorY, x0: area.minX, x1: area.maxX, left: area.minX };
}

/** Вычитает из отрезка [a, b] набор отрезков. */
function subtract(a: number, b: number, cuts: [number, number][]): [number, number][] {
  let parts: [number, number][] = [[a, b]];
  for (const [c0, c1] of cuts) {
    const next: [number, number][] = [];
    for (const [p0, p1] of parts) {
      if (c1 <= p0 || c0 >= p1) {
        next.push([p0, p1]);
        continue;
      }
      if (c0 > p0) next.push([p0, c0]);
      if (c1 < p1) next.push([c1, p1]);
    }
    parts = next;
  }
  return parts;
}

/**
 * Полки из окон: верхний край окна, кроме мест, где его закрывают окна выше по слоям.
 * Пропускаем окна, над которыми кот не поместится (развёрнутые на весь экран), и те,
 * чей край почти на полу. `carrier` — окно, на котором кот сидит сейчас.
 */
export function ledgesFrom(
  boxes: WindowBox[],
  area: Area,
  catHeight: number,
  catWidth: number,
  carrier?: string,
): Surface[] {
  const out: Surface[] = [];
  boxes.forEach((box, i) => {
    const y = box.y;
    if (y - catHeight * 0.9 < area.topY) return;
    if (y > area.floorY - catHeight * 0.6) return;
    // Окно под котом за край экрана не обрезаем: кот уедет с ним на соседний монитор.
    const riding = box.id === carrier;
    const a = riding ? box.x : Math.max(box.x, area.minX);
    const b = riding ? box.x + box.width : Math.min(box.x + box.width, area.maxX);
    if (b - a < catWidth) return;
    // Окна выше по слоям, которые закрывают край или место над ним, где сидит кот.
    const cuts: [number, number][] = boxes
      .slice(0, i)
      .filter((o) => o.y <= y + 2 && o.y + o.height > y - catHeight * 0.6)
      .map((o) => [o.x, o.x + o.width]);
    for (const [x0, x1] of subtract(a, b, cuts)) {
      if (x1 - x0 >= catWidth) out.push({ id: box.id, y, x0, x1, left: box.x });
    }
  });
  return out;
}

/** Первая поверхность под точкой (x, y): на неё кот упадёт. Если ничего нет — пол. */
export function surfaceBelow(ledges: Surface[], floor: Surface, x: number, y: number): Surface {
  let best = floor;
  for (const s of ledges) {
    if (x >= s.x0 && x <= s.x1 && s.y >= y - 1 && s.y < best.y) best = s;
  }
  return best;
}

/** Найти, где теперь кусок окна, на котором стоит кот (окно могли сдвинуть). */
export function follow(ledges: Surface[], current: Surface, x: number): Surface | null {
  let best: Surface | null = null;
  for (const s of ledges) {
    if (s.id !== current.id) continue;
    const nx = x + (s.left - current.left);
    if (nx >= s.x0 - 4 && nx <= s.x1 + 4) best = s;
  }
  return best;
}

export interface Climb {
  id: string;
  /** Куда прыгать по горизонтали. */
  x: number;
}

/**
 * Куда кот может запрыгнуть с текущей поверхности: полки выше, не дальше maxUp по высоте,
 * которые по горизонтали перекрываются с тем, где он может ходить.
 */
export function climbs(
  ledges: Surface[],
  current: Surface,
  walk: { minX: number; maxX: number },
  maxUp: number,
  margin: number,
): Climb[] {
  const out: Climb[] = [];
  for (const s of ledges) {
    if (s.id === current.id) continue;
    const up = current.y - s.y;
    if (up <= 20 || up > maxUp) continue;
    const a = Math.max(s.x0 + margin, walk.minX);
    const b = Math.min(s.x1 - margin, walk.maxX);
    if (b <= a) continue;
    out.push({ id: s.id, x: (a + b) / 2 });
  }
  return out;
}
