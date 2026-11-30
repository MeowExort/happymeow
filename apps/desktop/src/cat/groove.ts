/**
 * Качание головой под музыку: какой кадр анимации bob показать. Кадр зависит от места в такте,
 * а не от времени, поэтому голова опускается ровно на долю. Между долями кадр совпадает
 * с кадром BOB_BASE анимации idle: там качание начинаем и заканчиваем, без скачка.
 */

/** Кадр idle, из которого собрана анимация (BASE в tools/sprites/bob.py). */
export const BOB_BASE = 30;
/** На сколько кадр idle может отличаться от BOB_BASE, чтобы начать. */
const NEAR = 1;
/** Если ритм пропал, а мы не между долями, доигрываем с прежней скоростью. */
const DEFAULT_PERIOD = 600;

export interface Beat {
  /** Место в долях: целое число — сама доля. */
  position: number;
  periodMs: number;
}

export interface GrooveInput {
  /** Где доля; null — ритма нет. */
  beat: Beat | null;
  /** Кот сидит спокойно (idle), и качать головой можно. */
  ready: boolean;
  /** Кадр idle, который показывался бы сейчас. */
  idleFrame: number;
  now: number;
}

export interface GrooveOutput {
  /** Место в такте для анимации bob, 0..2; null — показываем обычную анимацию. */
  bob: number | null;
  /** Держать idle на кадре BOB_BASE: ждём середины между долями. */
  hold: boolean;
  /** Только что закончили: idle надо продолжить с кадра BOB_BASE. */
  ended: boolean;
  /** Номер доли, если она наступила в этом кадре. */
  hit: number | null;
}

export class Groove {
  private state: 'off' | 'wait' | 'on' = 'off';
  private position = 0;
  private period = DEFAULT_PERIOD;
  private at = 0;

  get active(): boolean {
    return this.state === 'on';
  }

  update(i: GrooveInput): GrooveOutput {
    const out: GrooveOutput = { bob: null, hold: false, ended: false, hit: null };
    const before = this.position;
    if (i.beat) {
      this.position = i.beat.position;
      this.period = i.beat.periodMs;
    } else {
      this.position += Math.max(0, i.now - this.at) / this.period;
    }
    this.at = i.now;

    if (!i.ready) {
      this.state = 'off';
      return out;
    }
    // Прошли ли середину между долями с прошлого кадра (и не скачком).
    const step = this.position - before;
    const middle =
      step > 0 && step < 0.5 && Math.floor(this.position + 0.5) > Math.floor(before + 0.5);
    if (this.state === 'off' && i.beat && Math.abs(i.idleFrame - BOB_BASE) <= NEAR) {
      this.state = 'wait';
    } else if (this.state === 'wait') {
      if (!i.beat) this.state = 'off';
      else if (middle) this.state = 'on';
    } else if (this.state === 'on' && !i.beat && middle) {
      this.state = 'off';
      out.ended = true;
    }
    out.hold = this.state === 'wait';
    if (this.state === 'on') {
      out.bob = ((this.position % 2) + 2) % 2;
      if (step > 0 && step < 0.5 && Math.floor(this.position) > Math.floor(before)) {
        out.hit = Math.floor(this.position);
      }
    }
    return out;
  }
}

/** Номер кадра bob для места в такте 0..2. */
export function bobFrame(bob: number, frames: number): number {
  return Math.round((bob / 2) * frames) % frames;
}
