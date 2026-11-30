import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart';
import type { AppSettings, PublicUser } from '@happymeow/shared';
import {
  ApiFailure,
  logout,
  me,
  requestCode,
  serverUrl,
  setServerUrl,
  verifyCode,
} from '../account/api';
import { loadSettings, onSettingsChange, updateSettings } from './store';
import { SING_ERROR_KEY } from '../sing/singer';

const inTauri = '__TAURI_INTERNALS__' in window;
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

// ---- Настройки кота ----
function render(s: AppSettings): void {
  for (const el of document.querySelectorAll<HTMLInputElement>('input[name]')) {
    const key = el.name as keyof AppSettings;
    if (!(key in s)) continue;
    const v = s[key];
    if (el.type === 'radio') el.checked = el.value === v;
    else if (el.type === 'checkbox') el.checked = !!v;
    else el.value = String(v);
  }
}

document.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (!el.name || el.closest('form')) return;
  const key = el.name as keyof AppSettings;
  let value: unknown;
  if (el.type === 'checkbox') value = el.checked;
  else if (el.type === 'range') value = Number(el.value);
  else value = el.value;
  updateSettings({ [key]: value } as Partial<AppSettings>);
});

render(loadSettings());
onSettingsChange(render);

$('#demo').addEventListener('click', () => {
  if (inTauri) void emitTo('cat', 'sing-demo');
});

// Почему не получилось подпевать: показываем, пока снова не включат.
const singError = $('#sing-error');
function showSingError(): void {
  try {
    singError.textContent = localStorage.getItem(SING_ERROR_KEY) ?? '';
  } catch {
    singError.textContent = '';
  }
}
showSingError();
window.addEventListener('storage', (e) => {
  if (e.key === SING_ERROR_KEY) showSingError();
});
// Индикатор: доходит ли до кота звук компьютера и слышен ли ритм.
const meter = $('#sing-meter');
const status = $('#sing-status');
if (inTauri) {
  void listen<{ level: number; bpm: number | null }>('sing-level', (e) => {
    const { level, bpm } = e.payload;
    // Громкость в децибелах от −60 до 0 — на всю ширину полоски.
    const db = 20 * Math.log10(Math.max(level, 1e-6));
    meter.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
    const on = $<HTMLInputElement>('input[name="sing"]').checked;
    status.textContent = !on
      ? 'Хэппи пока не слушает'
      : level < 0.004
        ? 'Тишина: включите музыку'
        : bpm
          ? `Хэппи слышит музыку, темп ~${bpm} уд/мин`
          : 'Хэппи слышит звук';
  });
}
$<HTMLInputElement>('input[name="sing"]').addEventListener('change', () => {
  try {
    localStorage.removeItem(SING_ERROR_KEY);
  } catch {
    // ничего
  }
  showSingError();
});

// ---- Автозапуск ----
const autostart = $<HTMLInputElement>('#autostart');
if (inTauri) {
  void isEnabled().then((on) => (autostart.checked = on));
  autostart.addEventListener('change', () => void (autostart.checked ? enable() : disable()));
} else {
  autostart.disabled = true;
}
$('#quit').addEventListener('click', () => {
  if (inTauri) void invoke('quit_app');
});

// ---- Аккаунт ----
const errorEl = $('#account-error');
let pendingEmail = '';

function showError(e: unknown): void {
  errorEl.textContent =
    e instanceof ApiFailure ? e.message : 'Что-то пошло не так. Попробуйте ещё раз.';
}

const STATUS_TEXT: Record<PublicUser['status'], string> = {
  pending: 'Ждём, когда администратор откроет доступ. Хэппи появится сам, как только это случится.',
  approved: 'Доступ открыт. Хэппи живёт на всех ваших компьютерах.',
  blocked: 'Доступ закрыт. Если это ошибка, напишите нам.',
};

function showView(view: 'offline' | 'email' | 'code' | 'in', user?: PublicUser): void {
  $('#account-offline').hidden = view !== 'offline';
  $('#login-email').hidden = view !== 'email';
  $('#login-code').hidden = view !== 'code';
  $('#logged-in').hidden = view !== 'in';
  if (user) {
    $('#user-email').textContent = user.email;
    $('#user-status').textContent = STATUS_TEXT[user.status];
  }
  if (view === 'code') $('#code-email').textContent = pendingEmail;
}

let poll: number | null = null;

async function refresh(): Promise<void> {
  errorEl.textContent = '';
  $<HTMLInputElement>('#server-form input').value = serverUrl() ?? '';
  if (!serverUrl()) return showView('offline');
  try {
    const user = await me();
    if (!user) return showView('email');
    showView('in', user);
    // Ждём одобрения: проверяем раз в 20 секунд.
    if (user.status === 'pending' && poll === null) {
      poll = window.setInterval(async () => {
        const u = await me().catch(() => null);
        if (u?.status === 'approved') {
          window.clearInterval(poll!);
          poll = null;
          // Сообщаем окну кота, что можно появляться.
          localStorage.setItem('happymeow.token', localStorage.getItem('happymeow.token') ?? '');
          showView('in', u);
          if (inTauri) void emitTo('cat', 'account-changed');
        }
      }, 20_000);
    }
  } catch (e) {
    showView('email');
    showError(e);
  }
}

$<HTMLFormElement>('#login-email').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  pendingEmail = String(new FormData(form).get('email') ?? '').trim();
  try {
    await requestCode(pendingEmail);
    errorEl.textContent = '';
    showView('code');
  } catch (err) {
    showError(err);
  }
});

$<HTMLFormElement>('#login-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = String(new FormData(e.target as HTMLFormElement).get('code') ?? '').trim();
  try {
    const user = await verifyCode(pendingEmail, code);
    showView('in', user);
    if (inTauri) void emitTo('cat', 'account-changed');
    void refresh();
  } catch (err) {
    showError(err);
  }
});

$('#code-back').addEventListener('click', () => showView('email'));

$('#logout').addEventListener('click', async () => {
  await logout().catch(() => undefined);
  if (inTauri) void emitTo('cat', 'account-changed');
  void refresh();
});

$<HTMLFormElement>('#server-form').addEventListener('submit', (e) => {
  e.preventDefault();
  setServerUrl(String(new FormData(e.target as HTMLFormElement).get('server') ?? ''));
  if (inTauri) void emitTo('cat', 'account-changed');
  void refresh();
});

void refresh();
