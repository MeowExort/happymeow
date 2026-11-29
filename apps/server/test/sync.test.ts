import type { ServerMessage } from '@happymeow/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { login, setup, type TestCtx } from './helpers';

let ctx: TestCtx;
let base: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  ctx = await setup();
  await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = ctx.app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('нет адреса');
  base = `ws://127.0.0.1:${addr.port}`;
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await ctx.close();
});

/** Клиент, который складывает пришедшие сообщения и умеет ждать нужное. */
function client(token: string) {
  const ws = new WebSocket(`${base}/api/sync?token=${encodeURIComponent(token)}`);
  sockets.push(ws);
  const inbox: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.on('message', (d) => {
    inbox.push(JSON.parse(String(d)) as ServerMessage);
    waiters.splice(0).forEach((w) => w());
  });
  // До открытия сообщения ждут в очереди, как в приложении после переподключения.
  let opened = false;
  const queue: string[] = [];
  ws.on('open', () => {
    opened = true;
    queue.splice(0).forEach((m) => ws.send(m));
  });
  return {
    ws,
    inbox,
    send: (m: unknown) => (opened ? ws.send(JSON.stringify(m)) : queue.push(JSON.stringify(m))),
    async next<T extends ServerMessage['type']>(
      type: T,
    ): Promise<Extract<ServerMessage, { type: T }>> {
      const deadline = Date.now() + 2000;
      for (;;) {
        const i = inbox.findIndex((m) => m.type === type);
        if (i >= 0) return inbox.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
        if (Date.now() > deadline) throw new Error(`не дождались ${type}`);
        await new Promise<void>((res) => {
          waiters.push(res);
          setTimeout(res, 50);
        });
      }
    },
  };
}

const device = (id: string) => ({ id, name: `ПК ${id}`, platform: 'linux' });
const cat = { pose: 'sleep', x: 0.4, facing: -1, sleptMs: 5000, at: 1 } as const;
const settle = () => new Promise((r) => setTimeout(r, 80));

async function approved(email: string, deviceId: string) {
  const u = await login(ctx, email, deviceId);
  await ctx.db.query("UPDATE users SET status = 'approved' WHERE id = $1", [u.user.id]);
  return u;
}

describe('синхронизация', () => {
  it('не пускает без входа и без одобрения', async () => {
    const anon = client('garbage');
    expect((await anon.next('denied')).reason).toBe('unauthorized');
    const u = await login(ctx, 'wait@example.com');
    const pending = client(u.token);
    expect((await pending.next('denied')).reason).toBe('pending');
  });

  it('кот переходит туда, где работают, но не мечется', async () => {
    const a = await approved('me@example.com', 'A');
    const b = await login(ctx, 'me@example.com', 'B');

    const ca = client(a.token);
    ca.send({ type: 'hello', device: device('A') });
    expect((await ca.next('welcome')).activeDeviceId).toBeNull();
    ca.send({ type: 'active' });
    const m1 = await ca.next('moved');
    expect(m1.deviceId).toBe('A');
    ca.send({ type: 'cat', cat });
    await settle();

    const cb = client(b.token);
    cb.send({ type: 'hello', device: device('B') });
    const w = await cb.next('welcome');
    expect(w.activeDeviceId).toBe('A');
    expect(w.cat).toEqual(cat);

    // На A только что работали: кот остаётся там.
    cb.send({ type: 'active' });
    await settle();
    expect(ca.inbox.filter((m) => m.type === 'moved')).toHaveLength(0);

    // A простаивает 20 секунд: кот уходит на B.
    ctx.clock.t += 21_000;
    cb.send({ type: 'active' });
    const toB = await ca.next('moved');
    expect(toB).toMatchObject({ deviceId: 'B', deviceName: 'ПК B', cat });
    expect((await cb.next('moved')).deviceId).toBe('B');

    // Снимки от A больше не принимаются.
    ca.send({ type: 'cat', cat: { ...cat, x: 0.9 } });
    await settle();
    const row = await ctx.db.query('SELECT active_device_id, cat FROM cat_state');
    expect(row.rows[0]).toMatchObject({ active_device_id: 'B', cat: { x: 0.4 } });

    // Кнопка «Позвать Хэппи» на A забирает кота сразу.
    ca.send({ type: 'active', claim: true });
    expect((await cb.next('moved')).deviceId).toBe('A');
  });

  it('если компьютер с котом отключился, кот переходит сразу', async () => {
    const a = await approved('me2@example.com', 'A');
    const b = await login(ctx, 'me2@example.com', 'B');
    const ca = client(a.token);
    ca.send({ type: 'hello', device: device('A') });
    ca.send({ type: 'active' });
    await ca.next('moved');
    ca.ws.close();
    await settle();

    const cb = client(b.token);
    cb.send({ type: 'hello', device: device('B') });
    expect((await cb.next('welcome')).activeDeviceId).toBe('A');
    cb.send({ type: 'active' });
    expect((await cb.next('moved')).deviceId).toBe('B');
  });

  it('общие настройки приходят на другие устройства', async () => {
    const a = await approved('me3@example.com', 'A');
    const b = await login(ctx, 'me3@example.com', 'B');
    const ca = client(a.token);
    const cb = client(b.token);
    ca.send({ type: 'hello', device: device('A') });
    cb.send({ type: 'hello', device: device('B') });
    await ca.next('welcome');
    await cb.next('welcome');
    ca.send({ type: 'settings', settings: { style: 'chibi', quiet: true, volume: 99, evil: 1 } });
    const s = await cb.next('settings');
    expect(s.settings).toEqual({ style: 'chibi', quiet: true });
    await settle();
    expect(ca.inbox.some((m) => m.type === 'settings')).toBe(false);

    const cc = client(a.token);
    cc.send({ type: 'hello', device: device('A') });
    expect((await cc.next('welcome')).settings).toEqual({ style: 'chibi', quiet: true });
  });

  it('блокировка в админке отключает устройства', async () => {
    const a = await approved('bad@example.com', 'A');
    const ca = client(a.token);
    ca.send({ type: 'hello', device: device('A') });
    await ca.next('welcome');
    expect(ctx.hub.onlineDevices(a.user.id)).toEqual(['A']);
    ctx.hub.kick(a.user.id);
    expect((await ca.next('denied')).reason).toBe('blocked');
  });
});
