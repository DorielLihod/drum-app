import { expect, it } from 'vitest';
import { makeClick } from '../src/audio/player-core';
import { BeatList } from '../src/dsp/beat-list';
import { roundTrip } from '../src/dsp/round-trip';
import { ANALYSIS_RATE, ENV_RATE, onsetEnvelope, OnsetStream } from '../src/dsp/tempo';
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
