import { describe, expect, it } from 'vitest';
import { ChordTracker, chordTones, pickTone } from './harmony';

const salience = (tones: number[]) =>
  Array.from({ length: 12 }, (_, i) => (tones.includes(i) ? 2 : 1));

describe('аккорд', () => {
  it('узнаёт трезвучие и переходит на новое', () => {
    const t = new ChordTracker();
    for (let i = 0; i < 100; i++) t.push(salience([0, 4, 7]));
    expect(t.current()).toEqual({ root: 0, minor: false });
    for (let i = 0; i < 100; i++) t.push(salience([9, 0, 4]));
    expect(t.current()).toEqual({ root: 9, minor: true });
  });

  it('в тишине и в начале молчит', () => {
    const t = new ChordTracker();
    t.push(null);
    t.push(salience([0, 4, 7]));
    expect(t.current()).toBeNull();
  });

  it('поёт только ноты аккорда и не твердит одну', () => {
    const chord = { root: 5, minor: true };
    const sung: number[] = [];
    for (let i = 0; i < 200; i++) sung.push(pickTone(chord, () => 1, sung));
    expect(sung.every((n) => chordTones(chord).includes(n))).toBe(true);
    for (let i = 2; i < sung.length; i++) {
      expect(sung[i] === sung[i - 1] && sung[i] === sung[i - 2]).toBe(false);
    }
  });
});
