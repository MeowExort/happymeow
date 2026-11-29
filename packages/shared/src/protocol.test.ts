import { describe, expect, it } from 'vitest';
import { HANDOVER_IDLE_MS, isCatSnapshot, isClientMessage, shouldHandOver } from './protocol';
import { normalizeSettings, DEFAULT_SETTINGS } from './settings';

describe('переход кота между компьютерами', () => {
  const now = 1_000_000;
  it('приходит, если кота нигде нет или его компьютер отключён', () => {
    expect(shouldHandOver({ deviceId: null, lastActiveAt: 0, online: false }, 'b', now)).toBe(true);
    expect(shouldHandOver({ deviceId: 'a', lastActiveAt: now, online: false }, 'b', now)).toBe(
      true,
    );
  });
  it('не мечется, пока на прежнем компьютере работают', () => {
    expect(
      shouldHandOver({ deviceId: 'a', lastActiveAt: now - 5000, online: true }, 'b', now),
    ).toBe(false);
    expect(
      shouldHandOver(
        { deviceId: 'a', lastActiveAt: now - HANDOVER_IDLE_MS, online: true },
        'b',
        now,
      ),
    ).toBe(true);
  });
  it('никуда не идёт, если уже на этом компьютере', () => {
    expect(shouldHandOver({ deviceId: 'a', lastActiveAt: 0, online: true }, 'a', now)).toBe(false);
  });
});

describe('проверка сообщений', () => {
  it('принимает правильные и отбрасывает мусор', () => {
    expect(isClientMessage({ type: 'active' })).toBe(true);
    expect(isClientMessage({ type: 'active', claim: true })).toBe(true);
    expect(isClientMessage({ type: 'active', claim: 'yes' })).toBe(false);
    expect(
      isClientMessage({ type: 'hello', device: { id: 'x', name: 'Mac', platform: 'macos' } }),
    ).toBe(true);
    expect(
      isClientMessage({ type: 'hello', device: { id: '', name: 'Mac', platform: 'macos' } }),
    ).toBe(false);
    expect(isClientMessage({ type: 'nope' })).toBe(false);
    expect(isClientMessage(null)).toBe(false);
    const cat = { pose: 'sleep', x: 0.3, facing: -1, sleptMs: 10, at: 1 };
    expect(isCatSnapshot(cat)).toBe(true);
    expect(isCatSnapshot({ ...cat, x: 2 })).toBe(false);
    expect(isCatSnapshot({ ...cat, pose: 'fly' })).toBe(false);
  });
});

describe('настройки', () => {
  it('чинит то, что лежит в хранилище', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ style: 'chibi', volume: 5, catHeight: 10, quiet: 'да' })).toEqual({
      ...DEFAULT_SETTINGS,
      style: 'chibi',
      volume: 1,
      catHeight: 80,
    });
  });
});
