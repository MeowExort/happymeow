import type { CatStyle } from './sprites';

/** Настройки приложения. Хранятся локально и (стиль, звук) синхронизируются с аккаунтом. */
export interface AppSettings {
  style: CatStyle;
  /** Мяуканье и мурчание. */
  sound: boolean;
  /** Громкость 0..1. */
  volume: number;
  /** «Не мешать»: кот больше спит, не носится и не мяукает. */
  quiet: boolean;
  /** Качать головой под музыку (раньше кот ещё и подпевал, отсюда имя). */
  sing: boolean;
  /** Смотреть видео вместе с человеком. */
  watchVideo: boolean;
  /** Кот спрятан. */
  hidden: boolean;
  /** Высота кота на экране в логических пикселях. */
  catHeight: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  style: 'cartoon',
  sound: true,
  volume: 0.6,
  quiet: false,
  sing: false,
  watchVideo: true,
  hidden: false,
  catHeight: 150,
};

/** Приводит то, что лежит в хранилище, к корректным настройкам. */
export function normalizeSettings(raw: unknown): AppSettings {
  const s = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object') return s;
  const r = raw as Record<string, unknown>;
  if (r.style === 'cartoon' || r.style === 'chibi') s.style = r.style;
  for (const key of ['sound', 'quiet', 'sing', 'watchVideo', 'hidden'] as const) {
    if (typeof r[key] === 'boolean') s[key] = r[key];
  }
  if (typeof r.volume === 'number' && Number.isFinite(r.volume)) {
    s.volume = Math.min(1, Math.max(0, r.volume));
  }
  if (typeof r.catHeight === 'number' && Number.isFinite(r.catHeight)) {
    s.catHeight = Math.min(400, Math.max(80, Math.round(r.catHeight)));
  }
  return s;
}
