import { expect, it } from 'vitest';
import { makeClick } from '../src/audio/player-core';
import { BeatList } from '../src/dsp/beat-list';
import { Heard } from '../src/dsp/heard';
import { roundTrip } from '../src/dsp/round-trip';
import { ANALYSIS_RATE, detectTempo, ENV_RATE, onsetEnvelope, OnsetStream } from '../src/dsp/tempo';
import { drumTrack, rng } from './synth';

it('חישוב בזמן אמת זהה לחישוב על השיר השלם', () => {
  const x = drumTrack(110, 6, ANALYSIS_RATE);
  const whole = onsetEnvelope(x);
  const stream = new OnsetStream();
  const got: [number, number][] = [];
  for (let i = 0; i < x.length; i += 1000) stream.push(x.subarray(i, i + 1000), (at, v) => got.push([(at / ANALYSIS_RATE) * ENV_RATE, v]));
  expect(got.length).toBeGreaterThan(500);
  for (const [at, v] of got) expect(v).toBeCloseTo(whole[Math.round(at)], 4);
});

const at = [6615, 14332, 24696, 33075, 44320];
const shape = makeClick(ANALYSIS_RATE);
function heard(lag: number, level: number, noise: number): Float32Array {
  const r = rng(5);
  const x = Float32Array.from({ length: 60000 }, () => noise * (2 * r() - 1));
  for (const a of at) for (let i = 0; i < shape.length; i++) {
    x[a + lag + i] += level * shape[i];
    x[a + lag + 90 + i] += 0.6 * level * shape[i]; // הד מהשולחן
  }
  return x;
}
it('השהיית הרמקול והמיקרופון נמדדת גם עם רעש והד', () => {
  for (const lag of [300, 2000, 6000]) expect(Math.abs(roundTrip(heard(lag, 0.1, 0.02), at, shape, ANALYSIS_RATE)! - lag)).toBeLessThan(0.004 * ANALYSIS_RATE);
});
it('כשהנקישות לא נשמעות אין מדידה', () => {
  expect(roundTrip(heard(2000, 0, 0.02), at, shape, ANALYSIS_RATE)).toBeNull();
  expect(roundTrip(new Float32Array(60000), at, shape, ANALYSIS_RATE)).toBeNull();
});

it('פעמות שזוהו נמשכות לפני ואחרי מה שנשמע', () => {
  const b = new BeatList(Array.from({ length: 40 }, (_, i) => 20 + i * 0.6));
  expect(b.next(21)).toBeCloseTo(21.2);
  expect(b.next(100.1)).toBeCloseTo(100.4);
  expect(b.next(2.1)).toBeCloseTo(2.6);
  for (let t = b.next(0), last = t; t < 80; last = t, t = b.next(t)) if (t !== last) expect(t - last).toBeCloseTo(0.6, 5);
  b.double();
  expect(b.bpm).toBeCloseTo(200);
  b.halve();
  expect(b.bpm).toBeCloseTo(100);
  b.shiftHalf();
  expect(b.next(21)).toBeCloseTo(21.5);
});

it('מה שנשמע בכמה חלקים, גם אחרי שמירה, מצטרף לשיר אחד', () => {
  const x = drumTrack(97, 60, ANALYSIS_RATE);
  const env = onsetEnvelope(x);
  const listen = (h: Heard, from: number, to: number, shift: number): void => {
    for (let i = Math.ceil(from * ENV_RATE); i < to * ENV_RATE; i++) h.add((i + shift) / ENV_RATE, env[i]);
  };
  let h = new Heard();
  expect(h.missing(60)).toBe(0);
  listen(h, 0, 20, 0.3);
  expect(h.missing(60)).toBeCloseTo(20, 0);
  h = Heard.unpack(h.pack());
  expect(h.seconds).toBeCloseTo(20, 0);
  listen(h, 40, 60, 0.7);
  expect(h.missing(60)).toBeCloseTo(20, 0);
  listen(h, 19, 41, 0);
  expect(h.missing(60)).toBeNull();
  const { first, env: joined } = h.envelope();
  const beats = detectTempo(joined).beats.map((b) => b + first);
  for (const b of beats.slice(2, -2)) {
    const k = (b * 97) / 60;
    expect(Math.abs(k - Math.round(k)) * (60 / 97)).toBeLessThan(0.015);
  }
});

it('אחרי האזנה קצרה ממשיכים ב-BPM שלם רק כשהוא בטווח הטעות', () => {
  const line = (bpm: number, n: number) => new BeatList(Array.from({ length: n }, (_, i) => 1 + (i * 60) / bpm));
  expect((60 / 96) * 300 + 1 - line(96.05, 24).next(1 + (60 / 96) * 299.5)).toBeCloseTo(0, 1);
  const real = line(95.63, 60);
  expect(real.next(1 + (60 / 95.63) * 299.5)).toBeCloseTo(1 + (60 / 95.63) * 300, 3);
});

it('הפעמות לא בורחות גם כשהקצב זז באחוזים בודדים לאורך השיר', () => {
  const beats: number[] = [];
  for (let t = 0.5; t < 120; t += 60 / (100 + 4 * Math.sin((2 * Math.PI * t) / 60))) beats.push(t);
  const x = new Float32Array(120 * ANALYSIS_RATE);
  const noise = rng(3);
  for (const b of beats) for (let i = 0; i < 1500; i++) x[Math.round(b * ANALYSIS_RATE) + i] += 0.5 * Math.exp(-i / 300) * noise();
  const found = new BeatList(detectTempo(onsetEnvelope(x)).beats);
  for (const b of beats.slice(2, -3)) expect(Math.abs(found.next(b - 0.25) - b)).toBeLessThan(0.03);
});
