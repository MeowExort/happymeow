import type {
  ApiError,
  DeviceInfo,
  MeResponse,
  PublicUser,
  VerifyCodeResponse,
} from '@happymeow/shared';
import { deviceId } from '../settings/store';

const TOKEN_KEY = 'happymeow.token';
const SERVER_KEY = 'happymeow.server';

/**
 * Адрес сервера. Задаётся при сборке (VITE_SERVER_URL) или вручную в настройках.
 * Если адреса нет, приложение работает без аккаунта: кот живёт только на этом компьютере.
 */
export function serverUrl(): string | null {
  const manual = localStorage.getItem(SERVER_KEY);
  const built = import.meta.env.VITE_SERVER_URL as string | undefined;
  const url = (manual || built || '').trim().replace(/\/+$/, '');
  return url || null;
}

export function setServerUrl(url: string): void {
  if (url.trim()) localStorage.setItem(SERVER_KEY, url.trim());
  else localStorage.removeItem(SERVER_KEY);
}

export function token(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

function setToken(t: string | null): void {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const base = serverUrl();
  if (!base) throw new ApiFailure(0, 'no_server', 'Сервер не настроен');
  const headers = new Headers(init.headers);
  if (init.body) headers.set('content-type', 'application/json');
  const t = token();
  if (t) headers.set('authorization', `Bearer ${t}`);
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, { ...init, headers });
  } catch {
    throw new ApiFailure(0, 'network', 'Нет связи с сервером');
  }
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as T | ApiError | null;
  if (!res.ok) {
    const err = body as ApiError | null;
    throw new ApiFailure(res.status, err?.error ?? 'error', err?.message ?? `Ошибка ${res.status}`);
  }
  return body as T;
}

export function thisDevice(): DeviceInfo {
  const ua = navigator.userAgent;
  const platform = /Windows/i.test(ua) ? 'windows' : /Mac/i.test(ua) ? 'macos' : 'linux';
  const names: Record<string, string> = { windows: 'Windows', macos: 'Mac', linux: 'Linux' };
  return { id: deviceId(), name: `Компьютер (${names[platform]})`, platform };
}

export async function requestCode(email: string): Promise<void> {
  await call('/api/auth/request-code', { method: 'POST', body: JSON.stringify({ email }) });
}

export async function verifyCode(email: string, code: string): Promise<PublicUser> {
  const res = await call<VerifyCodeResponse>('/api/auth/verify', {
    method: 'POST',
    body: JSON.stringify({ email, code, device: thisDevice() }),
  });
  setToken(res.token);
  return res.user;
}

export async function me(): Promise<PublicUser | null> {
  if (!token()) return null;
  try {
    return (await call<MeResponse>('/api/me')).user;
  } catch (e) {
    if (e instanceof ApiFailure && e.status === 401) {
      setToken(null);
      return null;
    }
    throw e;
  }
}

export async function logout(): Promise<void> {
  try {
    await call('/api/auth/logout', { method: 'POST' });
  } finally {
    setToken(null);
  }
}

/** Адрес WebSocket синхронизации. */
export function syncUrl(): string | null {
  const base = serverUrl();
  const t = token();
  if (!base || !t) return null;
  return `${base.replace(/^http/, 'ws')}/api/sync?token=${encodeURIComponent(t)}`;
}
