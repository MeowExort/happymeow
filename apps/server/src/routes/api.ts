/** API приложения: вход по коду, профиль, заявка на доступ с сайта и синхронизация. */
import type { DeviceInfo, MeResponse, VerifyCodeResponse } from '@happymeow/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AuthError, type Auth } from '../auth';
import type { SyncHub } from '../sync';

/** Не больше 10 запросов в минуту с одного адреса на входе и заявках. */
const STRICT_LIMIT = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

export function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
}

function parseDevice(raw: unknown): DeviceInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.id !== 'string' || !/^[\w-]{1,64}$/.test(d.id)) return null;
  const name = typeof d.name === 'string' ? d.name.slice(0, 100) : 'Компьютер';
  const platform = typeof d.platform === 'string' ? d.platform.slice(0, 32) : 'unknown';
  return { id: d.id, name, platform };
}

function field(body: unknown, key: string): unknown {
  return body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;
}

export async function apiRoutes(app: FastifyInstance, opts: { auth: Auth; hub: SyncHub }) {
  const { auth, hub } = opts;

  app.get('/api/health', async () => ({ ok: true }));

  app.post('/api/auth/request-code', STRICT_LIMIT, async (req, reply) => {
    await auth.requestCode(field(req.body, 'email'));
    return reply.code(204).send();
  });

  app.post('/api/auth/verify', STRICT_LIMIT, async (req): Promise<VerifyCodeResponse> => {
    return auth.verifyCode(
      field(req.body, 'email'),
      field(req.body, 'code'),
      parseDevice(field(req.body, 'device')),
      'app',
    );
  });

  app.get('/api/me', async (req): Promise<MeResponse> => {
    const user = await auth.userByToken(bearer(req));
    if (!user) throw new AuthError(401, 'unauthorized', 'Войдите снова');
    return { user: { id: user.id, email: user.email, status: user.status, isAdmin: user.isAdmin } };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await auth.logout(bearer(req));
    return reply.code(204).send();
  });

  app.post('/api/access-request', STRICT_LIMIT, async (req, reply) => {
    await auth.requestAccess(field(req.body, 'email'));
    return reply.code(204).send();
  });

  app.get<{ Querystring: { token?: string } }>(
    '/api/sync',
    { websocket: true },
    async (socket, req) => {
      // Пока проверяем токен, сообщения складываем, чтобы не потерять hello.
      const early: string[] = [];
      let handler: ((raw: string) => Promise<void>) | null = null;
      socket.on('message', (data) => {
        const raw = String(data);
        if (raw.length > 8192) return;
        if (handler) void handler(raw);
        else early.push(raw);
      });
      let onClose: (() => void) | null = null;
      let closed = false;
      socket.on('close', () => {
        closed = true;
        onClose?.();
      });

      const user = await auth.userByToken(req.query.token);
      const deny = (reason: 'unauthorized' | 'pending' | 'blocked') => {
        socket.send(JSON.stringify({ type: 'denied', reason }));
        socket.close(4003, reason);
      };
      if (!user) return deny('unauthorized');
      if (user.status !== 'approved') return deny(user.status);
      if (closed) return;

      const session = await hub.connect(user.id, socket);
      onClose = session.close;
      if (closed) return session.close();
      handler = session.message;
      for (const raw of early.splice(0)) await handler(raw);
    },
  );
}
