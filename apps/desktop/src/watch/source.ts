/**
 * Что сейчас звучит: видео, музыка или неясно. Решаем по тому, какая программа звучит и какие
 * у неё окна. Чистая логика: на вход данные от приложения (src-tauri/src/sounds.rs, wins.rs).
 * Заголовки окон остаются на компьютере: только сравниваем их со списками ниже.
 */
import type { WindowBox } from '../cat/world';
import type { MediaState } from './video';

export type Source =
  { kind: 'video'; box: WindowBox; fullscreen: boolean } | { kind: 'music' } | { kind: 'other' };

const BROWSERS =
  /^(browser|chrome|msedge|firefox|opera|brave|vivaldi|iexplore|librewolf|zen|arc)\.exe$/;
const VIDEO_PLAYERS =
  /^(vlc|mpc-hc(64)?|mpc-be(64)?|mpv|potplayer(mini)?(64)?|kmplayer(64)?|smplayer|video\.ui)\.exe$/;
const MUSIC_PLAYERS =
  /^(spotify|yandex ?music|яндекс музыка|aimp|foobar2000|winamp|itunes|applemusic|deezer|tidal|musicbee|music\.ui|microsoft\.media\.player)\.exe$/;
/** Мессенджеры и звонки: ни подпевать, ни смотреть. */
const MESSENGERS =
  /^(telegram|discord|whatsapp(\.root)?|viber|skype|ms-teams|teams|zoom|yandextelemost|slack|signal|element|max|vkmessenger|webex)\.exe$/;

const MUSIC_SITES =
  /яндекс.?музык|yandex music|youtube music|spotify|soundcloud|deezer|bandcamp|apple music|vk музыка|звук\b|zvuk|boom\b|last\.fm|tidal/i;
const VIDEO_SITES =
  /youtube|кинопоиск|kinopoisk|netflix|rutube|twitch|okko|\bivi\b|\bиви\b|wink|premier|kion|start\.ru|vk видео|vkvideo|dailymotion|vimeo|disney|prime video|hbo|hdrezka|rezka|lordfilm|jut\.su|crunchyroll|смотреть|онлайн|сериал|\bсерия\b|\bсезон\b|фильм|season \d|episode \d|s\d{1,2}e\d{1,2}/i;

/** Если музыкальный сайт ушёл во вкладку сзади, столько помним, что звучал он, мс. */
const MUSIC_MEMORY = 10 * 60_000;

export class SourceWatcher {
  private musicApp: { exe: string; at: number } | null = null;

  /**
   * `sounding` — программы, которые звучат (null — система не сообщает). `boxes` — окна сверху
   * вниз. Возвращает null, если судить не по чему.
   */
  update(
    sounding: string[] | null,
    boxes: WindowBox[],
    media: MediaState,
    now: number,
  ): Source | null {
    if (!sounding) return null;
    const apps = sounding.filter((exe) => !MESSENGERS.test(exe));
    if (this.musicApp && !apps.includes(this.musicApp.exe)) this.musicApp = null;
    let music = false;
    for (const exe of apps) {
      const own = boxes.filter((b) => b.exe === exe);
      const isBrowser = BROWSERS.test(exe);
      const isPlayer = VIDEO_PLAYERS.test(exe);
      if (isBrowser || isPlayer) {
        const full = own.find((b) => b.fullscreen && seen(b, boxes));
        if (full && !MUSIC_SITES.test(full.title ?? '')) {
          return { kind: 'video', box: full, fullscreen: true };
        }
        const shown = own.find(
          (b) =>
            !MUSIC_SITES.test(b.title ?? '') &&
            (isPlayer || VIDEO_SITES.test(b.title ?? '')) &&
            seen(b, boxes),
        );
        // Музыкальная вкладка в другом окне того же браузера: звучит, скорее всего, она.
        const musicTab = own.some((b) => MUSIC_SITES.test(b.title ?? ''));
        if (shown && !musicTab) return { kind: 'video', box: shown, fullscreen: false };
        if (musicTab) {
          music = true;
          this.musicApp = { exe, at: now };
        } else if (this.musicApp?.exe === exe && now - this.musicApp.at < MUSIC_MEMORY) {
          music = true;
        }
      } else if (MUSIC_PLAYERS.test(exe)) {
        music = true;
      }
    }
    if (!music && media.playing && media.kind === 'music' && apps.length > 0) music = true;
    return { kind: music ? 'music' : 'other' };
  }
}

/** Видно ли окно хотя бы в половине проверочных точек (его не закрыли другие окна). */
function seen(box: WindowBox, boxes: WindowBox[]): boolean {
  const above = boxes.slice(0, boxes.indexOf(box));
  const points: [number, number][] = [
    [0.5, 0.5],
    [0.25, 0.3],
    [0.75, 0.3],
    [0.25, 0.7],
    [0.75, 0.7],
  ];
  const open = points.filter(([fx, fy]) => {
    const x = box.x + box.width * fx;
    const y = box.y + box.height * fy;
    return !above.some((o) => x >= o.x && x <= o.x + o.width && y >= o.y && y <= o.y + o.height);
  });
  return open.length >= 3;
}
