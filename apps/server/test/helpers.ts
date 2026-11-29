import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb, migrate, type Db } from '../src/db';
import { memoryMailer } from '../src/mail';
import type { SyncHub } from '../src/sync';

export const TEST_DB =
  process.env.TEST_DATABASE_URL ?? 'postgres://happy:happy@localhost:5432/happymeow_test';

export interface TestCtx {
  app: FastifyInstance;
  hub: SyncHub;
  db: Db;
  mailer: ReturnType<typeof memoryMailer>;
  clock: { t: number };
  close(): Promise<void>;
}

/** Чистая база и приложение с почтой в памяти и управляемыми часами. */
export async function setup(): Promise<TestCtx> {
  const db = createDb(TEST_DB);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const mailer = memoryMailer();
  const clock = { t: Date.now() };
  const config: Config = {
    port: 0,
    host: '127.0.0.1',
    databaseUrl: TEST_DB,
    adminEmails: ['boss@example.com'],
    smtpUrl: null,
    mailFrom: 'test',
    corsOrigins: ['https://happymeow.ru'],
    secureCookies: false,
  };
  const { app, hub } = await buildApp({ config, db, mailer, now: () => clock.t });
  return {
    app,
    hub,
    db,
    mailer,
    clock,
    async close() {
      await app.close();
      await db.end();
    },
  };
}

/** Вход в приложение: запросить код и подтвердить его. */
export async function login(ctx: TestCtx, email: string, deviceId = 'dev-1') {
  const r1 = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/request-code',
    payload: { email },
  });
  if (r1.statusCode !== 204) throw new Error(`request-code ${r1.statusCode} ${r1.body}`);
  ctx.clock.t += 61_000; // чтобы следующий код можно было запросить сразу
  const code = ctx.mailer.codes.get(email.trim().toLowerCase())!;
  const r2 = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/verify',
    payload: { email, code, device: { id: deviceId, name: `ПК ${deviceId}`, platform: 'linux' } },
  });
  if (r2.statusCode !== 200) throw new Error(`verify ${r2.statusCode} ${r2.body}`);
  return r2.json() as { token: string; user: { id: string; status: string } };
}
