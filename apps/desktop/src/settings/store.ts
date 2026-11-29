import { normalizeSettings, type AppSettings } from '@happymeow/shared';

const KEY = 'happymeow.settings';

export function loadSettings(): AppSettings {
  try {
    return normalizeSettings(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return normalizeSettings(null);
  }
}

export function saveSettings(s: AppSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Хранилище недоступно — настройки просто не сохранятся между запусками.
  }
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const next = normalizeSettings({ ...loadSettings(), ...patch });
  saveSettings(next);
  return next;
}

/** Окна приложения открыты с одного адреса, поэтому видят изменения друг друга. */
export function onSettingsChange(cb: (s: AppSettings) => void): void {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) cb(loadSettings());
  });
}

/** Постоянный случайный идентификатор этого компьютера. */
export function deviceId(): string {
  const k = 'happymeow.deviceId';
  let id = localStorage.getItem(k);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(k, id);
  }
  return id;
}
