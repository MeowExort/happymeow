import { describe, expect, it } from 'vitest';
import type { CatPose } from '@happymeow/shared';
import { goTo, isZoomiesTime, plan, seededRng, toSit, wakeUp, type Step } from './brain';

const base = { x: 500, minX: 100, maxX: 1500, quiet: false };

/** Цепочка шагов должна быть «непрерывной»: каждый шаг начинается из позы, где закончился прошлый. */
const startPose: Record<string, CatPose | 'any'> = {
  idle: 'sit',
  groom: 'sit',
  jump: 'sit',
  lie_down: 'sit',
  'lie_down:rev': 'loaf',
  'lie_down:hold': 'loaf',
  fall_asleep: 'loaf',
  sleep: 'sleep',
  wake_up: 'sleep',
  stretch: 'sit',
  'stretch:rev': 'sit',
  get_up: 'sit',
  'get_up:rev': 'walk',
  walk: 'walk',
  zoomies: 'walk',
};

function checkChain(from: CatPose, steps: Step[]): CatPose {
  let pose = from;
  for (const s of steps) {
    const key = s.hold ? `${s.anim}:hold` : s.reverse ? `${s.anim}:rev` : s.anim;
    expect(startPose[key], `${key} из позы ${pose}`).toBe(pose);
    pose = s.endPose;
  }
  return pose;
}

describe('мозг кота', () => {
  it('всегда строит непрерывные цепочки из любой позы и любого часа', () => {
    const rng = seededRng(42);
    for (const pose of ['sit', 'loaf', 'sleep', 'walk'] as CatPose[]) {
      for (let hour = 0; hour < 24; hour++) {
        for (let i = 0; i < 30; i++) {
          const steps = plan({ ...base, pose, hour, rng });
          expect(steps.length).toBeGreaterThan(0);
          checkChain(pose, steps);
        }
      }
    }
  });

  it('ходит только в пределах экрана', () => {
    const rng = seededRng(7);
    for (let i = 0; i < 500; i++) {
      for (const s of plan({ ...base, pose: 'sit', hour: 23, rng })) {
        if (s.moveTo !== undefined) {
          expect(s.moveTo).toBeGreaterThanOrEqual(base.minX);
          expect(s.moveTo).toBeLessThanOrEqual(base.maxX);
        }
      }
    }
  });

  it('ночью устраивает тыгыдык, а в режиме «не мешать» — никогда', () => {
    const rng = seededRng(1);
    let night = 0;
    let quiet = 0;
    for (let i = 0; i < 400; i++) {
      if (plan({ ...base, pose: 'sit', hour: 23, rng }).some((s) => s.anim === 'zoomies')) night++;
      if (
        plan({ ...base, quiet: true, pose: 'sit', hour: 23, rng }).some((s) => s.anim === 'zoomies')
      )
        quiet++;
    }
    expect(night).toBeGreaterThan(50);
    expect(quiet).toBe(0);
    expect(isZoomiesTime(23)).toBe(true);
    expect(isZoomiesTime(12)).toBe(false);
  });

  it('просыпается и доходит до нужной точки из любой позы', () => {
    expect(checkChain('sleep', wakeUp(seededRng(3)))).toBe('sit');
    for (const pose of ['sit', 'loaf', 'sleep', 'walk'] as CatPose[]) {
      const steps = goTo(pose, 900, 'run');
      expect(checkChain(pose, steps)).toBe('sit');
      expect(steps.some((s) => s.moveTo === 900 && s.anim === 'zoomies')).toBe(true);
    }
  });

  it('запрыгивает на окна, спрыгивает с них и уходит на соседний монитор', () => {
    const rng = seededRng(5);
    const climbs = [{ id: 'w1', x: 900 }];
    let climbed = 0;
    let explored = 0;
    for (let i = 0; i < 400; i++) {
      const steps = plan({ ...base, pose: 'sit', hour: 12, rng, climbs, exits: ['right'] });
      checkChain('sit', steps);
      const leap = steps.find((s) => s.leap);
      if (leap) {
        climbed++;
        expect(leap.leap).toEqual({ id: 'w1', x: 900 });
        // Перед прыжком кот подходит под окно.
        expect(steps.some((s) => s.moveTo === 900)).toBe(true);
      }
      const exit = steps.find((s) => s.exit);
      if (exit) {
        explored++;
        expect(exit.exit).toBe('right');
        expect(exit.moveTo).toBeGreaterThan(base.maxX);
      }
    }
    expect(climbed).toBeGreaterThan(20);
    expect(explored).toBeGreaterThan(3);

    // На окне: тыгыдыка нет, на другой монитор не уходит, но спрыгивает.
    let descended = 0;
    for (let i = 0; i < 400; i++) {
      const steps = plan({
        ...base,
        pose: 'sit',
        hour: 23,
        rng,
        below: { id: 'floor', x: 500 },
        exits: ['left'],
      });
      expect(steps.some((s) => s.anim === 'zoomies' || s.exit)).toBe(false);
      if (steps.some((s) => s.leap?.id === 'floor')) descended++;
    }
    expect(descended).toBeGreaterThan(20);
  });

  it('из любой позы садится', () => {
    for (const pose of ['sit', 'loaf', 'sleep', 'walk'] as CatPose[]) {
      expect(checkChain(pose, toSit(pose))).toBe('sit');
    }
  });
});
