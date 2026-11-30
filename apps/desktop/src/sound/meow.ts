/**
 * Голос кота.
 *
 * Мяуканья — настоящие записи (public/sound/meows, свободные лицензии, см. CREDITS.md).
 * Для пения запись проигрываем быстрее или медленнее, чтобы попасть в ноту: у каждой
 * записи в meows.json указана её собственная высота. Пока записи не загрузились (или если
 * не загрузились совсем), мяукаем синтезом: пилообразный «голос» + фильтры-форманты
 * «м-и-а-у». Мурчание синтезировано.
 */

import { detectPitch } from '../sing/analysis';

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

/** Запись мяуканья из meows.json. */
export interface MeowSample {
  file: string;
  /** Основная высота голоса на записи, Гц. */
  pitch: number;
  /** Длительность, секунды. */
  duration: number;
  /** Короткое «мр?» или полное «мяу». */
  kind: 'short' | 'long';
  /** Громкость, при которой записи звучат одинаково. */
  gain?: number;
}

/** Насколько можно ускорять и замедлять запись, пока она звучит естественно. */
const RATE_RANGE: [number, number] = [0.6, 1.7];

export interface SamplePick {
  index: number;
  rate: number;
}

/**
 * Какую запись взять и с какой скоростью играть. Для пения — ту, что после подгонки
 * высоты ближе всего по длительности к нужной ноте (из трёх лучших случайно).
 */
export function pickSample(
  samples: MeowSample[],
  opts: MeowOptions,
  random: () => number = Math.random,
): SamplePick | null {
  if (samples.length === 0) return null;
  const want = opts.short ? 'short' : 'long';
  let pool = samples.map((s, index) => ({ s, index })).filter((x) => x.s.kind === want);
  if (pool.length === 0) pool = samples.map((s, index) => ({ s, index }));
  // В ноту попадают только записи, которые не надо менять сильнее допустимого.
  if (opts.sung && opts.pitch) {
    const inRange = pool.filter(({ s }) => {
      const r = opts.pitch! / s.pitch;
      return r >= RATE_RANGE[0] && r <= RATE_RANGE[1];
    });
    if (inRange.length) pool = inRange;
  }
  const clamp = (r: number) => Math.min(RATE_RANGE[1], Math.max(RATE_RANGE[0], r));
  const rateFor = (s: MeowSample) =>
    opts.pitch ? clamp(opts.pitch / s.pitch) : 0.92 + random() * 0.16;
  if (opts.duration) {
    const d = opts.duration;
    pool.sort((a, b) => {
      const da = Math.abs(a.s.duration / rateFor(a.s) - d);
      const db = Math.abs(b.s.duration / rateFor(b.s) - d);
      return da - db;
    });
    pool = pool.slice(0, 3);
  }
  const chosen = pool[Math.floor(random() * pool.length) % pool.length]!;
  return { index: chosen.index, rate: rateFor(chosen.s) };
}

function playSample(
  ctx: BaseAudioContext,
  dest: AudioNode,
  buffer: AudioBuffer,
  info: MeowSample,
  rate: number,
  opts: MeowOptions,
): void {
  const t0 = ctx.currentTime + 0.01;
  const natural = buffer.duration / rate;
  // Для пения не тянем ноту дольше нужного: плавно гасим.
  const length = opts.sung && opts.duration ? Math.min(natural, opts.duration) : natural;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  const volume = (opts.volume ?? 0.5) * (info.gain ?? 1) * 1.6;
  const g = ctx.createGain();
  g.gain.setValueAtTime(volume, t0);
  if (length < natural) {
    g.gain.setValueAtTime(volume, t0 + length * 0.75);
    g.gain.linearRampToValueAtTime(0.0001, t0 + length);
  }
  source.connect(g).connect(dest);
  source.start(t0);
  source.stop(t0 + length + 0.02);
}

/** Высота ровной середины записи: её и тянем. Если сильно расходится с указанной, верим указанной. */
function middlePitch(buffer: AudioBuffer, listed: number): number {
  const data = buffer.getChannelData(0);
  const from = Math.floor(data.length * 0.4);
  const heard = detectPitch(data.subarray(from, from + 4096), buffer.sampleRate, 250, 1100, 0.3);
  return heard && Math.abs(heard / listed - 1) < 0.15 ? heard : listed;
}

/** Через сколько секунд запись доходит до 70% своей наибольшей громкости: там мы слышим долю. */
export function riseTime(data: Float32Array, rate: number): number {
  const step = Math.round(rate * 0.01);
  const env: number[] = [];
  for (let i = 0; i + step <= data.length; i += step) {
    let e = 0;
    for (let k = 0; k < step; k++) e += data[i + k]! * data[i + k]!;
    env.push(Math.sqrt(e / step));
  }
  const peak = Math.max(0, ...env);
  const at = env.findIndex((e) => e >= peak * 0.7);
  return Math.max(0, at) * 0.01;
}

/** Один общий звуковой движок на окно. Браузер разрешает звук только после первого действия. */
export class Voice {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  enabled = true;
  volume = 0.6;
  private samples: MeowSample[] = [];
  private buffers: AudioBuffer[] = [];
  /** Через сколько секунд запись звучит громче всего. */
  private rises: number[] = [];
  private loading: Promise<void> | null = null;

  /** `base` — папка с meows.json и записями. */
  constructor(private base = '/sound/meows/') {}

  /** Загрузить записи мяуканий. Ошибки не страшны: останется синтез. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      const res = await fetch(this.base + 'meows.json');
      if (!res.ok) return;
      const list = (await res.json()) as MeowSample[];
      const ctx = this.context;
      const decoded = await Promise.all(
        list.map(async (s) => {
          try {
            const data = await (await fetch(this.base + s.file)).arrayBuffer();
            return { s, buffer: await ctx.decodeAudioData(data) };
          } catch {
            return null;
          }
        }),
      );
      for (const d of decoded) {
        if (!d) continue;
        this.samples.push({ ...d.s, pitch: middlePitch(d.buffer, d.s.pitch) });
        this.buffers.push(d.buffer);
        this.rises.push(riseTime(d.buffer.getChannelData(0), d.buffer.sampleRate));
      }
    })().catch(() => {});
    return this.loading;
  }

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
    const pick = pickSample(this.samples, opts);
    if (pick) {
      const info = this.samples[pick.index]!;
      playSample(this.context, this.output(), this.buffers[pick.index]!, info, pick.rate, opts);
      return;
    }
    const pitch = opts.pitch ?? 560 + Math.random() * 160;
    meow(this.context, this.output(), { ...opts, pitch });
  }

  /**
   * Спеть короткое «мяу» целиком так, чтобы громче всего оно прозвучало через `inMs` мс.
   * Возвращает, через сколько мс звук начнётся и сколько продлится; null — не вышло.
   */
  singAt(freq: number, inMs: number): { startMs: number; lengthMs: number } | null {
    if (!this.enabled) return null;
    const pick = pickSample(this.samples, { pitch: freq, sung: true, short: true });
    if (!pick) return null;
    const info = this.samples[pick.index]!;
    const buffer = this.buffers[pick.index]!;
    const ctx = this.context;
    const out = this.output();
    const latency = (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
    const rise = (this.rises[pick.index]! / pick.rate) * 1000;
    const startMs = Math.max(0, inMs - rise - latency);
    const at = ctx.currentTime + startMs / 1000;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pick.rate;
    const g = ctx.createGain();
    g.gain.value = 0.5 * (info.gain ?? 1) * 1.6;
    source.connect(g).connect(out);
    source.start(at);
    source.onended = () => g.disconnect();
    return { startMs: startMs + latency, lengthMs: (buffer.duration / pick.rate) * 1000 };
  }

  purr(seconds?: number): void {
    if (!this.enabled) return;
    purr(this.context, this.output(), seconds);
  }
}
