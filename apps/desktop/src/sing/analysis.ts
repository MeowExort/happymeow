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
