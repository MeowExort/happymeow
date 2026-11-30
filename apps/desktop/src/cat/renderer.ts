import type { Cat } from './cat';

export interface DrawResult {
  /** Прямоугольник кота на экране (логические пиксели) — для попадания мышью. */
  rect: { x: number; y: number; width: number; height: number };
}

export interface Effects {
  /** «Подпрыгивание» при пении: 0..1, затухает само. */
  bounce: number;
  /** Ноты, вылетающие при пении. */
  notes: { x: number; y: number; age: number; glyph: string }[];
  /** Покачивание в такт: 1 в момент доли, затухает к следующей. */
  beat: number;
  /** Куда наклоняться на этой доле: -1 влево, 1 вправо. */
  beatSide: number;
  /** Длина доли, мс: за это время покачивание затухает. */
  beatPeriod: number;
}

export function createEffects(): Effects {
  return { bounce: 0, notes: [], beat: 0, beatSide: 1, beatPeriod: 500 };
}

/** Доля такта: кот наклоняется в другую сторону и кивает. */
export function onBeat(fx: Effects, period: number): void {
  fx.beat = 1;
  fx.beatSide = -fx.beatSide;
  fx.beatPeriod = Math.max(250, Math.min(1000, period));
}

/** Рисует кота и эффекты. Возвращает, где он нарисован. */
export function drawCat(
  g: CanvasRenderingContext2D,
  cat: Cat,
  now: number,
  fx: Effects,
  dt: number,
): DrawResult | null {
  if (cat.hidden || cat.mode === 'away') return null;
  const { anim, index } = cat.currentFrame(now);
  const sprite = cat.sprites?.get(anim);
  const floorY = cat.groundY() - cat.lift;

  // Пение: кот слегка «приседает и тянется» в такт.
  fx.bounce = Math.max(0, fx.bounce - dt * 4);
  const squash = 1 - 0.06 * Math.sin(fx.bounce * Math.PI);
  const stretch = 1 + 0.08 * Math.sin(fx.bounce * Math.PI);
  // Качание в такт: быстрый наклон на доле и плавный возврат; заодно лёгкий кивок.
  fx.beat = Math.max(0, fx.beat - (dt * 1000) / fx.beatPeriod);
  const sway = cat.pose === 'sit' || cat.pose === 'loaf' ? fx.beat * fx.beat : 0;
  const tilt = fx.beatSide * 0.07 * sway;
  const nod = 1 - 0.035 * sway;

  let rect: DrawResult['rect'];
  if (sprite) {
    const { meta, image } = sprite;
    const frame = meta.frames[index] ?? meta.frames[0];
    if (!frame) return null;
    const k = cat.height / meta.cellHeight;
    const w = meta.cellWidth * k;
    const h = meta.cellHeight * k;
    g.save();
    g.translate(cat.x, floorY);
    g.rotate(tilt);
    g.scale(cat.facing * squash, stretch * nod);
    g.drawImage(
      image,
      frame.x,
      frame.y,
      meta.cellWidth,
      meta.cellHeight,
      -meta.anchorX * k,
      -meta.anchorY * k,
      w,
      h,
    );
    g.restore();
    // Кликабельная область чуть уже кадра: в кадре есть запас вокруг кота.
    const inset = 0.12;
    rect = {
      x: cat.x - meta.anchorX * k * (1 - inset),
      y: floorY - meta.anchorY * k * (1 - inset / 2),
      width: w * (1 - inset),
      height: h * (1 - inset / 2),
    };
  } else {
    rect = drawPlaceholder(g, cat, floorY, squash, stretch);
  }

  drawNotes(g, fx, dt);
  return { rect };
}

/** Пока спрайты не нарезаны — простой нарисованный котик, чтобы приложение работало. */
function drawPlaceholder(
  g: CanvasRenderingContext2D,
  cat: Cat,
  floorY: number,
  squash: number,
  stretch: number,
): DrawResult['rect'] {
  const h = cat.height * 0.8;
  const w = h * 0.8;
  const sleeping = cat.pose === 'sleep' || cat.pose === 'loaf';
  g.save();
  g.translate(cat.x, floorY);
  g.scale(cat.facing * squash, stretch * (sleeping ? 0.6 : 1));
  g.fillStyle = '#8a6a4f';
  g.beginPath();
  g.ellipse(0, -h * 0.3, w * 0.42, h * 0.3, 0, 0, Math.PI * 2);
  g.fill();
  g.beginPath();
  g.arc(0, -h * 0.72, w * 0.3, 0, Math.PI * 2);
  g.fill();
  for (const side of [-1, 1]) {
    g.beginPath();
    g.moveTo(side * w * 0.26, -h * 0.82);
    g.lineTo(side * w * 0.3, -h * 1.02);
    g.lineTo(side * w * 0.08, -h * 0.92);
    g.fill();
  }
  g.fillStyle = '#5fb0e6';
  g.fillRect(-w * 0.2, -h * 0.48, w * 0.4, h * 0.04);
  g.restore();
  return { x: cat.x - w / 2, y: floorY - h * 1.05, width: w, height: h * 1.05 };
}

function drawNotes(g: CanvasRenderingContext2D, fx: Effects, dt: number): void {
  g.save();
  g.font = 'bold 26px system-ui, sans-serif';
  g.textAlign = 'center';
  for (const n of fx.notes) {
    n.age += dt;
    const alpha = Math.max(0, 1 - n.age / 1.6);
    g.lineWidth = 4;
    g.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.9})`;
    g.strokeText(n.glyph, n.x + Math.sin(n.age * 5) * 8, n.y - n.age * 60);
    g.fillStyle = `rgba(90, 60, 170, ${alpha})`;
    g.fillText(n.glyph, n.x + Math.sin(n.age * 5) * 8, n.y - n.age * 60);
  }
  g.restore();
  fx.notes = fx.notes.filter((n) => n.age < 1.6);
}
