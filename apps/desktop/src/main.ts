/**
 * Окно с котом: прозрачное, на весь экран, клики проходят насквозь везде, кроме кота.
 * Здесь всё соединяется: спрайты, поведение, мышь, меню в трее, звук, пение и синхронизация.
 *
 * Работает и в обычном браузере (pnpm dev и открыть http://localhost:1420): тогда вместо
 * Tauri берутся размеры окна и события мыши страницы. Так удобно отлаживать.
 */
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { AppSettings } from '@happymeow/shared';
import { Cat, type Bounds } from './cat/cat';
import { Groove } from './cat/groove';
import { createEffects, drawCat, type DrawResult } from './cat/renderer';
import { loadSprites, pickSize } from './cat/sprites';
import { ledgesFrom, type WindowBox } from './cat/world';
import { SourceWatcher, type Source } from './watch/source';
import { Debounce, findVideo, seatFor, type MediaState } from './watch/video';
import { Voice } from './sound/meow';
import { loadSettings, onSettingsChange, updateSettings } from './settings/store';
import { Ears, SING_ERROR_KEY } from './music/ears';
import { startSync, type SyncHandle } from './account/sync';
import { me, serverUrl } from './account/api';

const inTauri = '__TAURI_INTERNALS__' in window;

interface OverlayInfo {
  width: number;
  height: number;
  floorY: number;
  topY: number;
  minX: number;
  maxX: number;
  /** Начало экрана в физических пикселях рабочего стола и масштаб. */
  originX?: number;
  originY?: number;
  scaleFactor?: number;
  hasLeft?: boolean;
  hasRight?: boolean;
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
    topY: 0,
    minX: 0,
    maxX: window.innerWidth,
  };
}

function boundsFrom(info: OverlayInfo): Bounds {
  return { floorY: info.floorY, topY: info.topY, minX: info.minX, maxX: info.maxX };
}

/** Новый экран (переехали на другой монитор или поменялось разрешение). */
function applyInfo(info: OverlayInfo): void {
  const old = screen;
  const next: ScreenPlace = {
    x: info.originX ?? 0,
    y: info.originY ?? 0,
    scale: info.scaleFactor ?? 1,
    width: info.width,
  };
  screen = next;
  if (old && (old.x !== next.x || old.y !== next.y || old.scale !== next.scale)) {
    cat.rebase(
      (x) => (x * old.scale + old.x - next.x) / next.scale,
      (y) => (y * old.scale + old.y - next.y) / next.scale,
    );
  }
  cat.setBounds(boundsFrom(info));
  cat.exits = [
    ...(info.hasLeft ? ['left' as const] : []),
    ...(info.hasRight ? ['right' as const] : []),
  ];
  updateLedges();
}

// ---- Окна других программ: по их верхнему краю кот может ходить ----
let windowBoxes: WindowBox[] = [];
/** Окна в физических пикселях рабочего стола, как их прислало приложение (сверху вниз). */
let rawBoxes: WindowBox[] = [];
/** Экран, на котором окно кота: начало в физических пикселях, масштаб и ширина. */
interface ScreenPlace {
  x: number;
  y: number;
  scale: number;
  width: number;
}
let screen: ScreenPlace | null = null;
/** Последнее сообщение о сдвиге окна под котом: оно свежее общего списка. */
let carrierBox: { box: WindowBox; at: number } | null = null;

function toScreen(b: WindowBox): WindowBox {
  const s = screen;
  if (!s) return b;
  return {
    ...b,
    x: (b.x - s.x) / s.scale,
    y: (b.y - s.y) / s.scale,
    width: b.width / s.scale,
    height: b.height / s.scale,
  };
}

function updateLedges(): void {
  if (inTauri) {
    const fresh = carrierBox && performance.now() - carrierBox.at < 150 ? carrierBox.box : null;
    windowBoxes = rawBoxes.map((b) =>
      toScreen(fresh?.id === b.id ? { ...b, x: fresh.x, y: fresh.y } : b),
    );
  }
  setLedges(inTauri);
}

/** `riding`: окно под котом не обрезать краем экрана, чтобы кот уехал с ним на другой монитор. */
function setLedges(riding: boolean): void {
  const carrier = riding && !cat.onFloor() ? cat.surface.id : undefined;
  cat.setLedges(ledgesFrom(windowBoxes, cat.bounds, cat.height, cat.halfWidth() * 1.2, carrier));
}

/** Кот заехал на окне за край экрана: переносим окно кота на тот монитор, где он теперь. */
function followCarrier(): void {
  const s = screen;
  if (!inTauri || !s || movingMonitor || cat.onFloor() || cat.mode !== 'normal') return;
  const outside = () => cat.x < 0 || cat.x >= (screen?.width ?? Infinity);
  if (!outside()) return;
  movingMonitor = true;
  const point = [cat.x * s.scale + s.x, cat.groundY() * s.scale + s.y];
  invoke<OverlayInfo | null>('move_overlay', { target: 'point', point })
    .then((info) => {
      if (info) applyInfo(info);
      else if (!cat.onFloor() && outside()) setLedges(false); // Монитора там нет: кот падает.
    })
    .catch(() => {})
    .finally(() => (movingMonitor = false));
}

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}

let movingMonitor = false;
let settings: AppSettings = loadSettings();
let sync: SyncHandle | null = null;
const voice = new Voice();
void voice.load();
const fx = createEffects();
const firstInfo = await overlayInfo();
const cat = new Cat(boundsFrom(firstInfo));

function applySettings(next: AppSettings, previous?: AppSettings): void {
  settings = next;
  cat.quiet = next.quiet;
  cat.hidden = next.hidden;
  cat.height = next.catHeight;
  updateLedges();
  voice.enabled = next.sound && !next.quiet;
  voice.volume = next.volume;
  if (!previous || previous.style !== next.style || previous.catHeight !== next.catHeight) {
    void reloadSprites();
  }
  ears.setEnabled(next.sing);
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

// ---- Музыка ----
const ears = new Ears(voice, {
  onStartle: () => {
    const now = performance.now();
    if (!cat.watching || now - lastStartle < 20000) return;
    lastStartle = now;
    fx.bounce = 1;
    if (Math.random() < 0.4) voice.meow({ short: true });
  },
  // Индикатор в настройках: слышит ли кот звук и какой темп.
  onLevel: (level, bpm) => {
    if (inTauri) void emitTo('settings', 'sing-level', { level, bpm }).catch(() => {});
  },
  // Не вышло слушать звук (например, нет разрешения на macOS): выключаем качание
  // на этом компьютере и показываем причину в настройках.
  onError: (message) => {
    const prev = settings;
    applySettings(updateSettings({ sing: false }), prev);
    try {
      localStorage.setItem(SING_ERROR_KEY, message);
    } catch {
      // Без хранилища просто не покажем причину.
    }
  },
});

/** Что сейчас звучит; null — система не сообщает (macOS, Linux). */
let source: Source | null = null;
let sounding: string[] | null = null;
const sourceWatcher = new SourceWatcher();
const groove = new Groove();
/** Под видео, мессенджеры и неизвестное головой не качаем. */
const mayGroove = () => !cat.watching && (ears.demo || !source || source.kind === 'music');

/** Качание головой и нотки: место в такте на этот кадр. */
function danceFrame(now: number): void {
  const beat = mayGroove() ? ears.beat(now) : null;
  cat.music = !!beat;
  if (beat && !settings.quiet && cat.pose === 'loaf' && cat.wantsGroove(now)) cat.wake();
  const idleFrame = cat.player.anim === 'idle' ? cat.idleFrame(now) : -1;
  const out = groove.update({
    beat: cat.wantsGroove(now) ? beat : null,
    ready: cat.canGroove(),
    idleFrame,
    now,
  });
  cat.bob = out.bob;
  cat.bobHold = out.hold;
  if (out.ended) cat.endGroove(now);
  const rect = lastDraw?.rect;
  if (out.hit === null || !rect) return;
  // Нотка на каждую долю: то слева от головы, то справа.
  const side = out.hit % 2 === 0 ? -1 : 1;
  fx.notes.push({
    x: rect.x + rect.width * (0.5 + 0.38 * side),
    y: rect.y + rect.height * 0.2,
    age: 0,
    glyph: out.hit % 4 === 0 ? '♫' : '♪',
  });
}
let lastStartle = 0;

// ---- Смотрим видео вместе ----
let media: MediaState = { playing: false, kind: null, app: '' };
const videoDebounce = new Debounce();
window.setInterval(() => {
  source = sourceWatcher.update(sounding, rawBoxes, media, performance.now());
  const able = settings.watchVideo && !settings.hidden && cat.mode !== 'away';
  const video = source?.kind === 'video' ? source : null;
  // Кто звучит, известно не везде: там решаем по-старому, по окнам на этом экране.
  const place = able && !source ? findVideo(media, windowBoxes, cat.bounds) : null;
  const on = videoDebounce.update(able && (!!video || !!place), performance.now());
  if (on && video) void goWatch(video);
  else if (on && place) cat.watchVideo(seatFor(place, cat.bounds, cat.halfWidth()));
  else if (!on && cat.watching) cat.watchVideo(null);
}, 1000);

/** Сесть у окна с видео; если оно на другом мониторе, сначала перейти туда. */
async function goWatch(video: Extract<Source, { kind: 'video' }>): Promise<void> {
  if (movingMonitor || cat.mode !== 'normal') return;
  const b = video.box;
  const s = screen;
  const point = [b.x + b.width / 2, b.y + b.height / 2];
  const inside = s && toScreen(b).x + toScreen(b).width / 2;
  if (s && inside !== null && (inside < 0 || inside >= s.width)) {
    movingMonitor = true;
    try {
      const info = await invoke<OverlayInfo | null>('move_overlay', { target: 'point', point });
      if (info) {
        applyInfo(info);
        cat.arrive(null, inside < 0 ? 'right' : 'left');
      }
    } catch {
      return;
    } finally {
      movingMonitor = false;
    }
  }
  const place = video.fullscreen
    ? { kind: 'screen' as const }
    : { kind: 'window' as const, box: toScreen(b) };
  cat.watchVideo(seatFor(place, cat.bounds, cat.halfWidth()));
}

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
    // Утащили за край экрана — окно кота переезжает на монитор под курсором.
    if (inTauri && (e.clientX < 0 || e.clientX >= window.innerWidth)) void followCursorMonitor();
    cat.dragTo(e.clientX - drag.dx, e.clientY + cat.height * 0.35);
  }
});

async function followCursorMonitor(): Promise<boolean> {
  if (movingMonitor) return false;
  movingMonitor = true;
  try {
    const info = await invoke<OverlayInfo | null>('move_overlay', { target: 'cursor' });
    if (info) applyInfo(info);
    return !!info;
  } catch {
    return false;
  } finally {
    movingMonitor = false;
  }
}

// Кот сам ушёл за край к соседнему монитору: переезжаем туда и входим с другой стороны.
cat.onCross = (side) => {
  void (async () => {
    let info: OverlayInfo | null = null;
    try {
      info = inTauri ? await invoke<OverlayInfo | null>('move_overlay', { target: side }) : null;
    } catch {
      info = null;
    }
    if (info) {
      applyInfo(info);
      cat.arrive(null, side === 'right' ? 'left' : 'right');
    } else {
      cat.arrive(null, side);
    }
  })();
};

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
  const ground = cat.groundY();
  const nearFloor = pointer.y > ground - 250 && pointer.y <= ground;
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
        void callCat();
        break;
    }
  });
}

/** «Позвать Хэппи»: кот прибегает на монитор, где курсор, поближе к курсору. */
async function callCat(): Promise<void> {
  if (settings.hidden) change({ hidden: false });
  const moved = inTauri && (await followCursorMonitor());
  if (cat.mode === 'away' || moved) {
    if (cat.mode === 'away') sync?.claim();
    const center = (cat.bounds.minX + cat.bounds.maxX) / 2;
    cat.arrive(null, pointer.x > center ? 'right' : 'left');
  } else {
    const x = pointer.x >= 0 ? pointer.x : (cat.bounds.minX + cat.bounds.maxX) / 2;
    cat.comeTo(x);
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
  await listen('sing-demo', () => void ears.playDemo());
  await listen('account-changed', () => location.reload());
}

// ---- Главный цикл ----
window.addEventListener('resize', async () => {
  resizeCanvas();
  applyInfo(await overlayInfo());
});

if (inTauri) {
  await listen<MediaState>('media', (e) => {
    media = e.payload;
  });
  await listen<string[]>('sounds', (e) => {
    sounding = e.payload;
  });
  // События приходят только при смене: что было до запуска окна, спрашиваем сами.
  media = await invoke<MediaState>('media_state').catch(() => media);
  sounding = await invoke<string[] | null>('sounding_apps').catch(() => null);
  await listen<{ originX: number; originY: number; boxes: WindowBox[] }>('windows', (e) => {
    const { originX, originY, boxes } = e.payload;
    // Система могла поставить окно чуть не в угол экрана (панели). Большая разница — значит,
    // окно кота как раз переезжает, и это начало уже устарело.
    if (screen && Math.abs(originX - screen.x) < 100 && Math.abs(originY - screen.y) < 100) {
      screen = { ...screen, x: originX, y: originY };
    }
    rawBoxes = boxes;
    updateLedges();
  });
  await listen<WindowBox>('carrier', (e) => {
    carrierBox = { box: e.payload, at: performance.now() };
    const b = toScreen(e.payload);
    cat.ride(b.id, b.x, b.y);
  });
}

resizeCanvas();
applySettings(settings);
applyInfo(firstInfo);
void startAccount();

/** Говорим приложению, за каким окном следить: на нём сидит кот. */
let carrierSent: string | null = null;
function sendCarrier(): void {
  const id = cat.onFloor() ? null : cat.surface.id;
  if (!inTauri || id === carrierSent) return;
  carrierSent = id;
  void invoke('set_carrier', { id });
}

let lastTime = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;
  followCarrier();
  sendCarrier();
  cat.update(now, dt);
  danceFrame(now);
  reactToCursor(now);
  g.clearRect(0, 0, window.innerWidth, window.innerHeight);
  lastDraw = drawCat(g, cat, now, fx, dt);
  sendCatRect();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Для отладки из консоли.
Object.assign(window, {
  happy: {
    cat,
    voice,
    ears,
    groove,
    change,
    /** Подставить окна вручную (в браузере их нет): happy.setWindows([{id, x, y, width, height}]). */
    setWindows: (boxes: WindowBox[]) => {
      windowBoxes = boxes;
      updateLedges();
    },
  },
});
