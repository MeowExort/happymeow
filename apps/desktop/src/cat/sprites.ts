import {
  ANIMATIONS,
  type AnimationName,
  type CatStyle,
  type SpriteIndex,
  type SpriteSheet,
} from '@happymeow/shared';

export interface LoadedSprite {
  meta: SpriteSheet;
  image: HTMLImageElement;
}

export type SpriteSet = Map<AnimationName, LoadedSprite>;

/** Какой размер спрайтов брать: для экранов Retina — 512, иначе 256. */
export function pickSize(devicePixelRatio: number, catHeight: number): 256 | 512 {
  return catHeight * devicePixelRatio > 300 ? 512 : 256;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return (await res.json()) as T;
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

/**
 * Загружает все анимации стиля. Если спрайтов нет (ещё не нарезаны), возвращает null.
 * `base` — путь к папке со спрайтами (у сайта и приложения он разный).
 */
export async function loadSprites(
  style: CatStyle,
  size: 256 | 512,
  base = '/cat',
): Promise<SpriteSet | null> {
  const dir = `${base}/${style}/${size}`;
  let index: SpriteIndex;
  try {
    index = await fetchJson<SpriteIndex>(`${dir}/index.json`);
  } catch {
    return null;
  }
  const set: SpriteSet = new Map();
  await Promise.all(
    ANIMATIONS.map(async (name) => {
      const file = index.animations[name];
      if (!file) return;
      const meta = await fetchJson<SpriteSheet>(`${dir}/${file}`);
      const image = await loadImage(`${dir}/${meta.image}`);
      set.set(name, { meta, image });
    }),
  );
  return set.size > 0 ? set : null;
}
