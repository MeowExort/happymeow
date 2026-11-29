import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { Auth, AuthError } from './auth';
import type { Config } from './config';
import type { Db } from './db';
import type { Mailer } from './mail';
import { adminRoutes } from './routes/admin';
import { apiRoutes } from './routes/api';
import { SyncHub } from './sync';

/** Откуда приложение Хэппи обращается к API (Tauri на разных системах). */
const APP_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost'];

export interface AppDeps {
  config: Config;
  db: Db;
  mailer: Mailer;
  now?: () => number;
  logger?: boolean;
}

export async function buildApp(deps: AppDeps): Promise<{ app: FastifyInstance; hub: SyncHub }> {
  const { config, db, mailer } = deps;
  const app = Fastify({
    trustProxy: true,
    bodyLimit: 16 * 1024,
    logger: deps.logger
      ? {
          // Токен синхронизации приходит в адресе: в лог адрес пишем без параметров.
          serializers: { req: (req) => ({ method: req.method, url: req.url.split('?')[0] }) },
        }
      : false,
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  // API работает по токену в заголовке, без cookie, поэтому CORS для него безопасен.
  await app.register(cors, {
    origin: [...APP_ORIGINS, ...config.corsOrigins],
    methods: ['GET', 'POST'],
  });
  await app.register(websocket, { options: { maxPayload: 8192 } });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AuthError) {
      return reply.code(err.status).send({ error: err.code, message: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status === 429) {
      return reply
        .code(429)
        .send({ error: 'rate_limited', message: 'Слишком часто. Подождите минуту.' });
    }
    if (status < 500) {
      return reply.code(status).send({ error: 'bad_request', message: 'Неверный запрос' });
    }
    app.log.error(err);
    return reply.code(500).send({ error: 'server', message: 'Ошибка сервера' });
  });

  const auth = new Auth(db, mailer, config.adminEmails, deps.now);
  const hub = new SyncHub(db, deps.now);
  await app.register(apiRoutes, { auth, hub });
  await app.register(adminRoutes, { auth, db, hub, secureCookies: config.secureCookies });
  return { app, hub };
}
