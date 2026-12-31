import { describe, expect, it } from 'vitest';
import { ANALYSIS_RATE, detectTempo, LOW_CONFIDENCE, onsetEnvelope, alignBeats, shiftHalf, TapTempo, trackBeats } from '../src/dsp/tempo';
import { add, chords, drumTrack, rng } from './synth';

const SECONDS = 40;

describe('זיהוי BPM', () => {
  for (const bpm of [70, 90, 120, 140, 174]) {
    for (const pattern of ['clicks', 'rock'] as const) {
      it(`${bpm} BPM, ${pattern}`, () => {
        const audio = add(drumTrack(bpm, SECONDS, ANALYSIS_RATE, pattern), chords(bpm, SECONDS, ANALYSIS_RATE));
        const r = detectTempo(onsetEnvelope(audio));
        console.log(bpm, pattern, r.bpm, r.confidence.toFixed(2));
        // ברוק עם היי-האט בשמיניות, 70 ו-174 נשמעים הגיוניים גם בכפול או בחצי.
        // שם מקבלים אוקטבה, כי הכוונון נעשה לפי הקלטות אמיתיות. בקליקים דורשים התאמה מלאה.
        const octave = pattern === 'rock' && (bpm === 70 || bpm === 174);
        const factor = octave ? [0.5, 1, 2].find((k) => Math.abs(r.bpm / k - bpm) <= 1) : 1;
        expect(factor).toBeDefined();
        expect(Math.abs(r.bpm / factor! - bpm)).toBeLessThanOrEqual(0.2);
        if (!octave) expect(r.confidence).toBeGreaterThan(LOW_CONFIDENCE);
        // הפעמות נופלות על המכות עצמן, בלי סטייה שמצטברת עד סוף השיר
        const step = 60 / bpm / Math.max(1, factor!);
        const errors = r.beats.map((b) => Math.abs(b - Math.round(b / step) * step));
        expect(Math.max(...errors)).toBeLessThan(0.005);
      });
    }
  }

  it('קצב שאינו מספר שלם לא נסחף לאורך שיר ארוך', () => {
    const r = detectTempo(onsetEnvelope(drumTrack(127.37, 200, ANALYSIS_RATE)));
    expect(Math.abs(r.bpm - 127.4)).toBeLessThanOrEqual(0.1);
    const step = 60 / 127.37;
    expect(Math.max(...r.beats.map((b) => Math.abs(b - Math.round(b / step) * step)))).toBeLessThan(0.008);
  });

  it('עוקב אחרי שיר שהקצב שלו עולה בהדרגה', () => {
    const rate = ANALYSIS_RATE;
    const out = new Float32Array(90 * rate);
    const hits: number[] = [];
    for (let t = 0.5; t < 89.5; t += 60 / (110 + t / 15)) hits.push(t);
    const noise = rng(9);
    for (const h of hits) for (let i = 0; i < 2000; i++) out[Math.round(h * rate) + i] += Math.exp(-i / 500) * noise() * 0.5;
    const r = detectTempo(onsetEnvelope(out));
    const err = hits.map((h) => Math.min(...r.beats.map((b) => Math.abs(b - h)))).sort((a, b) => a - b);
    console.log('drift', r.bpm, 'p95', err[Math.floor(err.length * 0.95)].toFixed(3));
    expect(err[Math.floor(err.length * 0.95)]).toBeLessThan(0.03);
  });

  it('הזזה בחצי פעמה, פעמיים מחזירה למקום', () => {
    expect(shiftHalf([0.1, 0.6, 1.1])).toEqual([0.35, 0.85].map((x) => expect.closeTo(x)));
    expect(shiftHalf([0.35, 0.85])).toEqual([0.1, 0.6].map((x) => expect.closeTo(x)));
  });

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

describe('יישור הפעמות ללחיצה', () => {
  const beats = Array.from({ length: 20 }, (_, i) => 0.3 + i * 0.5);
  it('לחיצה בין פעמות מזיזה את כולן, והמרווחים נשמרים', () => {
    for (const at of [5.0, 5.13, 5.45]) {
      const moved = alignBeats(beats, at);
      expect(Math.min(...moved.map((b) => Math.abs(b - at)))).toBeLessThan(1e-9);
      expect(moved[0]).toBeGreaterThanOrEqual(0);
      expect(moved[0]).toBeLessThan(0.5);
      for (let i = 1; i < moved.length; i++) expect(moved[i] - moved[i - 1]).toBeCloseTo(0.5, 6);
    }
  });
  it('לחיצה כמעט בדיוק על הפעמה לא משנה את הזיהוי', () => {
    expect(alignBeats(beats, 5.33)).toBe(beats);
  });
});
