/**
 * Разбор музыки для подпевания: где начинаются ноты (ритм) и какая это нота (тон).
 * Только чистые функции над массивами чисел, без Web Audio, — их проверяют тесты.
 */

/**
 * Спектральный поток: насколько громкость по частотам выросла с прошлого кадра.
 * Резкий рост означает начало ноты или удар. На вход — спектр в децибелах.
 */
export function spectralFlux(prev: Float32Array, cur: Float32Array): number {
  let sum = 0;
  const n = Math.min(prev.length, cur.length);
  for (let i = 0; i < n; i++) {
    const a = dbToMag(prev[i]!);
    const b = dbToMag(cur[i]!);
    const d = b - a;
    if (d > 0) sum += d;
  }
  return sum / Math.max(1, n);
}

function dbToMag(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.pow(10, db / 20);
}

export interface OnsetOptions {
  /** Сколько прошлых значений берём для порога. */
  window?: number;
  /** Во сколько раз поток должен превышать типичный уровень. */
  sensitivity?: number;
  /** Минимальная пауза между нотами, мс. */
  minGapMs?: number;
  /** Ниже этого уровня — тишина, ноты не ищем. */
  floor?: number;
}

/** Находит начала нот в потоке значений спектрального потока. */
export class OnsetDetector {
  private history: number[] = [];
  private lastOnset = -Infinity;
  private readonly window: number;
  private readonly sensitivity: number;
  private readonly minGapMs: number;
  private readonly floor: number;

  constructor(opts: OnsetOptions = {}) {
    this.window = opts.window ?? 30;
    this.sensitivity = opts.sensitivity ?? 1.8;
    this.minGapMs = opts.minGapMs ?? 180;
    this.floor = opts.floor ?? 1e-4;
  }

  /** Возвращает силу ноты 0..1, если в этот момент началась нота, иначе null. */
  push(flux: number, timeMs: number): number | null {
    const hist = this.history;
    const sorted = [...hist].sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
    const mean = hist.length ? hist.reduce((s, v) => s + v, 0) / hist.length : 0;
    hist.push(flux);
    if (hist.length > this.window) hist.shift();
    if (hist.length < 5) return null;
    const threshold = Math.max(this.floor, median * this.sensitivity + mean * 0.2);
    if (flux > threshold && timeMs - this.lastOnset >= this.minGapMs) {
      this.lastOnset = timeMs;
      return Math.min(1, (flux - threshold) / (threshold * 3) + 0.3);
    }
    return null;
  }

  /** Не искать ноты до этого момента (пока кот мяукает сам, чтобы не слушать себя). */
  mute(untilMs: number): void {
    this.lastOnset = Math.max(this.lastOnset, untilMs - this.minGapMs);
  }
}

/**
 * Высота основного тона алгоритмом YIN (de Cheveigné & Kawahara, 2002).
 * Возвращает частоту в Гц или null, если тона нет (шум, тишина, аккорд без явной ноты).
 */
export function detectPitch(
  samples: Float32Array,
  sampleRate: number,
  minHz = 80,
  maxHz = 1100,
  threshold = 0.15,
): number | null {
  const n = samples.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += samples[i]! * samples[i]!;
  if (energy / n < 1e-6) return null;

  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(Math.floor(n / 2), Math.ceil(sampleRate / minHz));
  const diff = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i < n - maxLag; i++) {
      const d = samples[i]! - samples[i + lag]!;
      s += d * d;
    }
    diff[lag] = s;
  }
  // Нормированная разность.
  const cmnd = new Float32Array(maxLag + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    running += diff[lag]!;
    cmnd[lag] = running > 0 ? (diff[lag]! * lag) / running : 1;
  }
  let lag = -1;
  for (let t = minLag; t <= maxLag; t++) {
    if (cmnd[t]! < threshold) {
      while (t + 1 <= maxLag && cmnd[t + 1]! < cmnd[t]!) t++;
      lag = t;
      break;
    }
  }
  if (lag < 0) return null;
  // Уточняем между отсчётами параболой.
  const a = cmnd[lag - 1] ?? cmnd[lag]!;
  const b = cmnd[lag]!;
  const c = cmnd[lag + 1] ?? cmnd[lag]!;
  const denom = a - 2 * b + c;
  const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
  return sampleRate / (lag + shift);
}

/**
 * Переносит ноту в диапазон кошачьего голоса (по умолчанию ля 440 — ля 880),
 * сохраняя её название: до остаётся до, только в другой октаве.
 */
export function toCatRange(freq: number, low = 440): number {
  if (!(freq > 0) || !Number.isFinite(freq)) return low;
  let f = freq;
  while (f < low) f *= 2;
  while (f >= low * 2) f /= 2;
  return f;
}

/** Название ноты, для отладки: 440 → «A4». */
export function noteName(freq: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/** Быстрое преобразование Фурье на месте (длина — степень двойки). */
export function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Спектр кадра в децибелах (окно Ханна), первые `bins` полос. */
export function spectrumDb(frame: Float32Array, bins = frame.length / 2): Float32Array {
  const n = frame.length;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  for (let i = 0; i < n; i++) re[i] = frame[i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  fft(re, im);
  const out = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    const mag = Math.hypot(re[i]!, im[i]!) / n;
    out[i] = 20 * Math.log10(mag + 1e-12);
  }
  return out;
}

export interface Tempo {
  bpm: number;
  /** Насколько уверенно слышен ровный ритм, 0..1. */
  confidence: number;
  /** Время (мс) ближайшей прошедшей доли. */
  lastBeat: number;
}

/**
 * Темп музыки по «огибающей» нот: автокорреляция за последние секунды ищет период,
 * с которым повторяются удары (от 70 до 180 ударов в минуту), а потом — момент доли.
 */
export class TempoTracker {
  private env: number[] = [];
  private times: number[] = [];
  private readonly maxLen: number;

  /** `frameMs` — шаг между значениями огибающей. */
  constructor(
    private readonly frameMs: number,
    seconds = 8,
  ) {
    this.maxLen = Math.round((seconds * 1000) / frameMs);
  }

  push(value: number, timeMs: number): void {
    this.env.push(value);
    this.times.push(timeMs);
    if (this.env.length > this.maxLen) {
      this.env.shift();
      this.times.shift();
    }
  }

  reset(): void {
    this.env = [];
    this.times = [];
  }

  estimate(): Tempo | null {
    const n = this.env.length;
    if (n < this.maxLen / 2) return null;
    const mean = this.env.reduce((s, v) => s + v, 0) / n;
    const rect = this.env.map((v) => Math.max(0, v - mean));
    const rectMean = rect.reduce((s, v) => s + v, 0) / n;
    const x = rect.map((v) => v - rectMean);
    let zero = 0;
    for (const v of x) zero += v * v;
    if (zero <= 0) return null;
    const minLag = Math.floor(60000 / 180 / this.frameMs);
    const maxLag = Math.ceil(60000 / 70 / this.frameMs);
    let best = -1;
    let bestScore = 0;
    for (let lag = minLag; lag <= maxLag && lag < n / 2; lag++) {
      let s = 0;
      for (let i = lag; i < n; i++) s += x[i]! * x[i - lag]!;
      s /= n - lag;
      // Слегка предпочитаем темп около 120: так реже путаем с половинным и двойным.
      const bpm = 60000 / (lag * this.frameMs);
      const weight = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
      if (s * weight > bestScore) {
        bestScore = s * weight;
        best = lag;
      }
    }
    if (best < 0) return null;
    // Уточняем период параболой по соседям.
    const ac = (lag: number) => {
      let s = 0;
      for (let i = lag; i < n; i++) s += x[i]! * x[i - lag]!;
      return s / (n - lag);
    };
    const a = ac(best - 1);
    const b = ac(best);
    const c = ac(best + 1);
    const denom = a - 2 * b + c;
    const period = best + (denom !== 0 ? (0.5 * (a - c)) / denom : 0);
    const confidence = Math.min(1, b / (zero / n));
    // Фаза: где на сетке с этим периодом сумма огибающей больше всего.
    let bestPhase = 0;
    let phaseScore = -1;
    const steps = Math.max(1, Math.round(period));
    for (let p = 0; p < steps; p++) {
      let s = 0;
      for (let t = n - 1 - p; t >= 0; t -= period) s += x[Math.round(t)] ?? 0;
      if (s > phaseScore) {
        phaseScore = s;
        bestPhase = p;
      }
    }
    const lastBeat = this.times[n - 1 - bestPhase]!;
    return { bpm: 60000 / (period * this.frameMs), confidence, lastBeat };
  }
}
