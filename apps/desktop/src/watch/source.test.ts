import { describe, expect, it } from 'vitest';
import { SourceWatcher } from './source';
import type { WindowBox } from '../cat/world';
import type { MediaState } from './video';

const none: MediaState = { playing: false, kind: null, app: '' };
const win = (exe: string, title: string, over: Partial<WindowBox> = {}): WindowBox => ({
  id: title,
  x: 0,
  y: 0,
  width: 1900,
  height: 1000,
  exe,
  title,
  fullscreen: false,
  ...over,
});
const kind = (sounding: string[] | null, boxes: WindowBox[]) =>
  new SourceWatcher().update(sounding, boxes, none, 0)?.kind ?? null;

describe('что звучит', () => {
  it('сериал в браузере — видео, хоть на весь экран, хоть в окне', () => {
    expect(kind(['browser.exe'], [win('browser.exe', 'Вкладка', { fullscreen: true })])).toBe(
      'video',
    );
    expect(kind(['browser.exe'], [win('browser.exe', 'Сериал, 1 сезон 2 серия')])).toBe('video');
  });

  it('музыкальный сайт — музыка, и остаётся ею, когда вкладку сменили', () => {
    const w = new SourceWatcher();
    const music = [win('browser.exe', 'Яндекс Музыка — собираем музыку')];
    expect(w.update(['browser.exe'], music, none, 0)?.kind).toBe('music');
    const other = [win('browser.exe', 'Почта')];
    expect(w.update(['browser.exe'], other, none, 60_000)?.kind).toBe('music');
    // Звук пропал и появился снова на той же вкладке: уже неясно что.
    w.update([], other, none, 70_000);
    expect(w.update(['browser.exe'], other, none, 80_000)?.kind).toBe('other');
  });

  it('мессенджеры, игры и неизвестные сайты — не музыка и не видео', () => {
    expect(kind(['telegram.exe'], [win('telegram.exe', 'Сериал')])).toBe('other');
    expect(kind(['game.exe'], [win('game.exe', 'Game', { fullscreen: true })])).toBe('other');
    expect(kind(['browser.exe'], [win('browser.exe', 'Почта')])).toBe('other');
  });

  it('закрытое другими окнами видео не смотрит', () => {
    const boxes = [win('rider64.exe', 'code'), win('browser.exe', 'YouTube')];
    expect(kind(['browser.exe'], boxes)).toBe('other');
  });

  it('YouTube Music — музыка, хотя в названии есть YouTube', () => {
    expect(kind(['chrome.exe'], [win('chrome.exe', 'Song - YouTube Music')])).toBe('music');
  });

  it('если система не сообщает, кто звучит, не судим', () => {
    expect(kind(null, [])).toBeNull();
  });
});
