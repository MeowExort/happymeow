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
  /** Место в такте, в долях: целое число — сама доля. null — ритма нет. */
  beat: number | null;
  /** Насколько кот сейчас качается, 0..1: растёт и спадает плавно. */
  groove: number;
  /** Последнее место в такте, чтобы плавно остановиться, когда ритм пропал. */
  lastBeat: number;
  /** Кот сейчас поёт. */
  singing: boolean;
  /** Насколько он потянулся, пока поёт, 0..1: меняется плавно. */
  reach: number;
}

export function createEffects(): Effects {
  return {
    bounce: 0,
    notes: [],
    beat: null,
    groove: 0,
    lastBeat: 0,
    singing: false,
    reach: 0,
  };
}

/** Насколько голова опускается и уходит вбок на полном качании, доля высоты кота. */
const NOD = 0.05;
const SWAY = 0.05;
/** На сколько полос режем кота, чтобы голова двигалась, а лапы стояли. */
const BANDS = 32;

/** Кивок в месте такта `beat`: 1 ровно на доле, 0 между долями, без скачков. */
export function nodAt(beat: number): number {
  return Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * beat), 1.5);
}

/** Наклон вбок: на одной доле влево, на следующей вправо. */
export function swayAt(beat: number): number {
  return Math.cos(Math.PI * beat);
}

/** Плавно подвести значение к цели за время `tau` секунд. */
function ease(value: number, target: number, dt: number, tau: number): number {
  return value + (target - value) * (1 - Math.exp(-dt / tau));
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

  // Вздрогнул от резкого звука: «приседает и тянется».
  fx.bounce = Math.max(0, fx.bounce - dt * 4);
  const squash = 1 - 0.06 * Math.sin(fx.bounce * Math.PI);
  // Поёт: плавно тянется вверх, пока тянет ноту.
  fx.reach = ease(fx.reach, fx.singing ? 1 : 0, dt, 0.1);
  const stretch = 1 + 0.08 * Math.sin(fx.bounce * Math.PI) + 0.025 * fx.reach;
  // Кивок и качание в такт. Начинаются и кончаются постепенно.
  const still =
    cat.mode === 'normal' &&
    (cat.pose === 'sit' || cat.pose === 'loaf') &&
    (anim === 'idle' || anim === 'lie_down' || anim === 'groom');
  if (fx.beat !== null) fx.lastBeat = fx.beat;
  fx.groove = ease(fx.groove, fx.beat !== null && still ? 1 : 0, dt, 0.5);
  const nod = NOD * fx.groove * nodAt(fx.lastBeat);
  const sway = SWAY * fx.groove * swayAt(fx.lastBeat);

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
    g.scale(cat.facing * squash, stretch);
    const x = -meta.anchorX * k;
    const y = -meta.anchorY * k;
    if (fx.groove < 0.01) {
      g.drawImage(image, frame.x, frame.y, meta.cellWidth, meta.cellHeight, x, y, w, h);
    } else {
      // Полосы снизу вверх: чем выше полоса, тем сильнее она сдвинута.
      const bend = (sy: number) => {
        const up = Math.max(0, (meta.anchorY - sy) / meta.anchorY);
        return up * up;
      };
      for (let i = 0; i < BANDS; i++) {
        const s0 = (meta.cellHeight * i) / BANDS;
        const s1 = (meta.cellHeight * (i + 1)) / BANDS;
        const y0 = y + s0 * k + nod * h * bend(s0);
        const y1 = y + s1 * k + nod * h * bend(s1);
        // Половина пикселя внахлёст, чтобы между полосами не было щелей.
        g.drawImage(
          image,
          frame.x,
          frame.y + s0,
          meta.cellWidth,
          s1 - s0,
          x + sway * h * bend((s0 + s1) / 2) * cat.facing,
          y0,
          w,
          y1 - y0 + 0.5,
        );
      }
    }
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
