import type { CatStyle } from '@happymeow/shared';
import { Voice } from '../../desktop/src/sound/meow';
import cartoonPoster from './assets/happy-cartoon.webp';
import chibiPoster from './assets/happy-chibi.webp';
import { Stage } from './stage';

const API = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/+$/, '');
const DOWNLOAD =
  (import.meta.env.VITE_DOWNLOAD_URL as string | undefined) ??
  'https://github.com/MeowExort/happymeow/releases/latest';
const POSTERS: Record<CatStyle, string> = { cartoon: cartoonPoster, chibi: chibiPoster };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('cat');
const poster = $<HTMLImageElement>('poster');
const stageEl = $('stage');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const stage = new Stage(canvas, reduced);
let voice: Voice | null = null;

async function setStyle(style: CatStyle): Promise<void> {
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-style]')) {
    b.setAttribute('aria-pressed', String(b.dataset.style === style));
  }
  const live = await stage.setStyle(style);
  canvas.hidden = !live;
  poster.hidden = live;
  if (!live) poster.src = POSTERS[style];
}

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-style]')) {
  b.addEventListener('click', () => void setStyle(b.dataset.style as CatStyle));
}

// Погладить: мяукает (звук только после клика — так требуют браузеры) и подпрыгивает.
stageEl.addEventListener('click', (e) => {
  if (!canvas.hidden && !stage.hit(e.clientX, e.clientY)) return;
  const v = (voice ??= new Voice());
  void v.context.resume();
  // Первый раз ждём, пока загрузятся записи, дальше мяукает сразу.
  void v.load().then(() => v.meow());
  stage.poke();
  if (!poster.hidden) {
    poster.classList.remove('hop');
    void poster.offsetWidth;
    poster.classList.add('hop');
  }
  const note = document.createElement('span');
  note.textContent = Math.random() < 0.5 ? '♪' : '♫';
  note.style.left = `${e.clientX - stageEl.getBoundingClientRect().left}px`;
  $('notes').append(note);
  window.setTimeout(() => note.remove(), 1200);
});

for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-dl]')) a.href = DOWNLOAD;

const form = $<HTMLFormElement>('access-form');
const msg = $('access-msg');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = form.elements.namedItem('email') as HTMLInputElement;
  const email = input.value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    msg.textContent = 'Проверьте адрес почты.';
    msg.dataset.kind = 'error';
    return;
  }
  const button = form.querySelector('button')!;
  button.disabled = true;
  msg.textContent = '';
  try {
    const res = await fetch(`${API}/api/access-request`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message ?? 'Не получилось отправить заявку.');
    }
    msg.textContent = 'Заявка принята! Когда доступ откроют, войдите в приложении по этой почте.';
    msg.dataset.kind = 'ok';
    form.reset();
  } catch (err) {
    msg.textContent =
      err instanceof TypeError ? 'Нет связи с сервером. Попробуйте позже.' : (err as Error).message;
    msg.dataset.kind = 'error';
  } finally {
    button.disabled = false;
  }
});

void setStyle('cartoon');
