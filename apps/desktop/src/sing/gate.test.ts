import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { MusicGate, Phrases, SYLLABLE_MS } from './gate';
import { PcmAnalyser } from './listener';
import { BeatClock } from './beat';

const RATE = 48000;

/** Прогоняет звук через разбор и певческие правила, как Singer, и считает слоги. */
function sing(x: Float32Array, rate = RATE) {
  const gate = new MusicGate();
  const clock = new BeatClock();
  const phrases = new Phrases(() => 0.5);
  let heard = false;
  let last: unknown = null;
  const a = new PcmAnalyser(
    () => {},
    (e) => (heard = e.kind === 'note'),
  );
  const syllables: { at: number; length: number }[] = [];
  for (let o = 0; o + 1024 <= x.length; o += 1024) {
    const now = ((o + 1024) / rate) * 1000;
    a.push(rate, x.subarray(o, o + 1024), now);
    if (now - a.loudAt < 100) gate.loud(now);
    if (gate.silence(now)) {
      a.forget();
      clock.reset();
      phrases.reset();
      heard = false;
    }
    const t = a.tempo(now);
    if (t !== last) {
      last = t;
      if (a.level > 0.004) {
        clock.update(t, now);
        gate.tempo(t, now);
      }
    }
    const beat = clock.state(now);
    if (!beat || !heard || !gate.isMusic(now)) continue;
    const length = phrases.next(beat.position, beat.periodMs, now);
    if (length !== null) syllables.push({ at: now, length });
  }
  return syllables;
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

describe('когда кот поёт', () => {
  it('под музыку: начинает после 5 секунд, короткими слогами с паузами', () => {
    const s = sing(song(60));
    expect(s.length).toBeGreaterThan(15);
    expect(s[0]!.at).toBeGreaterThan(5000);
    const total = s.reduce((sum, x) => sum + x.length, 0);
    expect(total / 60000).toBeLessThan(1 / 3);
    for (const x of s) {
      expect(x.length).toBeGreaterThanOrEqual(SYLLABLE_MS[0]);
      expect(x.length).toBeLessThanOrEqual(SYLLABLE_MS[1]);
    }
    const gaps = s.slice(1).map((x, i) => x.at - s[i]!.at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(500);
    expect(Math.max(...gaps)).toBeGreaterThan(1500);
  });

  it('на уведомления не поёт: ни в тишине, ни подряд, ни сразу после музыки', () => {
    const p = ping([76, 79, 84]);
    const twice = join(p, quiet(1), p, quiet(1), p, quiet(1), p, quiet(2));
    expect(sing(join(quiet(3), twice, quiet(5)))).toEqual([]);
    for (const gap of [1, 2, 3, 5, 8]) {
      const music = join(song(20), quiet(gap));
      const before = sing(music).length;
      expect(sing(join(music, twice)).length).toBe(before);
    }
  });

  it('замолкает, когда музыка кончилась', () => {
    const s = sing(join(song(20), quiet(10)));
    expect(s.length).toBeGreaterThan(0);
    expect(s[s.length - 1]!.at).toBeLessThan(20_800);
  });

  it('фразы: пение не больше трети времени при любом темпе и везении', () => {
    for (const period of [333, 500, 600, 857]) {
      for (const luck of [0, 0.5, 0.99]) {
        const ph = new Phrases(() => luck);
        let sung = 0;
        for (let t = 0; t < 120_000; t += 30) sung += ph.next(t / period, period, t) ?? 0;
        expect(sung / 120_000).toBeLessThan(0.36);
      }
    }
  });

  // Записи Windows есть только на Windows: на других системах проверка пропускается.
  const dir = 'C:/Windows/Media/';
  it.skipIf(!existsSync(dir))('на звуки уведомлений Windows не поёт', () => {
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
      expect(sing(join(pad, w.x, pad, w.x, pad, w.x, pad, w.x, pad), w.rate), f).toEqual([]);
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
