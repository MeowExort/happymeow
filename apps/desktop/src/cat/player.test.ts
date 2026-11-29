import { describe, expect, it } from 'vitest';
import { Player } from './player';

describe('проигрыватель кадров', () => {
  it('играет один раз и сообщает о конце', () => {
    const p = new Player();
    p.play('groom', 0);
    expect(p.frame(0, 60, 12)).toEqual({ index: 0, done: false });
    expect(p.frame(2500, 60, 12)).toEqual({ index: 30, done: false });
    expect(p.frame(4990, 60, 12).index).toBe(59);
    expect(p.frame(5000, 60, 12).done).toBe(true);
  });

  it('играет задом наперёд', () => {
    const p = new Player();
    p.play('get_up', 1000, { reverse: true });
    expect(p.frame(1000, 60, 12).index).toBe(59);
    expect(p.frame(5900, 60, 12).index).toBe(1);
  });

  it('крутит по кругу заданное время', () => {
    const p = new Player();
    p.play('sleep', 0, { durationMs: 12_000 });
    expect(p.frame(5000, 60, 12)).toEqual({ index: 0, done: false });
    expect(p.frame(12_000, 60, 12).done).toBe(true);
  });

  it('держит последний кадр', () => {
    const p = new Player();
    p.play('lie_down', 0, { hold: true, durationMs: 1000 });
    expect(p.frame(10, 60, 12)).toEqual({ index: 59, done: false });
    expect(p.frame(1000, 60, 12).done).toBe(true);
  });
});
