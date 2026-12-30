import { describe, expect, it } from 'vitest';
import { ANALYSIS_RATE, detectTempo, LOW_CONFIDENCE, onsetEnvelope, TapTempo, trackBeats } from '../src/dsp/tempo';
import { add, chords, drumTrack, rng } from './synth';

const SECONDS = 40;

describe('זיהוי BPM', () => {
  for (const bpm of [70, 90, 120, 140, 174]) {
    for (const pattern of ['clicks', 'rock'] as const) {
      it(`${bpm} BPM, ${pattern}`, () => {
        const audio = add(drumTrack(bpm, SECONDS, ANALYSIS_RATE, pattern), chords(bpm, SECONDS, ANALYSIS_RATE));
        const r = detectTempo(onsetEnvelope(audio));
        console.log(bpm, pattern, r.bpm, r.confidence.toFixed(2));
        expect(Math.abs(r.bpm - bpm)).toBeLessThanOrEqual(1);
        expect(r.confidence).toBeGreaterThan(LOW_CONFIDENCE);
        // הפעמות נופלות על המכות עצמן
        const step = 60 / bpm;
        const errors = r.beats.slice(2, -2).map((b) => Math.abs(b - Math.round(b / step) * step));
        expect(Math.max(...errors)).toBeLessThan(0.03);
      });
    }
  }

  it('רעש ושקט מסומנים בביטחון נמוך', () => {
    const noise = rng(5);
    const n = Float32Array.from({ length: SECONDS * ANALYSIS_RATE }, () => noise() * 0.3);
    const c = detectTempo(onsetEnvelope(n)).confidence;
    console.log('noise', c.toFixed(2));
    expect(c).toBeLessThan(LOW_CONFIDENCE);
    expect(detectTempo(onsetEnvelope(new Float32Array(SECONDS * ANALYSIS_RATE))).confidence).toBe(0);
  });

  it('מעקב פעמות בקצב כפול וחצי', () => {
    const env = onsetEnvelope(drumTrack(100, SECONDS, ANALYSIS_RATE));
    expect(Math.abs(trackBeats(env, 200).length - SECONDS / 0.3)).toBeLessThanOrEqual(3);
    expect(Math.abs(trackBeats(env, 50).length - SECONDS / 1.2)).toBeLessThanOrEqual(3);
  });
});

describe('Tap Tempo', () => {
  it('ממצע הקשות ומתחיל מחדש אחרי הפסקה', () => {
    const t = new TapTempo();
    expect([0, 500, 1000].map((x) => t.tap(x))).toEqual([null, null, null]);
    expect(t.tap(1500)).toBe(120);
    expect(t.tap(9000)).toBeNull();
  });
  it('מתעלם מהקשה אחת שהוחמצה', () => {
    const t = new TapTempo();
    let last: number | null = null;
    for (const x of [0, 500, 1000, 1500, 2500, 3000, 3500]) last = t.tap(x);
    expect(last).toBe(120);
  });
});
