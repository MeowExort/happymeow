/**
 * Протокол между приложением и сервером: HTTP API и сообщения синхронизации по WebSocket.
 */
import type { AppSettings } from './settings';

export type UserStatus = 'pending' | 'approved' | 'blocked';

export interface PublicUser {
  id: string;
  email: string;
  status: UserStatus;
  isAdmin: boolean;
}

export interface DeviceInfo {
  /** Случайный идентификатор, который приложение создаёт при первом запуске. */
  id: string;
  name: string;
  platform: string;
}

// ---- HTTP ----

export interface RequestCodeBody {
  email: string;
}

export interface VerifyCodeBody {
  email: string;
  code: string;
  device: DeviceInfo;
}

export interface VerifyCodeResponse {
  token: string;
  user: PublicUser;
}

export interface MeResponse {
  user: PublicUser;
}

export interface ApiError {
  error: string;
  message: string;
}

// ---- Синхронизация ----

/** Что делает кот: этого хватает, чтобы на другом компьютере он продолжил так же. */
export type CatPose = 'sit' | 'loaf' | 'sleep' | 'walk';

export interface CatSnapshot {
  pose: CatPose;
  /** Положение по горизонтали, доля ширины экрана 0..1. */
  x: number;
  facing: 1 | -1;
  /** Сколько кот уже спит, мс (для сна), чтобы не просыпался сразу после перехода. */
  sleptMs: number;
  /** Время снимка, мс с 1970 года. */
  at: number;
}

/** Настройки, которые общие для всех устройств аккаунта. */
export type SyncedSettings = Pick<AppSettings, 'style' | 'sound' | 'quiet'>;

export type ClientMessage =
  | { type: 'hello'; device: DeviceInfo }
  /**
   * Пользователь что-то делает на этом компьютере (двигает мышь, печатает).
   * claim: позвали кота кнопкой, он переходит сюда сразу, без паузы.
   */
  | { type: 'active'; claim?: boolean }
  /** Снимок кота. Принимается только от устройства, где кот сейчас живёт. */
  | { type: 'cat'; cat: CatSnapshot }
  | { type: 'settings'; settings: Partial<SyncedSettings> };

export type ServerMessage =
  | {
      type: 'welcome';
      activeDeviceId: string | null;
      cat: CatSnapshot | null;
      settings: Partial<SyncedSettings>;
    }
  /** Кот перешёл на другое устройство. */
  | { type: 'moved'; deviceId: string; deviceName: string; cat: CatSnapshot | null }
  | { type: 'settings'; settings: Partial<SyncedSettings> }
  | { type: 'denied'; reason: 'unauthorized' | 'pending' | 'blocked' };

/**
 * Сколько пользователь должен не трогать компьютер, где сейчас кот, чтобы кот перешёл
 * на другой. Без паузы кот метался бы туда-сюда, если работать на двух сразу.
 */
export const HANDOVER_IDLE_MS = 20_000;

export interface ActiveDeviceState {
  deviceId: string | null;
  /** Когда на этом устройстве последний раз была активность пользователя. */
  lastActiveAt: number;
  /** Подключено ли это устройство сейчас. */
  online: boolean;
}

/** Решает, должен ли кот перейти на устройство, где сейчас появилась активность. */
export function shouldHandOver(
  current: ActiveDeviceState,
  candidateDeviceId: string,
  now: number,
): boolean {
  if (current.deviceId === candidateDeviceId) return false;
  if (current.deviceId === null || !current.online) return true;
  return now - current.lastActiveAt >= HANDOVER_IDLE_MS;
}

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  switch (m.type) {
    case 'hello': {
      const d = m.device as Record<string, unknown> | undefined;
      return (
        !!d &&
        typeof d.id === 'string' &&
        d.id.length > 0 &&
        d.id.length <= 64 &&
        typeof d.name === 'string' &&
        d.name.length <= 100 &&
        typeof d.platform === 'string' &&
        d.platform.length <= 32
      );
    }
    case 'active':
      return m.claim === undefined || typeof m.claim === 'boolean';
    case 'cat':
      return isCatSnapshot(m.cat);
    case 'settings':
      return !!m.settings && typeof m.settings === 'object';
    default:
      return false;
  }
}

export function isCatSnapshot(value: unknown): value is CatSnapshot {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return (
    (c.pose === 'sit' || c.pose === 'loaf' || c.pose === 'sleep' || c.pose === 'walk') &&
    typeof c.x === 'number' &&
    c.x >= 0 &&
    c.x <= 1 &&
    (c.facing === 1 || c.facing === -1) &&
    typeof c.sleptMs === 'number' &&
    c.sleptMs >= 0 &&
    typeof c.at === 'number'
  );
}
