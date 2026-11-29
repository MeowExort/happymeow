import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { login, setup, type TestCtx } from './helpers';

let ctx: TestCtx;
beforeEach(async () => {
  ctx = await setup();
});
afterEach(async () => {
  await ctx.close();
});

describe('вход по коду', () => {
  it('новый пользователь ждёт доступа, админ получает его сразу', async () => {
    const u = await login(ctx, 'Cat@Example.com ');
    expect(u.user.status).toBe('pending');
    const me = await ctx.app.inject({
      url: '/api/me',
      headers: { authorization: `Bearer ${u.token}` },
    });
    expect(me.json().user.email).toBe('cat@example.com');

    const boss = await login(ctx, 'boss@example.com');
    expect(boss.user.status).toBe('approved');
  });

  it('неверный код считается попыткой, после пяти код сгорает', async () => {
    const email = 'a@example.com';
    await ctx.app.inject({ method: 'POST', url: '/api/auth/request-code', payload: { email } });
    const code = ctx.mailer.codes.get(email)!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const r = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/verify',
        payload: { email, code: wrong },
      });
      expect(r.statusCode).toBe(400);
    }
    const r = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      payload: { email, code },
    });
    expect(r.statusCode).toBe(400);
  });

  it('код одноразовый и не чаще раза в минуту', async () => {
    const email = 'b@example.com';
    await ctx.app.inject({ method: 'POST', url: '/api/auth/request-code', payload: { email } });
    const again = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/request-code',
      payload: { email },
    });
    expect(again.statusCode).toBe(429);
    const code = ctx.mailer.codes.get(email)!;
    const ok = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      payload: { email, code },
    });
    expect(ok.statusCode).toBe(200);
    const reuse = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      payload: { email, code },
    });
    expect(reuse.statusCode).toBe(400);
  });

  it('просроченный код не подходит', async () => {
    const email = 'c@example.com';
    await ctx.app.inject({ method: 'POST', url: '/api/auth/request-code', payload: { email } });
    ctx.clock.t += 11 * 60_000;
    const code = ctx.mailer.codes.get(email)!;
    const r = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/verify',
      payload: { email, code },
    });
    expect(r.statusCode).toBe(400);
  });

  it('плохая почта и выход', async () => {
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/request-code',
      payload: { email: 'кот' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('bad_email');
    const u = await login(ctx, 'd@example.com');
    const auth = { authorization: `Bearer ${u.token}` };
    expect(
      (await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: auth })).statusCode,
    ).toBe(204);
    expect((await ctx.app.inject({ url: '/api/me', headers: auth })).statusCode).toBe(401);
  });

  it('заявка с сайта создаёт ожидающего пользователя, CORS только для своих', async () => {
    const r = await ctx.app.inject({
      method: 'POST',
      url: '/api/access-request',
      payload: { email: 'fan@example.com' },
      headers: { origin: 'https://happymeow.ru' },
    });
    expect(r.statusCode).toBe(204);
    expect(r.headers['access-control-allow-origin']).toBe('https://happymeow.ru');
    const evil = await ctx.app.inject({
      method: 'OPTIONS',
      url: '/api/access-request',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const row = await ctx.db.query('SELECT status FROM users WHERE email = $1', [
      'fan@example.com',
    ]);
    expect(row.rows[0].status).toBe('pending');
  });
});

describe('админка', () => {
  async function adminCookie(): Promise<string> {
    const email = 'boss@example.com';
    const h = { origin: 'http://localhost:3000', host: 'localhost:3000' };
    await ctx.app.inject({
      method: 'POST',
      url: '/admin/api/request-code',
      payload: { email },
      headers: h,
    });
    const r = await ctx.app.inject({
      method: 'POST',
      url: '/admin/api/verify',
      payload: { email, code: ctx.mailer.codes.get(email) },
      headers: h,
    });
    expect(r.statusCode).toBe(200);
    const c = r.cookies.find((x) => x.name === 'happymeow_admin')!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    return `happymeow_admin=${c.value}`;
  }

  it('страница открывается', async () => {
    const r = await ctx.app.inject({ url: '/admin' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.body).toContain('Хэппи');
  });

  it('не администратор не войдёт', async () => {
    const email = 'nope@example.com';
    const h = { origin: 'http://localhost:3000', host: 'localhost:3000' };
    await ctx.app.inject({
      method: 'POST',
      url: '/admin/api/request-code',
      payload: { email },
      headers: h,
    });
    const r = await ctx.app.inject({
      method: 'POST',
      url: '/admin/api/verify',
      payload: { email, code: ctx.mailer.codes.get(email) },
      headers: h,
    });
    expect(r.statusCode).toBe(403);
    expect((await ctx.app.inject({ url: '/admin/api/users' })).statusCode).toBe(401);
  });

  it('выдаёт и закрывает доступ, чужие сайты не пускает', async () => {
    const u = await login(ctx, 'user@example.com');
    const cookie = await adminCookie();
    const list = await ctx.app.inject({ url: '/admin/api/users', headers: { cookie } });
    const users = list.json().users as { id: string; email: string; devices: unknown[] }[];
    const row = users.find((x) => x.email === 'user@example.com')!;
    expect(row.devices).toHaveLength(1);

    const url = `/admin/api/users/${u.user.id}/status`;
    const evil = await ctx.app.inject({
      method: 'POST',
      url,
      payload: { status: 'approved' },
      headers: { cookie, origin: 'https://evil.example', host: 'localhost:3000' },
    });
    expect(evil.statusCode).toBe(403);
    const noOrigin = await ctx.app.inject({
      method: 'POST',
      url,
      payload: { status: 'approved' },
      headers: { cookie },
    });
    expect(noOrigin.statusCode).toBe(403);

    const h = { cookie, origin: 'http://localhost:3000', host: 'localhost:3000' };
    const ok = await ctx.app.inject({
      method: 'POST',
      url,
      payload: { status: 'approved' },
      headers: h,
    });
    expect(ok.statusCode).toBe(200);
    const me = await ctx.app.inject({
      url: '/api/me',
      headers: { authorization: `Bearer ${u.token}` },
    });
    expect(me.json().user.status).toBe('approved');

    const bad = await ctx.app.inject({
      method: 'POST',
      url,
      payload: { status: 'king' },
      headers: h,
    });
    expect(bad.statusCode).toBe(400);
  });

  it('токен приложения не подходит для админки', async () => {
    const boss = await login(ctx, 'boss@example.com');
    const r = await ctx.app.inject({
      url: '/admin/api/users',
      headers: { cookie: `happymeow_admin=${boss.token}` },
    });
    expect(r.statusCode).toBe(401);
  });
});
