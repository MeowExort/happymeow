import { describe, expect, it } from 'vitest';
import { Debounce, findVideo, seatFor, type MediaState } from './video';

const area = { floorY: 1040, topY: 0, minX: 0, maxX: 1920 };
const playing: MediaState = { playing: true, kind: null, app: 'Chrome' };

describe('просмотр видео', () => {
  it('ничего не играет — не смотрим', () => {
    const big = { id: '1', x: 0, y: 0, width: 1920, height: 1040 };
    expect(findVideo({ ...playing, playing: false }, [big], area)).toBeNull();
  });

  it('музыка не видео', () => {
    const big = { id: '1', x: 100, y: 100, width: 1500, height: 800 };
    expect(findVideo({ ...playing, app: 'Spotify.exe' }, [big], area)).toBeNull();
    expect(findVideo({ ...playing, kind: 'music' }, [big], area)).toBeNull();
  });

  it('видео на весь экран', () => {
    const full = { id: '1', x: 0, y: 0, width: 1920, height: 1080 };
    expect(findVideo(playing, [full], area)).toEqual({ kind: 'screen' });
  });

  it('большое окно с видео — садимся у его нижнего левого угла', () => {
    const box = { id: '1', x: 300, y: 100, width: 1200, height: 800 };
    const place = findVideo(playing, [box], area)!;
    expect(place.kind).toBe('window');
    const seat = seatFor(place, area, 60);
    expect(seat.face).toBe(1);
    expect(seat.x).toBeGreaterThan(300);
    expect(seat.x).toBeLessThan(500);
  });

  it('маленькое окно — только если система сказала, что это видео', () => {
    const box = { id: '1', x: 300, y: 100, width: 640, height: 400 };
    expect(findVideo(playing, [box], area)).toBeNull();
    expect(findVideo({ ...playing, kind: 'video' }, [box], area)?.kind).toBe('window');
  });

  it('решение с задержкой', () => {
    const d = new Debounce(3000, 6000);
    expect(d.update(true, 0)).toBe(false);
    expect(d.update(true, 3100)).toBe(true);
    expect(d.update(false, 4000)).toBe(true);
    expect(d.update(false, 10100)).toBe(false);
  });
});
