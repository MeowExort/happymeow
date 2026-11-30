/**
 * Кот целиком: где он стоит, что играет, куда идёт. Сам ничего не рисует и не слушает мышь —
 * этим занимаются renderer.ts и main.ts. Время приходит снаружи (now, мс).
 */
import type { AnimationName, CatPose, CatSnapshot } from '@happymeow/shared';
import { goTo, plan, toSit, wakeUp, type Rng, type Step } from './brain';
import { BOB_BASE, bobFrame } from './groove';
import { Player } from './player';
import type { SpriteSet } from './sprites';
import {
  climbs,
  FLOOR,
  floorSurface,
  follow,
  surfaceBelow,
  type Area,
  type Surface,
} from './world';

/** Скорость при высоте кота 150 px, px/с. */
const WALK_SPEED = 75;
const RUN_SPEED = 300;
const GRAVITY = 2600;
/** Кадр «в прыжке», который показываем, пока кота держат мышью (доля длины анимации jump). */
const HELD_FRAME = 0.42;
/** В какой части анимации jump кот в воздухе: в это время он перелетает на другое место. */
const AIR_FROM = 0.3;
const AIR_TO = 0.62;
/** На какую высоту кот может запрыгнуть, в высотах кота. */
const MAX_LEAP_UP = 3;

/** Сколько кот качает головой подряд и сколько потом занят своими делами, мс. */
const GROOVE_MS = 120_000;
const GROOVE_REST_MS = 40_000;

export type Bounds = Area;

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
  /** Вызывается, когда кот ушёл за край к соседнему монитору. */
  onCross: ((side: 'left' | 'right') => void) | null = null;
  private leaving = false;
  /** Соседние мониторы, куда кот может уйти сам. */
  exits: ('left' | 'right')[] = [];
  /** Играет музыка: сидя кот остаётся на месте и качает головой. */
  music = false;
  /** Качание сейчас: место в такте 0..2, либо ждём начала на нужном кадре (см. groove.ts). */
  bob: number | null = null;
  bobHold = false;
  private grooveFrom: number | null = null;
  private grooveRestUntil = -Infinity;
  /** На чём кот стоит сейчас и какие ещё есть полки (края окон). */
  surface: Surface;
  private ledges: Surface[] = [];
  /** Перелёт во время прыжка: откуда и куда (y — уровень ног на экране). */
  private flight: { x0: number; y0: number; x1: number } | null = null;

  constructor(
    public bounds: Bounds,
    private rng: Rng = Math.random,
    private hour: () => number = () => new Date().getHours(),
  ) {
    this.x = (bounds.minX + bounds.maxX) / 2;
    this.surface = floorSurface(bounds);
  }

  /** Уровень, на котором стоят лапы (y на экране без учёта подъёма). */
  groundY(): number {
    return this.surface.y;
  }

  onFloor(): boolean {
    return this.surface.id === FLOOR;
  }

  /** Сменился экран (другой монитор или разрешение). */
  setBounds(bounds: Bounds): void {
    this.bounds = bounds;
    const floor = floorSurface(bounds);
    if (this.onFloor()) this.surface = floor;
  }

  /** Новые полки из окон. Если окно под котом сдвинули — едем с ним, если пропало — падаем. */
  setLedges(ledges: Surface[]): void {
    this.ledges = ledges;
    if (this.onFloor() || this.mode === 'held') return;
    const next = follow(ledges, this.surface, this.x);
    if (next) {
      this.shiftX(next.left - this.surface.left);
      // Высоту над краем не трогаем: кот едет вместе с окном и вверх, и вниз.
      this.surface = next;
      return;
    }
    // Окно закрыли, свернули или закрыли другим окном: падаем на то, что ниже.
    const feet = this.surface.y - this.lift;
    const below = surfaceBelow(ledges, floorSurface(this.bounds), this.x, feet);
    this.surface = below;
    this.lift = Math.max(0, below.y - feet);
    this.flight = null;
    this.mode = 'falling';
    this.vy = 0;
    // Окно утащили за край экрана: падаем у края, а не за ним.
    const { minX, maxX } = this.floorWalk();
    this.x = Math.min(maxX, Math.max(minX, this.x));
  }

  /** Сдвинуть кота и всё, что он задумал, по горизонтали (его везут). */
  private shiftX(dx: number): void {
    const shift = (s: Step): Step => (s.moveTo === undefined ? s : { ...s, moveTo: s.moveTo + dx });
    this.x += dx;
    if (this.flight) this.flight.x1 += dx;
    if (this.step) this.step = shift(this.step);
    this.queue = this.queue.map(shift);
  }

  /** Окно под котом сдвинулось в точку (x, y): едем с ним, не дожидаясь нового списка полок. */
  ride(id: string, x: number, y: number): void {
    if (this.surface.id !== id || this.mode === 'held') return;
    const s = this.surface;
    const dx = x - s.left;
    this.shiftX(dx);
    this.surface = { ...s, y, x0: s.x0 + dx, x1: s.x1 + dx, left: x };
  }

  /** Окно кота переехало на другой монитор: место кота на окне пересчитать в новые координаты. */
  rebase(toX: (x: number) => number, toY: (y: number) => number): void {
    if (this.onFloor()) return;
    const s = this.surface;
    this.shiftX(toX(this.x) - this.x);
    if (this.flight) {
      this.flight = { ...this.flight, x0: toX(this.flight.x0), y0: toY(this.flight.y0) };
    }
    this.surface = { ...s, y: toY(s.y), x0: toX(s.x0), x1: toX(s.x1), left: toX(s.left) };
  }

  /** Половина ширины кота на экране — чтобы не уходить за край. */
  halfWidth(): number {
    const meta = this.sprites?.get('idle')?.meta;
    const aspect = meta ? meta.cellWidth / meta.cellHeight : 0.85;
    return (this.height * aspect) / 2;
  }

  private walkBounds(): { minX: number; maxX: number } {
    // На полу кот может уйти почти к краю, на окне — держится лапами за край.
    const hw = this.halfWidth() * (this.onFloor() ? 0.6 : 0.45);
    return { minX: this.surface.x0 + hw, maxX: this.surface.x1 - hw };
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
    this.flight = null;
    this.queue = [];
    this.step = null;
    this.pending = null;
    this.leaving = false;
  }

  /** Тащат мышью: x и уровень лап на экране. */
  dragTo(x: number, feetY: number): void {
    this.x = x;
    this.lift = this.surface.y - feetY;
  }

  /** Отпустили: падаем на первую поверхность под котом (окно или пол) и садимся. */
  release(): void {
    const feet = this.surface.y - this.lift;
    const floor = floorSurface(this.bounds);
    const below = feet >= floor.y ? floor : surfaceBelow(this.ledges, floor, this.x, feet);
    this.surface = below;
    this.lift = Math.max(0, below.y - feet);
    this.mode = 'falling';
    this.vy = 0;
  }

  /** Подбежать к точке x на полу (например, позвали). С окна сначала спрыгнуть. */
  comeTo(x: number): void {
    const { minX, maxX } = this.floorWalk();
    const target = Math.min(maxX, Math.max(minX, x));
    if (this.onFloor()) {
      this.request(() => goTo(this.pose, target, 'run'));
      return;
    }
    this.request(() => [
      ...toSit(this.pose),
      { anim: 'jump', leap: { id: FLOOR, x: this.x }, endPose: 'sit' },
      ...goTo('sit', target, 'run'),
    ]);
  }

  /** Кот смотрит видео вместе с вами: где сидеть и куда смотреть. */
  watching: { x: number; face: 1 | -1 } | null = null;

  /** Сесть смотреть видео (или перестать, если null). */
  watchVideo(target: { x: number; face: 1 | -1 } | null): void {
    const was = this.watching;
    this.watching = target;
    if (!target) {
      if (was)
        this.request(() => (this.hasBackView() ? [{ anim: 'watch_end', endPose: 'sit' }] : []));
      return;
    }
    const { minX, maxX } = this.floorWalk();
    const x = Math.min(maxX, Math.max(minX, target.x));
    if (was && Math.abs(this.x - x) < this.halfWidth()) return;
    this.request(() => [
      ...(this.onFloor()
        ? goTo(this.pose, x, 'walk')
        : [
            ...toSit(this.pose),
            { anim: 'jump', leap: { id: FLOOR, x: this.x }, endPose: 'sit' } as Step,
            ...goTo('sit', x, 'walk'),
          ]),
      ...this.watchSteps(true),
    ]);
  }

  /** Есть ли анимация «сидит спиной и смотрит в экран». */
  private hasBackView(): boolean {
    return !!this.sprites?.get('watch') && !!this.sprites.get('watch_start');
  }

  private watchSteps(first: boolean): Step[] {
    const face = this.watching?.face;
    if (this.hasBackView()) {
      return [
        ...(first ? [{ anim: 'watch_start', endPose: 'sit', face } as Step] : []),
        { anim: 'watch', durationMs: 30000, endPose: 'sit' },
      ];
    }
    // Анимации со спины нет: смотрит сбоку, иногда умывается.
    return [
      ...(!first && this.rng() < 0.15 ? [{ anim: 'groom', endPose: 'sit', face } as Step] : []),
      { anim: 'idle', durationMs: 20000, endPose: 'sit', face },
    ];
  }

  /** Хочет ли кот сейчас качать головой. Через пару минут делает перерыв. */
  wantsGroove(now: number): boolean {
    if (!this.music) {
      this.grooveFrom = null;
      return false;
    }
    if (now < this.grooveRestUntil) return false;
    this.grooveFrom ??= now;
    if (now - this.grooveFrom < GROOVE_MS) return true;
    this.grooveFrom = null;
    this.grooveRestUntil = now + GROOVE_REST_MS;
    return false;
  }

  /** Сидит спокойно, и анимация качания есть. */
  canGroove(): boolean {
    return (
      this.mode === 'normal' &&
      this.pose === 'sit' &&
      !this.watching &&
      !this.flight &&
      this.step?.anim === 'idle' &&
      !!this.sprites?.get('bob')
    );
  }

  /** Качание кончилось между долями: idle продолжаем с того же кадра. */
  endGroove(now: number): void {
    if (this.step?.anim !== 'idle') return;
    const fps = this.sprites?.get('idle')?.meta.fps ?? 12;
    this.player.play('idle', now - (BOB_BASE / fps) * 1000 - 1, {
      durationMs: (BOB_BASE / fps) * 1000 + 3000,
    });
  }

  private floorWalk(): { minX: number; maxX: number } {
    const hw = this.halfWidth() * 0.6;
    return { minX: this.bounds.minX + hw, maxX: this.bounds.maxX - hw };
  }

  /** Уйти за ближайший край экрана (кот переходит на другой компьютер). */
  leave(): void {
    if (this.mode === 'away') return;
    const goRight = this.x > (this.bounds.minX + this.bounds.maxX) / 2;
    const edge = goRight
      ? this.bounds.maxX + this.halfWidth() * 2
      : this.bounds.minX - this.halfWidth() * 2;
    this.leaving = true;
    this.pending = () =>
      this.onFloor()
        ? goTo(this.pose, edge, 'walk').slice(0, -1)
        : [
            ...toSit(this.pose),
            { anim: 'jump', leap: { id: FLOOR, x: this.x }, endPose: 'sit' },
            ...goTo('sit', edge, 'walk').slice(0, -1),
          ];
    if (this.interruptible()) this.advance(performance.now(), true);
  }

  /** Прийти из-за края экрана, продолжив то, что кот делал на другом компьютере. */
  arrive(snapshot: CatSnapshot | null, from?: 'left' | 'right'): void {
    const fromRight = from ? from === 'right' : snapshot ? snapshot.x > 0.5 : this.rng() < 0.5;
    this.mode = 'normal';
    this.leaving = false;
    this.lift = 0;
    this.flight = null;
    this.surface = floorSurface(this.bounds);
    this.pose = 'walk';
    this.x = fromRight
      ? this.bounds.maxX + this.halfWidth() * 2
      : this.bounds.minX - this.halfWidth() * 2;
    const { minX, maxX } = this.walkBounds();
    const target = snapshot
      ? minX + (maxX - minX) * snapshot.x
      : from
        ? fromRight
          ? maxX - (maxX - minX) * (0.15 + 0.2 * this.rng())
          : minX + (maxX - minX) * (0.15 + 0.2 * this.rng())
        : (minX + maxX) / 2;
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
      const groove = this.bob !== null || this.bobHold || this.wantsGroove(now);
      if (this.watching && this.pose === 'sit') this.queue = this.watchSteps(false);
      else if (groove && this.pose === 'sit')
        this.queue = [{ anim: 'idle', durationMs: 20_000, endPose: 'sit' }];
      else this.queue = this.think();
    }
    this.startNext(now);
  }

  /** Что делать дальше по своей воле (см. brain.ts). */
  private think(): Step[] {
    const walk = this.walkBounds();
    const floor = floorSurface(this.bounds);
    const below = this.onFloor()
      ? undefined
      : surfaceBelow(
          this.ledges.filter((l) => l.id !== this.surface.id),
          floor,
          this.x,
          this.surface.y + 1,
        );
    return plan({
      pose: this.pose,
      hour: this.hour(),
      quiet: this.quiet,
      x: this.x,
      minX: walk.minX,
      maxX: walk.maxX,
      rng: this.rng,
      climbs: climbs(
        this.ledges,
        this.surface,
        walk,
        this.height * MAX_LEAP_UP,
        this.halfWidth() * 0.6,
      ),
      below: below ? { id: below.id, x: this.x } : undefined,
      exits: this.exits,
    });
  }

  private startNext(now: number): void {
    const next = this.queue.shift()!;
    if (next.leap && !this.startFlight(next.leap)) {
      // Окна, куда собирались прыгнуть, уже нет: просто сидим дальше.
      this.queue = [];
      this.step = null;
      this.pose = 'sit';
      this.advance(now, false);
      return;
    }
    this.step = next;
    const loops = next.moveTo !== undefined;
    this.player.play(next.anim, now, {
      reverse: next.reverse,
      hold: next.hold,
      durationMs: loops ? Number.POSITIVE_INFINITY : next.durationMs,
    });
    if (next.moveTo !== undefined) {
      this.facing = next.moveTo >= this.x ? 1 : -1;
    } else if (next.face) {
      this.facing = next.face;
    }
    if (next.anim === 'sleep' && this.sleepStartedAt === null) this.sleepStartedAt = now;
    if (next.endPose !== 'sleep') this.sleepStartedAt = null;
  }

  /** Начать перелёт: кот уже стоит на целевой поверхности, но поднят над ней. */
  private startFlight(leap: { id: string; x: number }): boolean {
    const floor = floorSurface(this.bounds);
    let target: Surface | undefined;
    if (leap.id === FLOOR) {
      // Вниз прыгаем на то, что под котом (пол или окно ниже).
      target = surfaceBelow(
        this.ledges.filter((l) => l.id !== this.surface.id),
        floor,
        leap.x,
        this.surface.y + 1,
      );
    } else {
      target = this.ledges.find((l) => l.id === leap.id && leap.x >= l.x0 && leap.x <= l.x1);
    }
    if (!target) return false;
    const y0 = this.surface.y - this.lift;
    this.flight = { x0: this.x, y0, x1: leap.x };
    this.surface = target;
    this.lift = target.y - y0;
    if (Math.abs(leap.x - this.x) > 2) this.facing = leap.x > this.x ? 1 : -1;
    return true;
  }

  private updateFlight(progress: number): void {
    const f = this.flight;
    if (!f) return;
    const t = Math.min(1, Math.max(0, (progress - AIR_FROM) / (AIR_TO - AIR_FROM)));
    const ease = t * t * (3 - 2 * t);
    this.x = f.x0 + (f.x1 - f.x0) * ease;
    const rise = Math.max(0, f.y0 - this.surface.y);
    const arc = Math.max(this.height * 0.25, rise * 0.3) * 4 * t * (1 - t);
    const feet = f.y0 + (this.surface.y - f.y0) * ease - arc;
    this.lift = this.surface.y - feet;
    if (progress >= 1) {
      this.x = f.x1;
      this.lift = 0;
      this.flight = null;
    }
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
        if (s.exit) {
          // Ушёл за край к соседнему монитору.
          this.mode = 'away';
          this.step = null;
          this.queue = [];
          this.onCross?.(s.exit);
          return;
        }
        this.advance(now, false);
      }
      return;
    }
    const sprite = this.sprites?.get(s.anim);
    const frames = sprite?.meta.frames.length ?? 60;
    const fps = sprite?.meta.fps ?? 12;
    const done = this.player.frame(now, frames, fps).done;
    if (this.flight) {
      const total = (frames / fps) * 1000;
      this.updateFlight(done ? 1 : this.player.elapsed(now) / total);
    }
    if (done) {
      this.pose = s.endPose;
      this.advance(now, false);
    }
  }

  /** Номер кадра idle, который показывался бы сейчас. */
  idleFrame(now: number): number {
    const meta = this.sprites?.get('idle')?.meta;
    return this.player.frame(now, meta?.frames.length ?? 60, meta?.fps ?? 12).index;
  }

  /** Что сейчас показывать: анимация, кадр, отражение. */
  currentFrame(now: number): { anim: AnimationName; index: number } {
    if (this.mode === 'held' || this.mode === 'falling') {
      const frames = this.sprites?.get('jump')?.meta.frames.length ?? 60;
      return { anim: 'jump', index: Math.floor(frames * HELD_FRAME) };
    }
    const bob = this.sprites?.get('bob');
    if (this.bob !== null && bob) {
      return { anim: 'bob', index: bobFrame(this.bob, bob.meta.frames.length) };
    }
    if (this.bobHold) return { anim: 'idle', index: BOB_BASE };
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
