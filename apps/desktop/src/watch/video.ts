/**
 * Понять, что человек смотрит видео, и где это видео на экране.
 * Чистая логика: на вход то, что играет (от Windows), и окна других программ.
 */
import type { Area, WindowBox } from '../cat/world';

/** Что сейчас играет (см. src-tauri/src/media.rs). */
export interface MediaState {
  playing: boolean;
  kind: 'video' | 'music' | null;
  app: string;
}

/** Программы для музыки: их воспроизведение — не просмотр видео. */
const MUSIC_APPS =
  /spotify|yandex.?music|music\.ui|aimp|foobar|winamp|itunes|deezer|soundcloud|zune/i;

export type VideoPlace = { kind: 'window'; box: WindowBox } | { kind: 'screen' };

/**
 * Где видео: окно на весь экран, большое окно сверху или (если система прямо сказала,
 * что это видео) верхнее окно поменьше. null — видео не смотрят.
 */
export function findVideo(media: MediaState, boxes: WindowBox[], area: Area): VideoPlace | null {
  if (!media.playing || media.kind === 'music' || MUSIC_APPS.test(media.app)) return null;
  const screenW = area.maxX - area.minX;
  const screenH = area.floorY - area.topY;
  const top = boxes.find((b) => visibleShare(b, area) > 0.05);
  if (!top) return null;
  const share = visibleShare(top, area);
  const coversScreen =
    top.x <= area.minX + 2 &&
    top.y <= area.topY + 2 &&
    top.x + top.width >= area.maxX - 2 &&
    top.y + top.height >= area.floorY - 2 &&
    top.width >= screenW * 0.98 &&
    top.height >= screenH * 0.98;
  if (coversScreen) return { kind: 'screen' };
  if (share >= 0.45 || (media.kind === 'video' && share >= 0.12))
    return { kind: 'window', box: top };
  return null;
}

/** Какую долю рабочей области занимает окно. */
function visibleShare(b: WindowBox, area: Area): number {
  const w = Math.max(0, Math.min(b.x + b.width, area.maxX) - Math.max(b.x, area.minX));
  const h = Math.max(0, Math.min(b.y + b.height, area.floorY) - Math.max(b.y, area.topY));
  return (w * h) / Math.max(1, (area.maxX - area.minX) * (area.floorY - area.topY));
}

/**
 * Куда сесть смотреть: у нижнего левого угла окна (смотрит вправо, на окно), а если видео
 * на весь экран — в правом нижнем углу, чтобы не закрывать картинку.
 */
export function seatFor(
  place: VideoPlace,
  area: Area,
  catHalfWidth: number,
): { x: number; face: 1 | -1 } {
  if (place.kind === 'screen') return { x: area.maxX - catHalfWidth * 1.2, face: -1 };
  const b = place.box;
  const left = Math.max(area.minX + catHalfWidth, b.x + catHalfWidth * 0.8);
  const right = Math.min(area.maxX - catHalfWidth, b.x + b.width - catHalfWidth * 0.8);
  // Если слева места нет (окно у края), садимся справа и смотрим влево.
  if (b.x - area.minX < catHalfWidth && area.maxX - (b.x + b.width) > catHalfWidth * 2) {
    return { x: right, face: -1 };
  }
  return { x: left, face: 1 };
}

/** Решение с задержкой: начать смотреть через 3 с, перестать через 6 с, чтобы не дёргаться. */
export class Debounce {
  private since = 0;
  private state = false;

  constructor(
    private readonly onMs = 3000,
    private readonly offMs = 6000,
  ) {}

  update(want: boolean, now: number): boolean {
    if (want === this.state) {
      this.since = now;
      return this.state;
    }
    if (now - this.since >= (want ? this.onMs : this.offMs)) {
      this.state = want;
      this.since = now;
    }
    return this.state;
  }
}
