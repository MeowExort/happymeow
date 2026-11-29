/**
 * Живой Хэппи на главной странице: те же спрайты и тот же проигрыватель, что в приложении,
 * только по простому сценарию. Если спрайтов ещё нет, показываем картинку.
 */
import type { AnimationName, CatStyle } from '@happymeow/shared';
import { Player, type PlayOptions } from '../../desktop/src/cat/player';
import { loadSprites, type SpriteSet } from '../../desktop/src/cat/sprites';

interface Step extends PlayOptions {
  anim: AnimationName;
  /** Пройти к другому краю сцены. */
  cross?: boolean;
}

/** Один круг жизни кота на сцене. Каждый шаг начинается в той позе, где закончился прошлый. */
const SCRIPT: Step[] = [
  { anim: 'idle', durationMs: 4000 },
  { anim: 'groom' },
  { anim: 'idle', durationMs: 2500 },
  { anim: 'get_up' },
  { anim: 'walk', cross: true },
  { anim: 'get_up', reverse: true },
  { anim: 'stretch' },
  { anim: 'stretch', reverse: true },
  { anim: 'idle', durationMs: 2000 },
  { anim: 'lie_down' },
  { anim: 'fall_asleep' },
  { anim: 'sleep', durationMs: 7000 },
  { anim: 'wake_up' },
  { anim: 'jump' },
];

export class Stage {
  private sprites: SpriteSet | null = null;
  private player = new Player();
  private step = 0;
  private x = 0.3;
  private facing: 1 | -1 = 1;
  private target = 0.3;
  private raf = 0;
  /** Шаги вне сценария (реакция на клик), играются первыми. */
  private queue: Step[] = [];
  private cur: Step = SCRIPT[0]!;
  private visible = true;

  constructor(
    private canvas: HTMLCanvasElement,
    private reducedMotion: boolean,
  ) {
    new IntersectionObserver(([e]) => {
      this.visible = !!e?.isIntersecting;
      if (this.visible) this.kick();
    }).observe(canvas);
  }

  /** Загрузить спрайты стиля. false — спрайтов нет, нужна картинка вместо них. */
  async setStyle(style: CatStyle): Promise<boolean> {
    const size = window.devicePixelRatio > 1.5 ? 512 : 256;
    const set = await loadSprites(style, size, `${import.meta.env.BASE_URL}cat`);
    if (!set) return false;
    this.sprites = set;
    this.step = SCRIPT.length - 1;
    this.next(performance.now());
    this.kick();
    return true;
  }

  /** Погладили кота: если он сидит — подпрыгивает. */
  poke(): void {
    const anim = this.player.anim;
    if (anim === 'idle' || anim === 'groom') {
      this.queue = [{ anim: 'jump' }, { anim: 'idle', durationMs: 1500 }];
      this.next(performance.now());
    }
  }

  /** Попала ли точка экрана в кота. */
  hit(px: number, py: number): boolean {
    const r = this.canvas.getBoundingClientRect();
    const h = this.catHeight(r.height);
    const cx = r.left + this.catX(r.width, r.height);
    const floor = r.height - 8;
    return Math.abs(px - cx) < h * 0.45 && py - r.top > floor - h && py - r.top < floor;
  }

  private catHeight(stageH: number): number {
    return Math.min(220, stageH * 0.82);
  }

  /** Положение кота в пикселях: на узкой сцене не даём ему уйти за край. */
  private catX(w: number, h: number): number {
    const margin = Math.min(w / 2, this.catHeight(h) * 0.55);
    return Math.max(margin, Math.min(w - margin, this.x * w));
  }

  private next(now: number): void {
    let s = this.queue.shift();
    if (!s) {
      this.step = (this.step + 1) % SCRIPT.length;
      s = SCRIPT[this.step]!;
    }
    this.cur = s;
    if (s.cross) {
      this.target = this.x < 0.5 ? 0.78 : 0.22;
      this.facing = this.target > this.x ? 1 : -1;
    }
    this.player.play(s.anim, now, s);
  }

  private kick(): void {
    if (!this.raf && this.sprites && this.visible) this.raf = requestAnimationFrame(this.frame);
  }

  private last = 0;
  private frame = (now: number): void => {
    this.raf = 0;
    const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
    this.last = now;
    const sprites = this.sprites;
    if (!sprites) return;
    const s = this.cur;
    const sprite = sprites.get(s.anim);
    if (!sprite) {
      this.next(now);
    } else {
      const { meta, image } = sprite;
      let done: boolean;
      let index: number;
      if (s.cross) {
        const speed = this.reducedMotion ? 1 : 0.11;
        const dir = Math.sign(this.target - this.x);
        this.x += dir * speed * dt;
        done = Math.sign(this.target - this.x) !== dir;
        if (done) this.x = this.target;
        index = Math.floor((this.player.elapsed(now) / 1000) * meta.fps) % meta.frames.length;
      } else {
        ({ index, done } = this.player.frame(now, meta.frames.length, meta.fps));
      }
      this.draw(image, meta, index);
      if (done) this.next(now);
    }
    if (this.visible) this.raf = requestAnimationFrame(this.frame);
  };

  private draw(
    image: HTMLImageElement,
    meta: NonNullable<ReturnType<SpriteSet['get']>>['meta'],
    index: number,
  ): void {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const f = meta.frames[index] ?? meta.frames[0];
    if (!f) return;
    const k = this.catHeight(h) / meta.cellHeight;
    // мягкая тень под котом
    g.fillStyle = 'rgba(60, 40, 20, 0.12)';
    g.beginPath();
    const cx = this.catX(w, h);
    g.ellipse(cx, h - 8, this.catHeight(h) * 0.32, 7, 0, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.translate(cx, h - 8);
    g.scale(this.facing, 1);
    g.drawImage(
      image,
      f.x,
      f.y,
      meta.cellWidth,
      meta.cellHeight,
      -meta.anchorX * k,
      -meta.anchorY * k,
      meta.cellWidth * k,
      meta.cellHeight * k,
    );
    g.restore();
  }
}
