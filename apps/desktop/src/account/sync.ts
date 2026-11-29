/**
 * Один Хэппи на всех компьютерах. Кот живёт там, где вы сейчас работаете: если вы
 * пересели за другой компьютер, здесь он уходит за край экрана, а там приходит.
 * Без сервера или без интернета кот просто живёт на этом компьютере.
 */
import type { ClientMessage, ServerMessage, SyncedSettings } from '@happymeow/shared';
import type { Cat } from '../cat/cat';
import { syncUrl, thisDevice } from './api';

export interface SyncOptions {
  cat: Cat;
  onSettings: (patch: Partial<SyncedSettings>) => void;
  /** Сервер отказал: аккаунт не одобрен или вход устарел. */
  onDenied?: (reason: string) => void;
}

export interface SyncHandle {
  userActive(): void;
  /** Забрать кота на этот компьютер прямо сейчас (кнопка «Позвать Хэппи»). */
  claim(): void;
  settingsChanged(patch: Partial<SyncedSettings & Record<string, unknown>>): void;
  reconnect(): void;
}

const ACTIVE_EVERY_MS = 5000;
const SNAPSHOT_EVERY_MS = 10_000;

export function startSync(opts: SyncOptions): SyncHandle {
  const { cat } = opts;
  const me = thisDevice();
  let ws: WebSocket | null = null;
  let retry = 1000;
  let lastActiveSent = 0;
  let catIsHere = true;
  let stopped = false;

  const send = (m: ClientMessage) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };

  function connect(): void {
    const url = syncUrl();
    if (!url || stopped) return;
    ws = new WebSocket(url);
    ws.onopen = () => {
      retry = 1000;
      send({ type: 'hello', device: me });
      send({ type: 'active' });
      lastActiveSent = Date.now();
    };
    ws.onmessage = (e) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      handle(msg);
    };
    ws.onclose = () => {
      ws = null;
      // Без связи кот остаётся с вами.
      if (!catIsHere) {
        catIsHere = true;
        cat.arrive(null);
      }
      if (!stopped) window.setTimeout(connect, retry);
      retry = Math.min(retry * 2, 60_000);
    };
  }

  function handle(msg: ServerMessage): void {
    switch (msg.type) {
      case 'welcome': {
        if (msg.settings) opts.onSettings(msg.settings);
        const here = msg.activeDeviceId === null || msg.activeDeviceId === me.id;
        if (!here && catIsHere) {
          catIsHere = false;
          cat.mode = 'away';
        }
        break;
      }
      case 'moved':
        if (msg.deviceId === me.id) {
          if (!catIsHere) {
            catIsHere = true;
            cat.arrive(msg.cat);
          }
        } else if (catIsHere) {
          catIsHere = false;
          cat.leave();
        }
        break;
      case 'settings':
        opts.onSettings(msg.settings);
        break;
      case 'denied':
        stopped = true;
        ws?.close();
        opts.onDenied?.(msg.reason);
        break;
    }
  }

  cat.onGone = () => {
    // Кот ушёл — ничего не делаем, он уже «на другом компьютере».
  };

  window.setInterval(() => {
    if (catIsHere && cat.mode === 'normal') {
      send({ type: 'cat', cat: cat.snapshot(performance.now()) });
    }
  }, SNAPSHOT_EVERY_MS);

  connect();

  return {
    userActive() {
      const now = Date.now();
      if (now - lastActiveSent < ACTIVE_EVERY_MS) return;
      lastActiveSent = now;
      send({ type: 'active' });
    },
    claim() {
      catIsHere = true;
      lastActiveSent = Date.now();
      send({ type: 'active', claim: true });
    },
    settingsChanged(patch) {
      const synced: Partial<SyncedSettings> = {};
      if (patch.style !== undefined) synced.style = patch.style;
      if (patch.sound !== undefined) synced.sound = patch.sound;
      if (patch.quiet !== undefined) synced.quiet = patch.quiet;
      if (Object.keys(synced).length) send({ type: 'settings', settings: synced });
    },
    reconnect() {
      stopped = false;
      ws?.close();
      if (!ws) connect();
    },
  };
}
