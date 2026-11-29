/**
 * Админка: вход по коду на почту администратора, список пользователей, выдача и
 * отзыв доступа. Сессия в cookie (HttpOnly, SameSite=Strict). Все изменения —
 * только JSON-запросами с того же адреса (проверяем Origin), так что чужой сайт
 * ничего не сможет сделать от имени администратора.
 */
import type { UserStatus } from '@happymeow/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AuthError, type Auth } from '../auth';
import type { Db } from '../db';
import type { SyncHub } from '../sync';
import { ADMIN_HTML } from './admin-page';

export const ADMIN_COOKIE = 'happymeow_admin';
const LIMIT = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

interface AdminOpts {
  auth: Auth;
  db: Db;
  hub: SyncHub;
  secureCookies: boolean;
}

function field(body: unknown, key: string): unknown {
  return body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;
}

/** Запрос пришёл со страницы самой админки, а не с чужого сайта. */
export function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export async function adminRoutes(app: FastifyInstance, opts: AdminOpts) {
  const { auth, db, hub } = opts;

  const cookieOpts = {
    path: '/admin',
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: opts.secureCookies,
    maxAge: 30 * 24 * 3600,
  };

  async function admin(req: FastifyRequest) {
    const user = await auth.userByToken(req.cookies[ADMIN_COOKIE], 'admin');
    if (!user?.isAdmin) throw new AuthError(401, 'unauthorized', 'Войдите в админку');
    return user;
  }

  // Все изменяющие запросы админки: только JSON и только со своей страницы.
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/admin/api/') || req.method === 'GET') return;
    if (!sameOrigin(req) || !req.headers['content-type']?.startsWith('application/json')) {
      return reply.code(403).send({ error: 'forbidden', message: 'Запрос не со страницы админки' });
    }
  });

  app.get('/admin', async (_req, reply) => {
    return reply
      .header(
        'content-security-policy',
        "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
      )
      .header('x-frame-options', 'DENY')
      .type('text/html; charset=utf-8')
      .send(ADMIN_HTML);
  });

  app.post('/admin/api/request-code', LIMIT, async (req, reply) => {
    await auth.requestCode(field(req.body, 'email'));
    return reply.code(204).send();
  });

  app.post('/admin/api/verify', LIMIT, async (req, reply) => {
    const { token, user } = await auth.verifyCode(
      field(req.body, 'email'),
      field(req.body, 'code'),
      null,
      'admin',
    );
    reply.setCookie(ADMIN_COOKIE, token, cookieOpts);
    return { user };
  });

  app.post('/admin/api/logout', async (req, reply) => {
    await auth.logout(req.cookies[ADMIN_COOKIE]);
    reply.clearCookie(ADMIN_COOKIE, { path: '/admin' });
    return reply.code(204).send();
  });

  app.get('/admin/api/me', async (req) => ({ user: await admin(req) }));

  app.get('/admin/api/users', async (req) => {
    await admin(req);
    const rows = (
      await db.query<{
        id: string;
        email: string;
        status: UserStatus;
        is_admin: boolean;
        created_at: Date;
        approved_at: Date | null;
        devices: { id: string; name: string; platform: string; last_seen: string }[];
      }>(
        `SELECT u.id, u.email, u.status, u.is_admin, u.created_at, u.approved_at,
                COALESCE(json_agg(json_build_object('id', d.id, 'name', d.name,
                  'platform', d.platform, 'last_seen', d.last_seen) ORDER BY d.last_seen DESC)
                  FILTER (WHERE d.id IS NOT NULL), '[]') AS devices
         FROM users u LEFT JOIN devices d ON d.user_id = u.id
         GROUP BY u.id
         ORDER BY (u.status = 'pending') DESC, u.created_at DESC`,
      )
    ).rows;
    return {
      users: rows.map((r) => {
        const online = new Set(hub.onlineDevices(r.id));
        return {
          id: r.id,
          email: r.email,
          status: r.status,
          isAdmin: r.is_admin,
          createdAt: r.created_at,
          approvedAt: r.approved_at,
          devices: r.devices.map((d) => ({ ...d, online: online.has(d.id) })),
        };
      }),
    };
  });

  app.post<{ Params: { id: string } }>('/admin/api/users/:id/status', async (req) => {
    const me = await admin(req);
    const status = field(req.body, 'status');
    if (status !== 'approved' && status !== 'blocked' && status !== 'pending') {
      throw new AuthError(400, 'bad_status', 'Неизвестный статус');
    }
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id))
      throw new AuthError(404, 'not_found', 'Нет такого пользователя');
    if (req.params.id === me.id && status !== 'approved') {
      throw new AuthError(400, 'self', 'Нельзя закрыть доступ самому себе');
    }
    const res = await db.query(
      `UPDATE users SET status = $2,
         approved_at = CASE WHEN $2 = 'approved' THEN COALESCE(approved_at, now()) ELSE approved_at END
       WHERE id = $1`,
      [req.params.id, status],
    );
    if (!res.rowCount) throw new AuthError(404, 'not_found', 'Нет такого пользователя');
    if (status !== 'approved') hub.kick(req.params.id, status);
    return { ok: true };
  });
}
