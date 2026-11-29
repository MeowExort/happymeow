/**
 * Синхронизация кота между компьютерами одного аккаунта.
 *
 * Кот живёт на одном устройстве. Когда пользователь начинает работать на другом
 * (и на текущем давно ничего не делал или оно отключилось), кот переходит туда:
 * всем устройствам аккаунта уходит сообщение «moved».
 */
import {
  isClientMessage,
  shouldHandOver,
  type CatSnapshot,
  type ClientMessage,
  type DeviceInfo,
  type ServerMessage,
  type SyncedSettings,
} from '@happymeow/shared';
import type { Db } from './db';

/** То, что нужно хабу от сокета: так его легко подменить в тестах. */
export interface SyncSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface Conn {
  socket: SyncSocket;
  device: DeviceInfo | null;
}

interface UserState {
  activeDeviceId: string | null;
  lastActiveAt: number;
  cat: CatSnapshot | null;
  settings: Partial<SyncedSettings>;
  conns: Set<Conn>;
}

const STYLES = new Set(['cartoon', 'chibi']);

/** Оставляет из присланных настроек только известные поля правильного типа. */
export function cleanSettings(raw: unknown): Partial<SyncedSettings> {
  const out: Partial<SyncedSettings> = {};
  if (!raw || typeof raw !== 'object') return out;
  const s = raw as Record<string, unknown>;
  if (typeof s.style === 'string' && STYLES.has(s.style))
    out.style = s.style as SyncedSettings['style'];
  if (typeof s.sound === 'boolean') out.sound = s.sound;
  if (typeof s.quiet === 'boolean') out.quiet = s.quiet;
  return out;
}

export class SyncHub {
  private users = new Map<string, UserState>();
  /** Пока состояние грузится из базы, остальные подключения ждут того же обещания. */
  private loading = new Map<string, Promise<UserState>>();

  constructor(
    private db: Db,
    private now: () => number = Date.now,
  ) {}

  private async state(userId: string): Promise<UserState> {
    const cached = this.users.get(userId);
    if (cached) return cached;
    let pending = this.loading.get(userId);
    if (!pending) {
      pending = (async () => {
        const row = (
          await this.db.query<{
            active_device_id: string | null;
            cat: CatSnapshot | null;
            settings: Partial<SyncedSettings>;
          }>('SELECT active_device_id, cat, settings FROM cat_state WHERE user_id = $1', [userId])
        ).rows[0];
        const st: UserState = {
          activeDeviceId: row?.active_device_id ?? null,
          lastActiveAt: 0,
          cat: row?.cat ?? null,
          settings: cleanSettings(row?.settings),
          conns: new Set(),
        };
        this.users.set(userId, st);
        this.loading.delete(userId);
        return st;
      })();
      this.loading.set(userId, pending);
    }
    return pending;
  }

  private async persist(userId: string, st: UserState): Promise<void> {
    await this.db.query(
      `INSERT INTO cat_state (user_id, active_device_id, cat, settings, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (user_id) DO UPDATE
         SET active_device_id = EXCLUDED.active_device_id, cat = EXCLUDED.cat,
             settings = EXCLUDED.settings, updated_at = now()`,
      [
        userId,
        st.activeDeviceId,
        st.cat ? JSON.stringify(st.cat) : null,
        JSON.stringify(st.settings),
      ],
    );
  }

  private isOnline(st: UserState, deviceId: string | null): boolean {
    if (!deviceId) return false;
    for (const c of st.conns) if (c.device?.id === deviceId) return true;
    return false;
  }

  private broadcast(st: UserState, msg: ServerMessage, except?: Conn): void {
    const data = JSON.stringify(msg);
    for (const c of st.conns) {
      if (c !== except && c.device) safeSend(c.socket, data);
    }
  }

  /** Новое подключение уже проверенного и одобренного пользователя. */
  async connect(
    userId: string,
    socket: SyncSocket,
  ): Promise<{
    message(raw: string): Promise<void>;
    close(): void;
  }> {
    const st = await this.state(userId);
    const conn: Conn = { socket, device: null };
    st.conns.add(conn);
    // Сообщения одного подключения обрабатываем строго по очереди.
    let queue = Promise.resolve();
    return {
      message: (raw) => {
        queue = queue.then(() => this.onMessage(userId, st, conn, raw)).catch(() => undefined);
        return queue;
      },
      close: () => {
        st.conns.delete(conn);
        if (st.conns.size === 0 && !this.loading.has(userId)) this.users.delete(userId);
      },
    };
  }

  private async onMessage(userId: string, st: UserState, conn: Conn, raw: string): Promise<void> {
    let msg: ClientMessage;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isClientMessage(parsed)) return;
      msg = parsed;
    } catch {
      return;
    }
    if (msg.type === 'hello') {
      conn.device = msg.device;
      await this.db.query(
        `INSERT INTO devices (id, user_id, name, platform) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, id) DO UPDATE SET last_seen = now()`,
        [msg.device.id, userId, msg.device.name, msg.device.platform],
      );
      safeSend(
        conn.socket,
        JSON.stringify({
          type: 'welcome',
          activeDeviceId: st.activeDeviceId,
          cat: st.cat,
          settings: st.settings,
        } satisfies ServerMessage),
      );
      return;
    }
    const device = conn.device;
    if (!device) return; // до hello ничего не принимаем
    const now = this.now();

    switch (msg.type) {
      case 'active': {
        if (st.activeDeviceId === device.id) {
          st.lastActiveAt = now;
          return;
        }
        const current = {
          deviceId: st.activeDeviceId,
          lastActiveAt: st.lastActiveAt,
          online: this.isOnline(st, st.activeDeviceId),
        };
        if (msg.claim || shouldHandOver(current, device.id, now)) {
          st.activeDeviceId = device.id;
          st.lastActiveAt = now;
          await this.persist(userId, st);
          this.broadcast(st, {
            type: 'moved',
            deviceId: device.id,
            deviceName: device.name,
            cat: st.cat,
          });
        }
        return;
      }
      case 'cat': {
        if (st.activeDeviceId === null) st.activeDeviceId = device.id;
        if (st.activeDeviceId !== device.id) return;
        st.cat = msg.cat;
        await this.persist(userId, st);
        return;
      }
      case 'settings': {
        const patch = cleanSettings(msg.settings);
        if (!Object.keys(patch).length) return;
        st.settings = { ...st.settings, ...patch };
        await this.persist(userId, st);
        this.broadcast(st, { type: 'settings', settings: patch }, conn);
        return;
      }
    }
  }

  /** Администратор заблокировал пользователя: отключаем все его устройства. */
  kick(userId: string, reason: 'blocked' | 'pending' = 'blocked'): void {
    const st = this.users.get(userId);
    if (!st) return;
    const data = JSON.stringify({ type: 'denied', reason } satisfies ServerMessage);
    for (const c of st.conns) {
      safeSend(c.socket, data);
      c.socket.close(4003, reason);
    }
    st.conns.clear();
    this.users.delete(userId);
  }

  /** Сколько устройств подключено сейчас (для админки). */
  onlineDevices(userId: string): string[] {
    const st = this.users.get(userId);
    if (!st) return [];
    return [...st.conns].map((c) => c.device?.id).filter((id): id is string => !!id);
  }
}

function safeSend(socket: SyncSocket, data: string): void {
  try {
    socket.send(data);
  } catch {
    // сокет уже закрыт
  }
}
