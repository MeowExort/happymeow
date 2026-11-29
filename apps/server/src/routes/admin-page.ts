/** Страница админки. Без сборки и библиотек: данные выводятся только через textContent. */
export const ADMIN_HTML = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Хэппи — админка</title>
<style>
  :root { --bg:#faf7f2; --card:#fff; --text:#2b2520; --muted:#7a7068; --line:#e8e1d8; --accent:#e07a3f; --ok:#2f8f5b; --bad:#c0392b; }
  @media (prefers-color-scheme: dark) { :root { --bg:#1d1a17; --card:#27231f; --text:#f1ebe4; --muted:#a39a90; --line:#3a342e; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--text); }
  main { max-width:960px; margin:0 auto; padding:24px 16px 64px; }
  h1 { font-size:22px; margin:0 0 16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px; margin-bottom:12px; }
  input { font:inherit; padding:8px 10px; border:1px solid var(--line); border-radius:8px; background:var(--bg); color:var(--text); width:100%; max-width:320px; }
  button { font:inherit; padding:7px 12px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button:disabled { opacity:.5; cursor:default; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .muted { color:var(--muted); font-size:13px; }
  .err { color:var(--bad); min-height:1.4em; }
  .badge { font-size:12px; padding:2px 8px; border-radius:99px; border:1px solid var(--line); }
  .approved { color:var(--ok); border-color:var(--ok); }
  .blocked { color:var(--bad); border-color:var(--bad); }
  .pending { color:var(--accent); border-color:var(--accent); }
  .user { display:grid; grid-template-columns: 1fr auto; gap:8px; }
  .email { font-weight:600; word-break:break-all; }
  .devices { margin:6px 0 0; padding-left:18px; }
  .tabs button.on { background:var(--text); color:var(--bg); }
  [hidden] { display:none !important; }
</style>
</head>
<body>
<main>
  <h1>🐾 Хэппи — админка</h1>

  <section id="login" class="card" hidden>
    <p>Вход по коду на почту администратора.</p>
    <div class="row" id="step-email">
      <input id="email" type="email" placeholder="почта" autocomplete="email">
      <button class="primary" id="send">Прислать код</button>
    </div>
    <div class="row" id="step-code" hidden>
      <input id="code" inputmode="numeric" maxlength="6" placeholder="код из письма">
      <button class="primary" id="verify">Войти</button>
      <button id="back">Другая почта</button>
    </div>
    <p class="err" id="login-err"></p>
  </section>

  <section id="panel" hidden>
    <div class="row" style="justify-content:space-between;margin-bottom:12px">
      <div class="row tabs" id="tabs">
        <button data-f="pending" class="on">Ждут доступа</button>
        <button data-f="approved">С доступом</button>
        <button data-f="blocked">Заблокированы</button>
        <button data-f="all">Все</button>
      </div>
      <div class="row"><span class="muted" id="me"></span><button id="logout">Выйти</button></div>
    </div>
    <p class="err" id="panel-err"></p>
    <div id="users"></div>
    <p class="muted" id="empty" hidden>Здесь пока никого нет.</p>
  </section>
</main>
<script>
const $ = (id) => document.getElementById(id);
let filter = 'pending';
let users = [];

async function api(path, body) {
  const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch('/admin/api/' + path, { credentials: 'same-origin', ...init });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.message || ('Ошибка ' + res.status)); e.status = res.status; throw e; }
  return data;
}

function show(loggedIn) { $('login').hidden = loggedIn; $('panel').hidden = !loggedIn; }

async function start() {
  try { const { user } = await api('me'); $('me').textContent = user.email; show(true); await load(); }
  catch { show(false); }
}

$('send').onclick = async () => {
  $('login-err').textContent = '';
  try { await api('request-code', { email: $('email').value }); $('step-email').hidden = true; $('step-code').hidden = false; $('code').focus(); }
  catch (e) { $('login-err').textContent = e.message; }
};
$('verify').onclick = async () => {
  $('login-err').textContent = '';
  try { await api('verify', { email: $('email').value, code: $('code').value }); $('code').value = ''; await start(); }
  catch (e) { $('login-err').textContent = e.message; }
};
$('back').onclick = () => { $('step-email').hidden = false; $('step-code').hidden = true; };
$('logout').onclick = async () => { await api('logout', {}).catch(() => {}); show(false); };

$('tabs').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  filter = b.dataset.f;
  for (const x of $('tabs').children) x.classList.toggle('on', x === b);
  render();
};

async function load() {
  $('panel-err').textContent = '';
  try { users = (await api('users')).users; render(); }
  catch (e) { if (e.status === 401) show(false); else $('panel-err').textContent = e.message; }
}

const STATUS = { pending: 'ждёт', approved: 'есть доступ', blocked: 'заблокирован' };
const fmt = (d) => d ? new Date(d).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '';

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }

function render() {
  const list = $('users'); list.replaceChildren();
  const shown = users.filter((u) => filter === 'all' || u.status === filter);
  $('empty').hidden = shown.length > 0;
  for (const u of shown) {
    const card = el('div', 'card user');
    const info = el('div');
    const head = el('div', 'row');
    head.append(el('span', 'email', u.email), el('span', 'badge ' + u.status, STATUS[u.status]));
    if (u.isAdmin) head.append(el('span', 'badge', 'админ'));
    info.append(head, el('div', 'muted', 'заявка ' + fmt(u.createdAt) + (u.approvedAt ? ' · доступ с ' + fmt(u.approvedAt) : '')));
    if (u.devices.length) {
      const ul = el('ul', 'devices muted');
      for (const d of u.devices) ul.append(el('li', '', (d.online ? '🟢 ' : '') + d.name + ' · был ' + fmt(d.last_seen)));
      info.append(ul);
    }
    const actions = el('div', 'row');
    const act = (label, status, primary) => {
      const b = el('button', primary ? 'primary' : '', label);
      b.onclick = async () => { b.disabled = true; try { await api('users/' + u.id + '/status', { status }); await load(); } catch (e) { $('panel-err').textContent = e.message; b.disabled = false; } };
      actions.append(b);
    };
    if (u.status !== 'approved') act('Дать доступ', 'approved', true);
    if (u.status !== 'blocked' && !u.isAdmin) act('Заблокировать', 'blocked');
    if (u.status === 'blocked') act('Вернуть в ожидание', 'pending');
    card.append(info, actions);
    list.append(card);
  }
}

start();
</script>
</body>
</html>
`;
