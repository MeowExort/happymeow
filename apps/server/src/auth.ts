/**
 * Вход по почте одноразовым кодом и сессии. Пароли не храним вообще,
 * коды и токены — только в виде хэшей.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { DeviceInfo, PublicUser, UserStatus } from '@happymeow/shared';
import type { Db } from './db';
import type { Mailer } from './mail';

export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
/** Не чаще одного кода в минуту и не больше пяти в час на одну почту. */
export const CODE_COOLDOWN_MS = 60_000;
export const CODE_MAX_PER_HOUR = 5;

export class AuthError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: unknown): string {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    throw new AuthError(400, 'bad_email', 'Проверьте адрес почты');
  }
  return email;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function codeHash(email: string, code: string): string {
  return sha256(`${email}:${code}`);
}

interface UserRow {
  id: string;
  email: string;
  status: UserStatus;
  is_admin: boolean;
}

export function toPublic(u: UserRow): PublicUser {
  return { id: u.id, email: u.email, status: u.status, isAdmin: u.is_admin };
}

export class Auth {
  constructor(
    private db: Db,
    private mailer: Mailer,
    private adminEmails: string[],
    private now: () => number = Date.now,
  ) {}

  private isAdminEmail(email: string): boolean {
    return this.adminEmails.includes(email);
  }

  /** Создаёт пользователя, если его нет. Администраторы сразу получают доступ. */
  async ensureUser(email: string): Promise<UserRow> {
    const admin = this.isAdminEmail(email);
    const res = await this.db.query<UserRow>(
      `INSERT INTO users (email, status, is_admin, approved_at)
       VALUES ($1, $2, $3, CASE WHEN $3 THEN now() END)
       ON CONFLICT (email) DO UPDATE
         SET is_admin = users.is_admin OR EXCLUDED.is_admin,
             status = CASE WHEN EXCLUDED.is_admin AND users.status = 'pending' THEN 'approved' ELSE users.status END
       RETURNING id, email, status, is_admin`,
      [email, admin ? 'approved' : 'pending', admin],
    );
    return res.rows[0]!;
  }

  async requestCode(rawEmail: unknown): Promise<void> {
    const email = normalizeEmail(rawEmail);
    const since = new Date(this.now() - 3_600_000);
    const recent = await this.db.query<{ created_at: Date }>(
      'SELECT created_at FROM login_codes WHERE email = $1 AND created_at > $2 ORDER BY created_at DESC',
      [email, since],
    );
    const last = recent.rows[0]?.created_at.getTime();
    if (last !== undefined && this.now() - last < CODE_COOLDOWN_MS) {
      throw new AuthError(
        429,
        'too_soon',
        'Код уже отправлен. Новый можно запросить через минуту.',
      );
    }
    if (recent.rows.length >= CODE_MAX_PER_HOUR) {
      throw new AuthError(429, 'too_many', 'Слишком много попыток. Попробуйте через час.');
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.query(
      'INSERT INTO login_codes (email, code_hash, expires_at, created_at) VALUES ($1, $2, $3, $4)',
      [email, codeHash(email, code), new Date(this.now() + CODE_TTL_MS), new Date(this.now())],
    );
    await this.mailer.sendCode(email, code);
  }

  /** Проверяет код и выдаёт токен сессии. */
  async verifyCode(
    rawEmail: unknown,
    rawCode: unknown,
    device: DeviceInfo | null,
    kind: 'app' | 'admin' = 'app',
  ): Promise<{ token: string; user: PublicUser }> {
    const email = normalizeEmail(rawEmail);
    const code = typeof rawCode === 'string' ? rawCode.trim() : '';
    const bad = new AuthError(400, 'bad_code', 'Неверный или устаревший код');
    if (!/^\d{6}$/.test(code)) throw bad;

    const row = (
      await this.db.query<{ id: string; code_hash: string; attempts: number }>(
        `SELECT id, code_hash, attempts FROM login_codes
         WHERE email = $1 AND used_at IS NULL AND expires_at > $2
         ORDER BY created_at DESC LIMIT 1`,
        [email, new Date(this.now())],
      )
    ).rows[0];
    if (!row || row.attempts >= CODE_MAX_ATTEMPTS) throw bad;

    const expected = Buffer.from(row.code_hash, 'hex');
    const actual = Buffer.from(codeHash(email, code), 'hex');
    if (!timingSafeEqual(expected, actual)) {
      await this.db.query('UPDATE login_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
      throw bad;
    }
    await this.db.query('UPDATE login_codes SET used_at = now() WHERE id = $1', [row.id]);

    const user = await this.ensureUser(email);
    if (kind === 'admin' && !user.is_admin) {
      throw new AuthError(403, 'not_admin', 'Эта почта не администратор');
    }
    if (device) {
      await this.db.query(
        `INSERT INTO devices (id, user_id, name, platform) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, id) DO UPDATE SET name = EXCLUDED.name, platform = EXCLUDED.platform, last_seen = now()`,
        [device.id, user.id, device.name, device.platform],
      );
    }
    const token = randomBytes(32).toString('base64url');
    await this.db.query(
      'INSERT INTO sessions (token_hash, user_id, device_id, kind) VALUES ($1, $2, $3, $4)',
      [sha256(token), user.id, device?.id ?? null, kind],
    );
    return { token, user: toPublic(user) };
  }

  /** Пользователь по токену или null. */
  async userByToken(
    token: string | undefined,
    kind: 'app' | 'admin' = 'app',
  ): Promise<(PublicUser & { deviceId: string | null }) | null> {
    if (!token || token.length > 200) return null;
    const res = await this.db.query<UserRow & { device_id: string | null }>(
      `UPDATE sessions s SET last_seen = now()
       FROM users u
       WHERE s.token_hash = $1 AND s.kind = $2 AND u.id = s.user_id
       RETURNING u.id, u.email, u.status, u.is_admin, s.device_id`,
      [sha256(token), kind],
    );
    const row = res.rows[0];
    return row ? { ...toPublic(row), deviceId: row.device_id } : null;
  }

  async logout(token: string | undefined): Promise<void> {
    if (token) await this.db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  }

  /** Заявка на доступ с сайта: просто создаём пользователя со статусом «ждёт». */
  async requestAccess(rawEmail: unknown): Promise<void> {
    await this.ensureUser(normalizeEmail(rawEmail));
  }
}
