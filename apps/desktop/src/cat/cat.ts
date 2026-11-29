/**
 * Кот целиком: где он стоит, что играет, куда идёт. Сам ничего не рисует и не слушает мышь —
 * этим занимаются renderer.ts и main.ts. Время приходит снаружи (now, мс).
 */
import type { AnimationName, CatPose, CatSnapshot } from '@happymeow/shared';
import { goTo, plan, wakeUp, type Rng, type Step } from './brain';
import { Player } from './player';
import type { SpriteSet } from './sprites';

/** Скорость при высоте кота 150 px, px/с. */
const WALK_SPEED = 75;
const RUN_SPEED = 300;
const GRAVITY = 2600;
/** Кадр «в прыжке», который показываем, пока кота держат мышью (доля длины анимации jump). */
const HELD_FRAME = 0.42;

export interface Bounds {
  floorY: number;
  minX: number;
  maxX: number;
}

export type CatMode = 'normal' | 'held' | 'falling' | 'away';

export class Cat {
  pose: CatPose = 'sit';
  mode: CatMode = 'normal';
  x = 0;
  /** Высота над полом (px), больше нуля — когда держат или падает. */
  lift = 0;
  facing: 1 | -1 = 1;
  hidden = false;
  quiet = false;
  height = 150;
  sprites: SpriteSet | null = null;

  readonly player = new Player();
  private queue: Step[] = [];
  private step: Step | null = null;
  private pending: (() => Step[]) | null = null;
  private vy = 0;
  private sleepStartedAt: number | null = null;
  /** Вызывается, когда кот ушёл за край экрана (переход на другой компьютер). */
  onGone: (() => void) | null = null;
  private leaving = false;

  constructor(
    public bounds: Bounds,
    private rng: Rng = Math.random,
    private hour: () => number = () => new Date().getHours(),
  ) {
    this.x = (bounds.minX + bounds.maxX) / 2;
  }

  /** Половина ширины кота на экране — чтобы не уходить за край. */
  halfWidth(): number {
    const meta = this.sprites?.get('idle')?.meta;
    const aspect = meta ? meta.cellWidth / meta.cellHeight : 0.85;
    return (this.height * aspect) / 2;
  }

  private walkBounds(): { minX: number; maxX: number } {
    const hw = this.halfWidth() * 0.6;
    return { minX: this.bounds.minX + hw, maxX: this.bounds.maxX - hw };
  }

  /** Попросить кота сделать что-то. Применится сразу, если кот не в середине перехода. */
  request(steps: () => Step[]): void {
    this.pending = steps;
    if (this.interruptible()) this.advance(performance.now(), true);
  }

  private interruptible(): boolean {
    const s = this.step;
    return !s || s.durationMs !== undefined || s.moveTo !== undefined || !!s.hold;
  }

  wake(): void {
    if (this.pose === 'sleep' || this.pose === 'loaf') {
      this.request(() =>
        this.pose === 'sleep'
          ? wakeUp(this.rng)
          : [{ anim: 'lie_down', reverse: true, endPose: 'sit' }],
      );
    }
  }

  jump(): void {
    if (this.pose === 'sit') this.request(() => [{ anim: 'jump', endPose: 'sit' }]);
  }

  groom(): void {
    if (this.pose === 'sit') this.request(() => [{ anim: 'groom', endPose: 'sit' }]);
  }

  walkTo(x: number, gait: 'walk' | 'run' = 'walk'): void {
    const { minX, maxX } = this.walkBounds();
    const target = Math.min(maxX, Math.max(minX, x));
    this.request(() => goTo(this.pose, target, gait));
  }

  /** Схватили мышью. */
  grab(): void {
    this.mode = 'held';
    this.queue = [];
    this.step = null;
    this.pending = null;
    this.leaving = false;
  }

  dragTo(x: number, floorDistance: number): void {
    this.x = x;
    this.lift = Math.max(0, floorDistance);
  }

  /** Отпустили: падаем на пол и садимся. */
  release(): void {
    this.mode = 'falling';
    this.vy = 0;
  }

  /** Уйти за ближайший край экрана (кот переходит на другой компьютер). */
  leave(): void {
    if (this.mode === 'away') return;
    const goRight = this.x > (this.bounds.minX + this.bounds.maxX) / 2;
    const edge = goRight
      ? this.bounds.maxX + this.halfWidth() * 2
      : this.bounds.minX - this.halfWidth() * 2;
    this.leaving = true;
    this.pending = () => goTo(this.pose, edge, 'walk').slice(0, -1);
    if (this.interruptible()) this.advance(performance.now(), true);
  }

  /** Прийти из-за края экрана, продолжив то, что кот делал на другом компьютере. */
  arrive(snapshot: CatSnapshot | null): void {
    const fromRight = snapshot ? snapshot.x > 0.5 : this.rng() < 0.5;
    this.mode = 'normal';
    this.leaving = false;
    this.lift = 0;
    this.pose = 'walk';
    this.x = fromRight
      ? this.bounds.maxX + this.halfWidth() * 2
      : this.bounds.minX - this.halfWidth() * 2;
    const { minX, maxX } = this.walkBounds();
    const target = snapshot ? minX + (maxX - minX) * snapshot.x : (minX + maxX) / 2;
    const after: Step[] =
      snapshot?.pose === 'sleep' || snapshot?.pose === 'loaf'
        ? [
            { anim: 'lie_down', endPose: 'loaf' },
            { anim: 'fall_asleep', endPose: 'sleep' },
          ]
        : [];
    this.queue = [...goTo('walk', target, 'walk'), ...after];
    this.step = null;
    this.advance(performance.now(), false);
  }

  snapshot(now: number): CatSnapshot {
    const span = this.bounds.maxX - this.bounds.minX || 1;
    return {
      pose: this.pose,
      x: Math.min(1, Math.max(0, (this.x - this.bounds.minX) / span)),
      facing: this.facing,
      sleptMs: this.sleepStartedAt === null ? 0 : now - this.sleepStartedAt,
      at: Date.now(),
    };
  }

  private advance(now: number, interrupting: boolean): void {
    if (interrupting && this.step?.moveTo !== undefined) {
      // Прервали на ходу: поза — «идёт».
      this.pose = 'walk';
    }
    if (this.pending) {
      this.queue = this.pending();
      this.pending = null;
    }
    if (this.queue.length === 0) {
      if (this.leaving) {
        this.leaving = false;
        this.mode = 'away';
        this.step = null;
        this.onGone?.();
        return;
      }
      const { minX, maxX } = this.walkBounds();
      this.queue = plan({
        pose: this.pose,
        hour: this.hour(),
        quiet: this.quiet,
        x: this.x,
        minX,
        maxX,
        rng: this.rng,
      });
    }
    const next = this.queue.shift()!;
    this.step = next;
    const loops = next.moveTo !== undefined;
    this.player.play(next.anim, now, {
      reverse: next.reverse,
      hold: next.hold,
      durationMs: loops ? Number.POSITIVE_INFINITY : next.durationMs,
    });
    if (next.moveTo !== undefined) {
      this.facing = next.moveTo >= this.x ? 1 : -1;
    }
    if (next.anim === 'sleep' && this.sleepStartedAt === null) this.sleepStartedAt = now;
    if (next.endPose !== 'sleep') this.sleepStartedAt = null;
  }

  /** Сдвинуть время вперёд. dt — секунды с прошлого кадра. */
  update(now: number, dt: number): void {
    if (this.mode === 'held' || this.mode === 'away') return;
    if (this.mode === 'falling') {
      this.vy += GRAVITY * dt;
      this.lift -= this.vy * dt;
      if (this.lift <= 0) {
        this.lift = 0;
        this.mode = 'normal';
        this.pose = 'sit';
        this.queue = [{ anim: 'idle', durationMs: 2500, endPose: 'sit' }];
        this.step = null;
        this.advance(now, false);
      }
      return;
    }
    if (!this.step) {
      this.advance(now, false);
      return;
    }
    const s = this.step;
    if (s.moveTo !== undefined) {
      const speed = (s.gait === 'run' ? RUN_SPEED : WALK_SPEED) * (this.height / 150);
      const dir = s.moveTo >= this.x ? 1 : -1;
      this.x += dir * speed * dt;
      if ((dir > 0 && this.x >= s.moveTo) || (dir < 0 && this.x <= s.moveTo)) {
        this.x = s.moveTo;
        this.pose = s.endPose;
        this.advance(now, false);
      }
      return;
    }
    const sprite = this.sprites?.get(s.anim);
    const frames = sprite?.meta.frames.length ?? 60;
    const fps = sprite?.meta.fps ?? 12;
    if (this.player.frame(now, frames, fps).done) {
      this.pose = s.endPose;
      this.advance(now, false);
    }
  }

  /** Что сейчас показывать: анимация, кадр, отражение. */
  currentFrame(now: number): { anim: AnimationName; index: number } {
    if (this.mode === 'held' || this.mode === 'falling') {
      const frames = this.sprites?.get('jump')?.meta.frames.length ?? 60;
      return { anim: 'jump', index: Math.floor(frames * HELD_FRAME) };
    }
    const sprite = this.sprites?.get(this.player.anim);
    const frames = sprite?.meta.frames.length ?? 60;
    const fps = sprite?.meta.fps ?? 12;
    return { anim: this.player.anim, index: this.player.frame(now, frames, fps).index };
  }

  /** Подсказка для отладки и тестов. */
  get currentStep(): Step | null {
    return this.step;
  }
}
