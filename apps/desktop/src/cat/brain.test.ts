import { describe, expect, it } from 'vitest';
import type { CatPose } from '@happymeow/shared';
import { goTo, isZoomiesTime, plan, seededRng, wakeUp, type Step } from './brain';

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
});
