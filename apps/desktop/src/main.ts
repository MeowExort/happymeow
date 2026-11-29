/**
 * Окно с котом: прозрачное, на весь экран, клики проходят насквозь везде, кроме кота.
 * Здесь всё соединяется: спрайты, поведение, мышь, меню в трее, звук, пение и синхронизация.
 *
 * Работает и в обычном браузере (pnpm dev и открыть http://localhost:1420): тогда вместо
 * Tauri берутся размеры окна и события мыши страницы. Так удобно отлаживать.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AppSettings } from '@happymeow/shared';
import { Cat, type Bounds } from './cat/cat';
import { createEffects, drawCat, type DrawResult } from './cat/renderer';
import { loadSprites, pickSize } from './cat/sprites';
import { Voice } from './sound/meow';
import { loadSettings, onSettingsChange, updateSettings } from './settings/store';
import { Singer } from './sing/singer';
import { startSync, type SyncHandle } from './account/sync';
import { me, serverUrl } from './account/api';

const inTauri = '__TAURI_INTERNALS__' in window;

interface OverlayInfo {
  width: number;
  height: number;
  floorY: number;
  minX: number;
  maxX: number;
}

const canvas = document.querySelector<HTMLCanvasElement>('#cat')!;
const g = canvas.getContext('2d')!;

async function overlayInfo(): Promise<OverlayInfo> {
  if (inTauri) {
    try {
      return await invoke<OverlayInfo>('overlay_info');
    } catch {
      // Ниже запасной вариант.
    }
  }
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    floorY: window.innerHeight - 8,
    minX: 0,
    maxX: window.innerWidth,
  };
}

function boundsFrom(info: OverlayInfo): Bounds {
  return { floorY: info.floorY, minX: info.minX, maxX: info.maxX };
}

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}

let settings: AppSettings = loadSettings();
let sync: SyncHandle | null = null;
const voice = new Voice();
const fx = createEffects();
const cat = new Cat(boundsFrom(await overlayInfo()));

function applySettings(next: AppSettings, previous?: AppSettings): void {
  settings = next;
  cat.quiet = next.quiet;
  cat.hidden = next.hidden;
  cat.height = next.catHeight;
  voice.enabled = next.sound && !next.quiet;
  voice.volume = next.volume;
  if (!previous || previous.style !== next.style || previous.catHeight !== next.catHeight) {
    void reloadSprites();
  }
  singer.setEnabled(next.sing);
  if (inTauri) {
    void invoke('set_tray_state', {
      state: {
        style: next.style,
        sound: next.sound,
        quiet: next.quiet,
        sing: next.sing,
        hidden: next.hidden,
      },
    });
  }
}

async function reloadSprites(): Promise<void> {
  const size = pickSize(window.devicePixelRatio || 1, settings.catHeight);
  cat.sprites = await loadSprites(settings.style, size);
}

function change(patch: Partial<AppSettings>): void {
  const prev = settings;
  applySettings(updateSettings(patch), prev);
  sync?.settingsChanged(patch);
}

// ---- Пение ----
const singer = new Singer(voice, {
  onNote: (strength) => {
    fx.bounce = Math.min(1, 0.6 + strength * 0.4);
    if (cat.pose === 'sleep' || cat.pose === 'loaf') cat.wake();
    const rect = lastDraw?.rect;
    if (rect) {
      fx.notes.push({
        x: rect.x + rect.width * (0.5 + 0.3 * cat.facing),
        y: rect.y + rect.height * 0.15,
        age: 0,
        glyph: Math.random() < 0.5 ? '♪' : '♫',
      });
    }
  },
});

// ---- Мышь ----
let lastDraw: DrawResult | null = null;
let lastRectSent = '';
let pointer = { x: -1, y: -1, overCat: false, since: performance.now() };
let drag: { startX: number; startY: number; dx: number; dy: number; moved: boolean } | null = null;
let hoverPurred = false;

function sendCatRect(): void {
  if (!inTauri) return;
  const r = drag
    ? { x: pointer.x - 150, y: pointer.y - 150, width: 300, height: 300 }
    : lastDraw?.rect;
  const rect = r ?? { x: 0, y: 0, width: 0, height: 0 };
  const key = `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`;
  if (key === lastRectSent) return;
  lastRectSent = key;
  void invoke('set_cat_rect', { rect });
}

function isOverCat(x: number, y: number): boolean {
  const r = lastDraw?.rect;
  return !!r && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}

function onCursor(x: number, y: number): void {
  const moved = Math.hypot(x - pointer.x, y - pointer.y) > 2;
  const overCat = isOverCat(x, y);
  if (moved || overCat !== pointer.overCat) {
    pointer = { x, y, overCat, since: performance.now() };
    if (!overCat) hoverPurred = false;
  }
  if (moved) sync?.userActive();
}

if (inTauri) {
  await listen<{ x: number; y: number }>('cursor', (e) => onCursor(e.payload.x, e.payload.y));
} else {
  window.addEventListener('pointermove', (e) => onCursor(e.clientX, e.clientY));
}

canvas.addEventListener('pointerdown', (e) => {
  if (!isOverCat(e.clientX, e.clientY)) return;
  canvas.setPointerCapture(e.pointerId);
  drag = { startX: e.clientX, startY: e.clientY, dx: e.clientX - cat.x, dy: 0, moved: false };
});

canvas.addEventListener('pointermove', (e) => {
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  if (!drag) return;
  if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 6) {
    drag.moved = true;
    cat.grab();
    voice.meow({ short: true });
  }
  if (drag.moved) {
    cat.dragTo(e.clientX - drag.dx, cat.bounds.floorY - e.clientY - cat.height * 0.35);
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (!drag) return;
  canvas.releasePointerCapture(e.pointerId);
  if (drag.moved) {
    cat.release();
  } else {
    onCatClick();
  }
  drag = null;
});

function onCatClick(): void {
  if (cat.pose === 'sleep' || cat.pose === 'loaf') {
    voice.meow({ short: true, pitch: 500 });
    cat.wake();
    return;
  }
  voice.meow();
  if (Math.random() < 0.4) cat.jump();
}

/** Реакции на курсор: погладили (держат курсор на коте) — мурчит; курсор долго стоит рядом — подходит. */
function reactToCursor(now: number): void {
  if (drag || cat.mode !== 'normal' || cat.hidden) return;
  const still = now - pointer.since;
  if (pointer.overCat && still > 1500 && !hoverPurred) {
    hoverPurred = true;
    voice.purr();
    if (cat.pose === 'sit' && Math.random() < 0.5) cat.groom();
    return;
  }
  const nearFloor = pointer.y > cat.bounds.floorY - 250 && pointer.y <= cat.bounds.floorY;
  const dist = Math.abs(pointer.x - cat.x);
  if (
    !settings.quiet &&
    nearFloor &&
    still > 4000 &&
    still < 4100 &&
    dist > 160 &&
    dist < 700 &&
    (cat.pose === 'sit' || cat.pose === 'walk') &&
    Math.random() < 0.5
  ) {
    cat.walkTo(pointer.x - Math.sign(pointer.x - cat.x) * 90);
  }
}

// ---- Меню в трее ----
if (inTauri) {
  await listen<string>('tray', (e) => {
    switch (e.payload) {
      case 'style:cartoon':
        change({ style: 'cartoon' });
        break;
      case 'style:chibi':
        change({ style: 'chibi' });
        break;
      case 'sound':
        change({ sound: !settings.sound });
        break;
      case 'quiet':
        change({ quiet: !settings.quiet });
        break;
      case 'sing':
        change({ sing: !settings.sing });
        break;
      case 'hidden':
        change({ hidden: !settings.hidden });
        break;
      case 'call':
        callCat();
        break;
    }
  });
}

function callCat(): void {
  if (settings.hidden) change({ hidden: false });
  if (cat.mode === 'away') {
    sync?.claim();
    cat.arrive(null);
  } else {
    cat.walkTo((cat.bounds.minX + cat.bounds.maxX) / 2, 'run');
  }
  voice.meow();
}

onSettingsChange((s) => applySettings(s, settings));

// ---- Аккаунт и синхронизация ----
/**
 * Если сервер настроен, кот появляется только у одобренных пользователей (доступ выдаёт
 * администратор). Без сервера приложение работает автономно.
 */
async function startAccount(): Promise<void> {
  if (!serverUrl()) return;
  let approved = false;
  try {
    const user = await me();
    approved = user?.status === 'approved';
  } catch {
    // Сервер недоступен: пускаем, если раньше уже входили (токен есть).
    approved = !!localStorage.getItem('happymeow.token');
  }
  if (!approved) {
    cat.mode = 'away';
    if (inTauri) void invoke('open_settings_window');
    return;
  }
  sync = startSync({
    cat,
    onSettings: (patch) => {
      const prev = settings;
      applySettings(updateSettings(patch), prev);
    },
    onDenied: () => {
      cat.mode = 'away';
      if (inTauri) void invoke('open_settings_window');
    },
  });
}

// Вошли или вышли в окне настроек — перезапускаем окно кота.
window.addEventListener('storage', (e) => {
  if (e.key === 'happymeow.token' || e.key === 'happymeow.server') location.reload();
});

if (inTauri) {
  await listen('sing-demo', () => void singer.playDemo());
  await listen('account-changed', () => location.reload());
}

// ---- Главный цикл ----
window.addEventListener('resize', async () => {
  resizeCanvas();
  cat.bounds = boundsFrom(await overlayInfo());
});

resizeCanvas();
applySettings(settings);
void startAccount();

let lastTime = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;
  cat.update(now, dt);
  reactToCursor(now);
  g.clearRect(0, 0, window.innerWidth, window.innerHeight);
  lastDraw = drawCat(g, cat, now, fx, dt);
  sendCatRect();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Для отладки из консоли.
Object.assign(window, { happy: { cat, voice, singer, change } });
