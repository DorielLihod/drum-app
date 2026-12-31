import { expect, it } from 'vitest';
import { VideoClock } from '../src/audio/video-clock';
import { TapGrid } from '../src/dsp/tap-grid';

/** רעש אנושי קבוע בין הרצות */
function noise(seed: number, sd: number): () => number {
  let s = seed;
  const u = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return (s + 0.5) / 2147483648; };
  return () => sd * Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}
const tapAlong = (g: TapGrid, beat: (k: number) => number, from: number, count: number, jitter = () => 0): void => {
  for (let k = from; k < from + count; k++) g.tap(beat(k) + jitter());
};
/** הסטייה הגדולה ביותר של הפעמות בין שני זמנים */
function worst(g: TapGrid, beat: (k: number) => number, from: number, to: number): number {
  let max = 0;
  for (let k = from; k <= to; k++) {
    const t = beat(k);
    const n = g.next(t - 0.2);
    max = Math.max(max, Math.abs(n - t));
  }
  return max;
}

it('הקשות מדויקות: הפעמות נמשכות לכל הסרטון, גם אחורה', () => {
  const beat = (k: number) => 0.37 + (k * 60) / 128;
  const g = new TapGrid();
  tapAlong(g, beat, 40, 8);
  expect(g.bpm(20)).toBeCloseTo(128, 6);
  expect(worst(g, beat, 0, 400)).toBeLessThan(1e-6);
});

it('16 הקשות אנושיות בשיר עם BPM שלם', () => {
  let ok = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const bpm = 80 + (seed % 60);
    const beat = (k: number) => 0.2 + (k * 60) / bpm;
    const g = new TapGrid();
    tapAlong(g, beat, 20, 16, noise(seed, 0.02));
    if (worst(g, beat, 0, 400) < 0.03) ok++;
  }
  expect(ok).toBeGreaterThan(75);
});

it('סדרה שנייה בהמשך מדייקת שיר שה-BPM שלו לא שלם', () => {
  let first = 0; let second = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const beat = (k: number) => 0.2 + (k * 60) / 95.63;
    const g = new TapGrid();
    const j = noise(seed, 0.02);
    tapAlong(g, beat, 8, 24, j);
    if (worst(g, beat, 8, 300) < 0.03) first++;
    tapAlong(g, beat, 70, 12, j);
    tapAlong(g, beat, 200, 12, j);
    if (worst(g, beat, 8, 300) < 0.03) second++;
  }
  expect(second).toBeGreaterThan(85);
});

it('הקשה כפולה והקשה חסרה לא מקלקלות', () => {
  const beat = (k: number) => 1 + k * 0.5;
  const g = new TapGrid();
  for (const t of [0, 1, 2, 3, 3.1, 4, 6, 7, 8]) g.tap(beat(t));
  expect(worst(g, beat, 0, 50)).toBeLessThan(0.02);
});

it('סדרה שלא מסכימה עם הקודמת קובעת מהמקום שלה והלאה', () => {
  const g = new TapGrid();
  tapAlong(g, (k) => k * 0.5, 0, 8);
  tapAlong(g, (k) => 30.2 + k * 0.4, 0, 8);
  expect(g.bpm(5)).toBeCloseTo(120, 3);
  expect(g.bpm(60)).toBeCloseTo(150, 3);
  let last = 0;
  for (let t = g.next(0); t < 60; t = g.next(t)) { expect(t - last).toBeGreaterThan(0.19); last = t; }
});

it('הקשה מחדש באותו מקום מחליפה, והזזה בחצי ומחיקה', () => {
  const g = new TapGrid();
  tapAlong(g, (k) => k * 0.5, 10, 8);
  tapAlong(g, (k) => 0.1 + k * 0.5, 10, 8);
  expect(g.anchors.length).toBe(1);
  expect(g.next(20.05)).toBeCloseTo(20.1);
  g.shiftHalf();
  expect(g.next(20.11)).toBeCloseTo(20.35);
  g.clear();
  expect(g.bpm(0)).toBeNull();
});

it('שעון הסרטון: רעש בדיווח, מעבר, ומהירות', () => {
  const c = new VideoClock();
  const j = noise(3, 0.012);
  for (let t = 0; t < 6; t += 0.04) c.add(100 + t, 7 + t + j(), 1);
  expect(c.at(106)).toBeCloseTo(13, 1);
  expect(Math.abs(c.at(106) - 13)).toBeLessThan(0.005);
  const v = c.version;
  c.add(106, 13.4, 1); // דיווח חריג בודד
  expect(c.version).toBe(v);
  for (let t = 0; t < 1; t += 0.04) c.add(106.1 + t, 60 + t, 1);
  expect(c.version).toBe(v + 1);
  expect(c.at(107.1)).toBeCloseTo(61, 2);
  for (let t = 0; t < 1; t += 0.04) c.add(108 + t, 70 + t * 0.75, 0.75);
  expect(c.at(109)).toBeCloseTo(70.75, 2);
  expect(c.when(70.75)).toBeCloseTo(109, 2);
});
