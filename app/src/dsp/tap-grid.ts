import { MAX_BPM, MIN_BPM } from './tempo';

/** נקודה שבה הקישו: זמן של פעמה בסרטון, והמרחק בין פעמות סביבה, ואי-הוודאות בו. בשניות. */
export interface Anchor { at: number; period: number; error: number }

/** הפסקה ארוכה יותר בהקשות מתחילה סדרה חדשה */
export const TAP_GAP = 2;
const MIN_TAPS = 4;
/** סטייה, בפעמות, שמעליה סדרה חדשה לא נחשבת המשך של הקודמת */
const LINK = 0.3;

/**
 * פעמות לפי הקשות, בזמן של הסרטון. כל סדרת הקשות נותנת נקודת עיגון, ובין שתי נקודות
 * הקצב מחושב מהמרחק ביניהן. לכן הקשה נוספת בהמשך השיר מדייקת את כל מה שבאמצע,
 * וגם מאפשרת לעקוב אחרי שיר שהקצב שלו זז.
 */
export class TapGrid {
  private taps: number[] = [];
  private before: Anchor[] = [];

  private built: { from: Anchor[]; periods: number[] } | null = null;

  constructor(public anchors: Anchor[] = []) {}

  get empty(): boolean { return !this.anchors.length; }
  get count(): number { return this.taps.length; }

  /** הקשה בזמן נתון בסרטון. true כשיש מספיק הקשות כדי לקבוע קצב. */
  tap(at: number): boolean {
    const last = this.taps[this.taps.length - 1];
    if (last === undefined || at < last || at - last > TAP_GAP) {
      this.taps = [];
      this.before = this.anchors;
    }
    this.taps.push(at);
    const anchor = fit(this.taps);
    if (!anchor) return false;
    // נקודה ישנה באותו מקום מוחלפת בחדשה
    const from = this.taps[0] - 8 * anchor.period;
    const to = at + 8 * anchor.period;
    this.anchors = [...this.before.filter((a) => a.at < from || a.at > to), anchor].sort((a, b) => a.at - b.at);
    return true;
  }

  clear(): void {
    this.taps = [];
    this.before = [];
    this.anchors = [];
  }

  /** כשהקישו על ה"וגם" במקום על הפעמה */
  shiftHalf(): void {
    this.taps = [];
    this.anchors = this.anchors.map((a) => ({ ...a, at: a.at + this.segment(a.at).period / 2 }));
  }

  /** הפעמה הראשונה אחרי הזמן הנתון */
  next(time: number): number {
    const { at, period, end } = this.segment(time);
    const beat = at + (Math.floor((time - at) / period + 1e-6) + 1) * period;
    return beat > end - period / 2 ? end : beat;
  }

  bpm(time: number): number | null {
    return this.anchors.length ? 60 / this.segment(time).period : null;
  }

  private segment(time: number): { at: number; period: number; end: number } {
    if (this.built?.from !== this.anchors) this.built = { from: this.anchors, periods: periods(this.anchors) };
    const a = this.anchors;
    if (time < a[0].at - 1e-6) return { at: a[0].at, period: this.built.periods[0], end: a[0].at };
    let i = 0;
    while (i + 1 < a.length && a[i + 1].at <= time + 1e-6) i++;
    return { at: a[i].at, period: this.built.periods[i], end: a[i + 1]?.at ?? Infinity };
  }
}

/** המרחק בין פעמות אחרי כל נקודה. בין שתי נקודות שיושבות על אותו רצף הוא נמדד ביניהן. */
function periods(a: Anchor[]): number[] {
  const out: number[] = [];
  let known = a[0]; // ההערכה המדויקת ביותר עד כאן
  for (let i = 0; i < a.length; i++) {
    const b = a[i + 1];
    if (b) {
      const sure = known.error < b.error ? known : b;
      const beats = (b.at - a[i].at) / sure.period;
      const whole = Math.round(beats);
      if (Math.abs(known.period / b.period - 1) < 0.05 && whole >= 8 && Math.abs(beats - whole) <= LINK) {
        known = { at: b.at, period: (b.at - a[i].at) / whole, error: 0.015 / whole };
        out.push(known.period);
        continue;
      }
    }
    // בלי המשך מתאים נשארים בקצב הידוע, ובנקודה הבאה מתחילים מחדש
    out.push(known.period);
    if (b) known = b;
  }
  return out;
}

/** קו ישר דרך ההקשות. הקשה כפולה או חסרה לא מקלקלת אותו. */
function fit(taps: number[]): Anchor | null {
  if (taps.length < MIN_TAPS) return null;
  const gaps = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b);
  const typical = gaps[gaps.length >> 1];
  let points: [number, number][] = [[0, taps[0]]];
  for (let i = 1, k = 0; i < taps.length; i++) {
    const step = Math.round((taps[i] - points[points.length - 1][1]) / typical);
    if (step < 1) continue;
    k += step;
    points.push([k, taps[i]]);
  }
  let line = regress(points);
  const near = points.filter(([k, t]) => Math.abs(t - line.a - line.b * k) < 0.15 * line.b);
  if (near.length >= MIN_TAPS) { points = near; line = regress(points); }
  if (points.length < MIN_TAPS || !(60 / line.b >= MIN_BPM && 60 / line.b <= MAX_BPM)) return null;
  // רוב השירים מוקלטים ב-BPM שלם. מעגלים רק כשההקשות עצמן לא מדויקות מספיק כדי להבדיל.
  const bpm = 60 / line.b;
  const whole = Math.round(bpm);
  const period = Math.abs(bpm - whole) <= 2 * bpm * (line.error / line.b) ? 60 / whole : line.b;
  const middle = Math.round(line.k);
  return { at: line.a + line.b * line.k + (middle - line.k) * period, period, error: line.error };
}

function regress(points: [number, number][]): { a: number; b: number; k: number; error: number } {
  const n = points.length;
  const k = points.reduce((s, p) => s + p[0], 0) / n;
  const t = points.reduce((s, p) => s + p[1], 0) / n;
  let xx = 0;
  let xy = 0;
  for (const [x, y] of points) { xx += (x - k) ** 2; xy += (x - k) * (y - t); }
  const b = xy / xx;
  const a = t - b * k;
  const rest = points.reduce((s, [x, y]) => s + (y - a - b * x) ** 2, 0);
  return { a, b, k, error: Math.sqrt(Math.max(rest / Math.max(1, n - 2), 0.01 ** 2) / xx) };
}
