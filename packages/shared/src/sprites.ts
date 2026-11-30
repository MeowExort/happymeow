/**
 * Формат спрайт-листов, которые собирает tools/sprites/sprites.py.
 * Одна анимация = картинка WebP с кадрами по сетке + этот JSON рядом.
 */

/** Стиль кота. */
export type CatStyle = 'cartoon' | 'chibi';

/** Все анимации, которые есть в обоих стилях. */
export const ANIMATIONS = [
  'idle',
  'groom',
  'lie_down',
  'fall_asleep',
  'sleep',
  'wake_up',
  'stretch',
  'get_up',
  'walk',
  'zoomies',
  'jump',
  // Смотрит видео вместе с вами: поворачивается спиной, смотрит в экран, поворачивается обратно.
  'watch_start',
  'watch',
  'watch_end',
  // Качает головой под музыку: 40 кадров на две доли (tools/sprites/bob.py).
  'bob',
] as const;

export type AnimationName = (typeof ANIMATIONS)[number];

/** Положение одного кадра внутри картинки спрайт-листа, в пикселях. */
export interface SpriteFrame {
  x: number;
  y: number;
}

export interface SpriteSheet {
  /** Версия формата, чтобы приложение могло отказаться от несовместимых файлов. */
  version: 1;
  style: CatStyle;
  name: AnimationName;
  /** Имя файла картинки рядом с этим JSON. */
  image: string;
  /** Размер ячейки (одного кадра) в пикселях. */
  cellWidth: number;
  cellHeight: number;
  fps: number;
  /** Повторять ли анимацию по кругу. */
  loop: boolean;
  frames: SpriteFrame[];
  /**
   * Точка опоры внутри ячейки (между лапами, на уровне пола), в пикселях.
   * Во всех анимациях одного стиля она совпадает, поэтому кот не прыгает при смене анимации.
   */
  anchorX: number;
  anchorY: number;
}

/** Общий файл со списком всех анимаций одного стиля и одного размера. */
export interface SpriteIndex {
  version: 1;
  style: CatStyle;
  /** Высота ячейки: 256 для обычных экранов, 512 для Retina. */
  size: number;
  animations: Record<AnimationName, string>;
}
