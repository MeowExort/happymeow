import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { MusicGate } from './gate';
import { PcmAnalyser } from './listener';
import { BeatClock } from './beat';

const RATE = 48000;

/** Прогоняет звук через разбор, как Ears: моменты, когда кот качал бы головой, мс. */
function groove(x: Float32Array, rate = RATE): number[] {
  const gate = new MusicGate();
  const clock = new BeatClock();
  let last: unknown = null;
  const a = new PcmAnalyser(() => {});
  const out: number[] = [];
  for (let o = 0; o + 1024 <= x.length; o += 1024) {
    const now = ((o + 1024) / rate) * 1000;
    a.push(rate, x.subarray(o, o + 1024), now);
    if (now - a.loudAt < 100) gate.loud(now);
    if (gate.silence(now)) {
      a.forget();
      clock.reset();
    }
    const t = a.tempo(now);
    if (t !== last) {
      last = t;
      if (a.level > 0.004) {
        clock.update(t, now);
        gate.tempo(t, now);
      }
    }
    if (gate.isMusic(now) && clock.state(now)) out.push(now);
  }
  return out;
}

const hz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/** Песня: мелодия, бас и ударные в 120 ударов в минуту. */
function song(seconds: number): Float32Array {
  const x = new Float32Array(Math.round(seconds * RATE));
  const tune = [67, 69, 71, 72, 71, 69, 67, 64];
  let rnd = 1;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
    const f = hz(tune[Math.floor(t * 2) % tune.length]!);
    let v = 0;
    for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * f * h * t) / h;
    x[i] =
      0.1 * v +
      0.05 * Math.sin(2 * Math.PI * hz(43) * t) +
      0.3 * ((rnd / 0x7fffffff) * 2 - 1) * Math.exp(-(t % 0.5) * 30);
  }
  return x;
}

/** Уведомление: несколько чистых затухающих тонов. */
function ping(tones: number[]): Float32Array {
  const x = new Float32Array(Math.round(RATE * (0.18 * tones.length + 0.9)));
  tones.forEach((m, k) => {
    for (let i = Math.round(k * 0.18 * RATE); i < x.length; i++) {
      const t = i / RATE - k * 0.18;
      x[i]! += 0.25 * Math.exp(-t * 6) * Math.sin(2 * Math.PI * hz(m) * t);
    }
  });
  return x;
}

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
const quiet = (s: number) => new Float32Array(Math.round(s * RATE));

describe('когда кот качает головой', () => {
  it('под музыку: начинает после 5 секунд и не бросает', () => {
    const s = groove(song(40));
    expect(s[0]!).toBeGreaterThan(5000);
    expect(s[0]!).toBeLessThan(12_000);
    expect(s[s.length - 1]!).toBeGreaterThan(39_000);
  });

  it('на уведомления не качает: ни в тишине, ни подряд, ни сразу после музыки', () => {
    const p = ping([76, 79, 84]);
    const twice = join(p, quiet(1), p, quiet(1), p, quiet(1), p, quiet(2));
    expect(groove(join(quiet(3), twice, quiet(5)))).toEqual([]);
    for (const gap of [1, 2, 3, 5, 8]) {
      const music = join(song(20), quiet(gap));
      expect(groove(join(music, twice)).length).toBe(groove(music).length);
    }
  });

  it('перестаёт, когда музыка кончилась', () => {
    const s = groove(join(song(20), quiet(10)));
    expect(s.length).toBeGreaterThan(0);
    expect(s[s.length - 1]!).toBeLessThan(21_000);
  });

  // Записи Windows есть только на Windows: на других системах проверка пропускается.
  const dir = 'C:/Windows/Media/';
  it.skipIf(!existsSync(dir))('на звуки уведомлений Windows не качает', () => {
    for (const f of [
      'Windows Notify Messaging.wav',
      'Windows Notify Email.wav',
      'Windows Notify System Generic.wav',
      'Windows Proximity Notification.wav',
      'notify.wav',
      'Windows Ding.wav',
    ]) {
      if (!existsSync(dir + f)) continue;
      const w = readWav(dir + f);
      const pad = new Float32Array(Math.round(1.2 * w.rate));
      expect(groove(join(pad, w.x, pad, w.x, pad, w.x, pad, w.x, pad), w.rate), f).toEqual([]);
    }
  });
});

function readWav(path: string): { x: Float32Array; rate: number } {
  const b = readFileSync(path);
  let rate = 0;
  let channels = 1;
  let data = b.subarray(0, 0);
  for (let o = 12; o + 8 <= b.length;) {
    const id = b.toString('latin1', o, o + 4);
    const n = b.readUInt32LE(o + 4);
    if (id === 'fmt ') {
      channels = b.readUInt16LE(o + 10);
      rate = b.readUInt32LE(o + 12);
    } else if (id === 'data') data = b.subarray(o + 8, o + 8 + n);
    o += 8 + n + (n & 1);
  }
  const x = new Float32Array(Math.floor(data.length / 2 / channels));
  for (let i = 0; i < x.length; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += data.readInt16LE((i * channels + c) * 2);
    x[i] = s / channels / 32768;
  }
  return { x, rate };
}
