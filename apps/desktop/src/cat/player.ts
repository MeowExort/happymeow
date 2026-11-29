import type { AnimationName } from '@happymeow/shared';

export interface PlayOptions {
  reverse?: boolean;
  /** Сколько играть зацикленно (мс). Без него анимация играется один раз. */
  durationMs?: number;
  /** Показывать только последний кадр. */
  hold?: boolean;
  /** Скорость воспроизведения, 1 — как в ролике. */
  speed?: number;
}

/**
 * Считает, какой кадр показывать. Время передаётся снаружи, поэтому логику легко проверять.
 */
export class Player {
  anim: AnimationName = 'idle';
  private startedAt = 0;
  private opts: PlayOptions = {};

  play(anim: AnimationName, now: number, opts: PlayOptions = {}): void {
    this.anim = anim;
    this.startedAt = now;
    this.opts = opts;
  }

  elapsed(now: number): number {
    return now - this.startedAt;
  }

  /** Номер кадра и закончилась ли анимация. */
  frame(now: number, frameCount: number, fps: number): { index: number; done: boolean } {
    const last = Math.max(0, frameCount - 1);
    const elapsed = Math.max(0, now - this.startedAt);
    const { reverse, durationMs, hold, speed = 1 } = this.opts;
    if (hold) {
      return { index: reverse ? 0 : last, done: durationMs !== undefined && elapsed >= durationMs };
    }
    const raw = Math.floor((elapsed / 1000) * fps * speed);
    if (durationMs !== undefined) {
      const i = frameCount > 0 ? raw % frameCount : 0;
      return { index: reverse ? last - i : i, done: elapsed >= durationMs };
    }
    const i = Math.min(raw, last);
    return { index: reverse ? last - i : i, done: raw > last };
  }
}
