/**
 * Протяжная нота из настоящего мяуканья. Запись играет с начала («мя»), а её середина («а»)
 * повторяется короткими перекрывающимися кусочками (гранулами), пока нота звучит.
 * Кусочки берём в одной фазе голоса, чтобы звук не «булькал».
 */
import type { MeowSample } from './meow';

/** Длина кусочка и шаг между ними, секунды. Перекрываются наполовину. */
const GRAIN = 0.09;
const STEP = GRAIN / 2;
/** Насколько вперёд ставим кусочки в очередь. */
const AHEAD = 0.12;
/** Где в записи начинается и кончается ровная середина, доля длины. */
const MIDDLE: [number, number] = [0.35, 0.6];
/** Сколько длится переход к новой высоте и затухание, секунды. */
const GLIDE = 0.06;
const RELEASE = 0.14;
const RATE_RANGE: [number, number] = [0.6, 1.7];

/** Запись, которую меньше всего придётся менять по высоте. Короткие не подходят: нечего тянуть. */
export function pickForNote(
  samples: MeowSample[],
  freq: number,
  random: () => number = Math.random,
): number | null {
  const cost = (s: MeowSample) => Math.abs(Math.log2(freq / s.pitch));
  const list = samples
    .map((s, index) => ({ s, index }))
    .filter(({ s }) => s.kind === 'long')
    .sort((a, b) => cost(a.s) - cost(b.s))
    .filter(({ s }, i, all) => i < 3 && cost(s) - cost(all[0]!.s) < 0.2);
  return list.length ? list[Math.floor(random() * list.length) % list.length]!.index : null;
}

export function rateFor(sample: MeowSample, freq: number): number {
  return Math.min(RATE_RANGE[1], Math.max(RATE_RANGE[0], freq / sample.pitch));
}

/** Откуда в записи взять кусочек, чтобы его фаза совпала с `phase` (в периодах голоса). */
export function grainOffset(
  sample: MeowSample,
  length: number,
  phase: number,
  spread: number,
): number {
  const period = 1 / sample.pitch;
  const from = length * MIDDLE[0];
  const room = Math.max(0, length * (MIDDLE[1] - MIDDLE[0]) - period);
  const whole = Math.floor((room * spread) / period) * period;
  return from + whole + (phase - Math.floor(phase)) * period;
}

export class SungNote {
  private gain: GainNode;
  private rate: number;
  private nextAt: number;
  private phase = 0;
  private spread = 0;
  private timer: number | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private attack: AudioBufferSourceNode;

  constructor(
    private ctx: BaseAudioContext,
    dest: AudioNode,
    private buffer: AudioBuffer,
    private sample: MeowSample,
    freq: number,
    volume: number,
  ) {
    const t0 = ctx.currentTime + 0.005;
    this.rate = rateFor(sample, freq);
    this.gain = ctx.createGain();
    this.gain.gain.setValueAtTime(volume * (sample.gain ?? 1) * 1.6, t0);
    this.gain.connect(dest);
    // Начало записи до середины, дальше её подхватывают кусочки.
    const head = (buffer.duration * MIDDLE[0]) / this.rate;
    this.attack = ctx.createBufferSource();
    this.attack.buffer = buffer;
    this.attack.playbackRate.value = this.rate;
    const env = ctx.createGain();
    env.gain.setValueAtTime(1, t0);
    env.gain.setValueAtTime(1, t0 + head);
    env.gain.linearRampToValueAtTime(0, t0 + head + STEP);
    this.attack.connect(env).connect(this.gain);
    this.attack.start(t0);
    this.attack.stop(t0 + head + STEP);
    this.nextAt = t0 + head;
    this.timer = window.setInterval(() => this.schedule(), 30);
  }

  private schedule(): void {
    while (this.nextAt < this.ctx.currentTime + AHEAD) {
      const at = Math.max(this.nextAt, this.ctx.currentTime);
      this.spread = (this.spread + 0.37) % 1;
      const src = this.ctx.createBufferSource();
      src.buffer = this.buffer;
      src.playbackRate.value = this.rate;
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(1, at + STEP);
      env.gain.linearRampToValueAtTime(0, at + GRAIN);
      src.connect(env).connect(this.gain);
      src.start(at, grainOffset(this.sample, this.buffer.duration, this.phase, this.spread));
      src.stop(at + GRAIN);
      this.sources.add(src);
      src.onended = () => {
        this.sources.delete(src);
        env.disconnect();
      };
      this.phase += STEP * this.rate * this.sample.pitch;
      this.nextAt = at + STEP;
    }
  }

  /** Плавно перейти на другую высоту. */
  glide(freq: number): void {
    this.rate = rateFor(this.sample, freq);
    const t = this.ctx.currentTime;
    for (const s of [this.attack, ...this.sources]) {
      s.playbackRate.cancelScheduledValues(t);
      s.playbackRate.setTargetAtTime(this.rate, t, GLIDE / 3);
    }
  }

  release(): void {
    if (this.timer === null) return;
    window.clearInterval(this.timer);
    this.timer = null;
    const t = this.ctx.currentTime;
    this.gain.gain.cancelScheduledValues(t);
    this.gain.gain.setTargetAtTime(0, t, RELEASE / 4);
    window.setTimeout(() => this.gain.disconnect(), (RELEASE + AHEAD) * 1000 + 200);
  }
}
