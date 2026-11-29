/**
 * Мяуканье и мурчание, синтезированные в Web Audio.
 *
 * Готовые записи мяуканий скачать из этой среды не получилось, поэтому голос пока
 * синтезирован: пилообразный «голосовые связки» + фильтры-форманты, которые плавно
 * переходят «м-и-а-у». Плюс синтеза — мяукать можно на любой ноте, это нужно для
 * подпевания. Когда появятся записи настоящего Хэппи, их можно подставить сюда же.
 */

export interface MeowOptions {
  /** Основная высота голоса, Гц (кошки примерно 400–900). */
  pitch?: number;
  /** Длительность, секунды. */
  duration?: number;
  /** Громкость 0..1. */
  volume?: number;
  /** Короткое «мрр?» вместо полного «мяу». */
  short?: boolean;
  /** Ровная нота без «подъёма-спада» (для пения). */
  sung?: boolean;
}

/** Форманты (Гц) для звуков «м», «и», «а», «у». */
const VOWELS = {
  m: [300, 1000, 2400],
  i: [450, 2300, 3000],
  a: [900, 1500, 2700],
  u: [400, 850, 2400],
} as const;

/** Высота голоса в разные моменты мяуканья (доля от основной). */
export function meowPitchContour(sung: boolean): [number, number][] {
  return sung
    ? [
        [0, 0.97],
        [0.15, 1],
        [0.85, 1],
        [1, 0.94],
      ]
    : [
        [0, 0.82],
        [0.35, 1.12],
        [0.7, 1.0],
        [1, 0.72],
      ];
}

export function meow(ctx: BaseAudioContext, dest: AudioNode, opts: MeowOptions = {}): number {
  const pitch = opts.pitch ?? 620;
  const duration = opts.duration ?? (opts.short ? 0.28 : 0.62);
  const volume = opts.volume ?? 0.5;
  const t0 = ctx.currentTime + 0.01;
  const t1 = t0 + duration;

  const voice = ctx.createOscillator();
  voice.type = 'sawtooth';
  for (const [at, k] of meowPitchContour(!!opts.sung)) {
    const t = t0 + at * duration;
    if (at === 0) voice.frequency.setValueAtTime(pitch * k, t);
    else voice.frequency.exponentialRampToValueAtTime(pitch * k, t);
  }

  // Лёгкое вибрато делает голос живее.
  const vibrato = ctx.createOscillator();
  vibrato.frequency.value = 5.5;
  const vibratoDepth = ctx.createGain();
  vibratoDepth.gain.value = pitch * 0.015;
  vibrato.connect(vibratoDepth).connect(voice.frequency);

  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(volume, t0 + Math.min(0.06, duration * 0.2));
  out.gain.setValueAtTime(volume, t1 - Math.min(0.15, duration * 0.3));
  out.gain.exponentialRampToValueAtTime(0.0001, t1);
  out.connect(dest);

  const path: (keyof typeof VOWELS)[] = opts.short ? ['m', 'i', 'u'] : ['m', 'i', 'a', 'u'];
  const formantGains = [1, 0.6, 0.25];
  for (let f = 0; f < 3; f++) {
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 9;
    path.forEach((v, i) => {
      const t = t0 + (i / (path.length - 1)) * duration;
      const freq = VOWELS[v][f]!;
      if (i === 0) band.frequency.setValueAtTime(freq, t);
      else band.frequency.linearRampToValueAtTime(freq, t);
    });
    const g = ctx.createGain();
    g.gain.value = formantGains[f]! * 4;
    voice.connect(band).connect(g).connect(out);
  }

  voice.start(t0);
  vibrato.start(t0);
  voice.stop(t1 + 0.05);
  vibrato.stop(t1 + 0.05);
  return duration;
}

/** Тихое мурчание: шум, который «пульсирует» 25 раз в секунду. */
export function purr(ctx: BaseAudioContext, dest: AudioNode, seconds = 1.6, volume = 0.35): void {
  const t0 = ctx.currentTime + 0.01;
  const length = Math.ceil(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;

  const low = ctx.createBiquadFilter();
  low.type = 'lowpass';
  low.frequency.value = 180;

  const pulse = ctx.createGain();
  pulse.gain.value = 0;
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 25;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 1;
  lfo.connect(lfoDepth).connect(pulse.gain);

  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(volume, t0 + 0.3);
  out.gain.setValueAtTime(volume, t0 + seconds - 0.4);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + seconds);

  noise.connect(low).connect(pulse).connect(out).connect(dest);
  noise.start(t0);
  lfo.start(t0);
  noise.stop(t0 + seconds);
  lfo.stop(t0 + seconds);
}

/** Один общий звуковой движок на окно. Браузер разрешает звук только после первого действия. */
export class Voice {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  enabled = true;
  volume = 0.6;

  get context(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private output(): AudioNode {
    void this.context.resume();
    this.master!.gain.value = this.volume;
    return this.master!;
  }

  meow(opts: MeowOptions = {}): void {
    if (!this.enabled) return;
    const pitch = opts.pitch ?? 560 + Math.random() * 160;
    meow(this.context, this.output(), { ...opts, pitch });
  }

  purr(seconds?: number): void {
    if (!this.enabled) return;
    purr(this.context, this.output(), seconds);
  }
}
