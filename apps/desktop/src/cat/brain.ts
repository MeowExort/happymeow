/**
 * «Мозг» кота: решает, что Хэппи делает дальше. Без DOM и таймеров, чтобы его можно было
 * проверять тестами: на вход поза, время суток и генератор случайных чисел, на выход
 * цепочка шагов (какую анимацию играть, сколько, куда идти).
 *
 * Позы и переходы между ними (ролики сняты так, что конец одного совпадает с началом другого):
 *
 *   sit ──lie_down──▶ loaf ──fall_asleep──▶ sleep ──wake_up──▶ sit
 *   sit ◀─lie_down (назад)─ loaf
 *   sit ──get_up──▶ walk ──get_up (назад)──▶ sit
 *   sit ──stretch──▶ (потянулся) ──stretch (назад)──▶ sit
 *   sit ──groom / jump / idle──▶ sit
 *
 * Прыжок (jump) бывает и перелётом: на окно, с окна вниз. Из ходьбы можно уйти за край
 * экрана на соседний монитор.
 */
import type { AnimationName, CatPose } from '@happymeow/shared';
import type { Climb } from './world';

export type Rng = () => number;

export interface Step {
  anim: AnimationName;
  /** Играть задом наперёд (например, get_up назад = из ходьбы сесть). */
  reverse?: boolean;
  /** Для зацикленных анимаций и «замри на последнем кадре»: сколько длится шаг, мс. */
  durationMs?: number;
  /** Показывать только последний кадр анимации (поза «лежит»). */
  hold?: boolean;
  /** Куда идти по горизонтали (логические пиксели) и как быстро. */
  moveTo?: number;
  gait?: 'walk' | 'run';
  /** Прыжок на другую поверхность: номер окна (или 'floor') и куда приземлиться по x. */
  leap?: { id: string; x: number };
  /** Уйти за край экрана на соседний монитор. */
  exit?: 'left' | 'right';
  /** Повернуться в эту сторону перед шагом (1 — вправо, -1 — влево). */
  face?: 1 | -1;
  /** Поза, в которой кот окажется после шага. */
  endPose: CatPose;
}

export interface BrainContext {
  pose: CatPose;
  /** Час 0..23 по местному времени. */
  hour: number;
  quiet: boolean;
  /** Текущее положение и границы, по которым можно ходить. */
  x: number;
  minX: number;
  maxX: number;
  rng: Rng;
  /** Куда можно запрыгнуть отсюда (окна повыше). */
  climbs?: Climb[];
  /** Кот на окне: куда спрыгнуть (поверхность под ним). */
  below?: Climb;
  /** Есть ли соседние мониторы, куда можно уйти (только с пола). */
  exits?: ('left' | 'right')[];
}

/** Ночь, когда коты устраивают тыгыдык. */
export function isZoomiesTime(hour: number): boolean {
  return hour >= 22 || hour < 2;
}

/** Глубокая ночь и раннее утро: кот в основном спит. */
export function isSleepyTime(hour: number): boolean {
  return hour >= 2 && hour < 7;
}

function between(rng: Rng, min: number, max: number): number {
  return min + (max - min) * rng();
}

function pick<T extends string>(rng: Rng, weights: Record<T, number>): T {
  const entries = Object.entries(weights) as [T, number][];
  const total = entries.reduce((sum, [, w]) => sum + Math.max(0, w), 0);
  let r = rng() * total;
  for (const [key, w] of entries) {
    r -= Math.max(0, w);
    if (r < 0) return key;
  }
  return entries[entries.length - 1]![0];
}

/** Случайная точка, куда пойти, не ближе 120 px от текущей. */
function walkTarget(ctx: BrainContext): number {
  const { rng, minX, maxX, x } = ctx;
  for (let i = 0; i < 5; i++) {
    const t = between(rng, minX, maxX);
    if (Math.abs(t - x) > 120) return t;
  }
  return x > (minX + maxX) / 2 ? minX + (maxX - minX) * 0.2 : maxX - (maxX - minX) * 0.2;
}

const sitDown: Step = { anim: 'get_up', reverse: true, endPose: 'sit' };
const getUp: Step = { anim: 'get_up', endPose: 'walk' };

/** Следующая цепочка шагов в зависимости от позы. */
export function plan(ctx: BrainContext): Step[] {
  switch (ctx.pose) {
    case 'sit':
      return fromSit(ctx);
    case 'loaf':
      return fromLoaf(ctx);
    case 'sleep':
      return fromSleep(ctx);
    case 'walk':
      return [sitDown];
  }
}

function fromSit(ctx: BrainContext): Step[] {
  const { rng, hour, quiet } = ctx;
  const sleepy = isSleepyTime(hour) || quiet;
  const climbs = ctx.climbs ?? [];
  const exits = ctx.exits ?? [];
  const onLedge = !!ctx.below;
  const choice = pick(rng, {
    idle: 30,
    groom: 12,
    jump: quiet ? 0 : 5,
    nap: sleepy ? 40 : 12,
    walk: quiet ? 5 : 22,
    stretch: 6,
    // Тыгыдык на окне не устраиваем: слишком тесно.
    zoomies: onLedge ? 0 : !quiet && isZoomiesTime(hour) ? 30 : quiet ? 0 : 2,
    climb: climbs.length ? (quiet ? 3 : 10) : 0,
    descend: onLedge ? 8 : 0,
    explore: exits.length && !onLedge && !quiet ? 3 : 0,
  });
  switch (choice) {
    case 'climb': {
      const target = climbs[Math.floor(rng() * climbs.length)]!;
      return leapTo(ctx.x, target);
    }
    case 'descend': {
      const below = ctx.below!;
      return [{ anim: 'jump', leap: below, endPose: 'sit' }];
    }
    case 'explore': {
      const side = exits[Math.floor(rng() * exits.length)]!;
      const edge = side === 'right' ? ctx.maxX + 400 : ctx.minX - 400;
      return [getUp, { anim: 'walk', moveTo: edge, gait: 'walk', exit: side, endPose: 'walk' }];
    }
    case 'idle':
      return [{ anim: 'idle', durationMs: between(rng, 4000, 12000), endPose: 'sit' }];
    case 'groom':
      return [{ anim: 'groom', endPose: 'sit' }];
    case 'jump':
      return [{ anim: 'jump', endPose: 'sit' }];
    case 'nap':
      return [{ anim: 'lie_down', endPose: 'loaf' }];
    case 'stretch':
      return [
        { anim: 'stretch', endPose: 'sit' },
        { anim: 'stretch', reverse: true, endPose: 'sit' },
      ];
    case 'walk':
      return [
        getUp,
        { anim: 'walk', moveTo: walkTarget(ctx), gait: 'walk', endPose: 'walk' },
        sitDown,
      ];
    case 'zoomies': {
      // Несколько пробежек туда-сюда во весь экран.
      const runs = Math.round(between(rng, 2, 4));
      const steps: Step[] = [getUp];
      let toRight = ctx.x < (ctx.minX + ctx.maxX) / 2;
      for (let i = 0; i < runs; i++) {
        const edge = toRight ? ctx.maxX - between(rng, 0, 80) : ctx.minX + between(rng, 0, 80);
        steps.push({ anim: 'zoomies', moveTo: edge, gait: 'run', endPose: 'walk' });
        toRight = !toRight;
      }
      steps.push(sitDown);
      return steps;
    }
  }
}

function fromLoaf(ctx: BrainContext): Step[] {
  const { rng, hour, quiet } = ctx;
  const sleepy = isSleepyTime(hour) || quiet;
  const choice = pick(rng, { rest: 30, sleep: sleepy ? 60 : 35, getUp: sleepy ? 5 : 30 });
  switch (choice) {
    case 'rest':
      return [
        { anim: 'lie_down', hold: true, durationMs: between(rng, 5000, 20000), endPose: 'loaf' },
      ];
    case 'sleep':
      return [{ anim: 'fall_asleep', endPose: 'sleep' }];
    case 'getUp':
      return [{ anim: 'lie_down', reverse: true, endPose: 'sit' }];
  }
}

function fromSleep(ctx: BrainContext): Step[] {
  const { rng, hour, quiet } = ctx;
  const sleepy = isSleepyTime(hour) || quiet;
  const keepSleeping = rng() < (sleepy ? 0.85 : 0.55);
  if (keepSleeping) {
    const minutes = sleepy ? between(rng, 2, 6) : between(rng, 0.5, 2);
    return [{ anim: 'sleep', durationMs: minutes * 60_000, endPose: 'sleep' }];
  }
  return wakeUp(rng);
}

/** Проснуться: сесть и, скорее всего, потянуться. */
export function wakeUp(rng: Rng): Step[] {
  const steps: Step[] = [{ anim: 'wake_up', endPose: 'sit' }];
  if (rng() < 0.7) {
    steps.push(
      { anim: 'stretch', endPose: 'sit' },
      { anim: 'stretch', reverse: true, endPose: 'sit' },
    );
  }
  return steps;
}

/** Подойти под окно (если далеко) и запрыгнуть на него. */
export function leapTo(x: number, target: Climb): Step[] {
  const steps: Step[] = [];
  if (Math.abs(target.x - x) > 30) {
    steps.push(getUp, { anim: 'walk', moveTo: target.x, gait: 'walk', endPose: 'walk' }, sitDown);
  }
  steps.push({ anim: 'jump', leap: target, endPose: 'sit' });
  return steps;
}

/** Из любой позы сесть (чтобы потом, например, спрыгнуть). */
export function toSit(pose: CatPose): Step[] {
  switch (pose) {
    case 'sit':
      return [];
    case 'walk':
      return [sitDown];
    case 'loaf':
      return [{ anim: 'lie_down', reverse: true, endPose: 'sit' }];
    case 'sleep':
      return [{ anim: 'wake_up', endPose: 'sit' }];
  }
}

/** Как из текущей позы дойти до точки x (например, к курсору или в центр экрана). */
export function goTo(pose: CatPose, x: number, gait: 'walk' | 'run' = 'walk'): Step[] {
  const anim = gait === 'run' ? 'zoomies' : 'walk';
  const move: Step = { anim, moveTo: x, gait, endPose: 'walk' };
  switch (pose) {
    case 'walk':
      return [move, sitDown];
    case 'sit':
      return [getUp, move, sitDown];
    case 'loaf':
      return [{ anim: 'lie_down', reverse: true, endPose: 'sit' }, getUp, move, sitDown];
    case 'sleep':
      return [{ anim: 'wake_up', endPose: 'sit' }, getUp, move, sitDown];
  }
}

/** Генератор псевдослучайных чисел с зерном, для тестов. */
export function seededRng(seed: number): Rng {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}
