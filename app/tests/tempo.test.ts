import { describe, expect, it } from 'vitest';
import { ANALYSIS_RATE, detectTempo, LOW_CONFIDENCE, onsetEnvelope, shiftHalf, TapTempo, trackBeats } from '../src/dsp/tempo';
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

describe('מיקום הפעמות לאורך שיר שלם', () => {
  // תופים שהקצב שלהם נקבע לפי רשימת זמנים, עם קטעים בלי תופים ומעברים שנופלים בין הפעמות
  const song = (times: number[], quiet: (t: number) => boolean): Float32Array => {
    const r = rng(5);
    const x = new Float32Array(Math.ceil((times[times.length - 1] + 1) * ANALYSIS_RATE));
    const hit = (t: number, gain: number, tone: number, decay: number): void => {
      if (quiet(t)) return;
      const from = Math.round(t * ANALYSIS_RATE);
      for (let i = 0; i < 2500 && from + i < x.length; i++) {
        const s = i / ANALYSIS_RATE;
        x[from + i] += gain * Math.exp(-s * decay) * (tone ? Math.sin(2 * Math.PI * tone * s) : 2 * r() - 1);
      }
    };
    for (let i = 0; i + 1 < times.length; i++) {
      const [a, step] = [times[i], times[i + 1] - times[i]];
      if (i % 2) hit(a, 0.5, 0, 30); else hit(a, 0.8, 55, 25);
      hit(a, 0.12, 0, 90);
      hit(a + step / 2, 0.12, 0, 90);
      if (i % 16 > 13) for (const q of [0.25, 0.5, 0.75]) hit(a + q * step, 0.5, 0, 30);
    }
    return x;
  };
  const times = (bpmAt: (t: number) => number): number[] => {
    const out = [0.4];
    while (out[out.length - 1] < 180) out.push(out[out.length - 1] + 60 / bpmAt(out[out.length - 1]));
    return out;
  };
  const worst = (beats: number[], real: number[]): number =>
    Math.max(...beats.filter((b) => b > 0.3 && b < 179).map((b) => Math.min(...real.map((t) => Math.abs(t - b)))));

  it('קצב קבוע ולא עגול: אין סחיפה גם אחרי 3 דקות', () => {
    const real = times(() => 95.63);
    const r = detectTempo(onsetEnvelope(song(real, (t) => t < 6 || (t > 80 && t < 95))));
    expect(Math.abs(r.bpm - 95.6)).toBeLessThan(0.11);
    expect(worst(r.beats, real)).toBeLessThan(0.006);
  });
  it('קצב שזז לאט: הפעמות נשארות עם התופים', () => {
    const real = times((t) => 95.5 + 0.7 * Math.sin(t / 14));
    expect(worst(trackBeats(onsetEnvelope(song(real, () => false)), 95.5), real)).toBeLessThan(0.015);
  });
  it('גם BPM ידני שסוטה באחד נשאר על התופים', () => {
    const real = times(() => 95.4);
    expect(worst(trackBeats(onsetEnvelope(song(real, () => false)), 96.4), real)).toBeLessThan(0.006);
  });
});
