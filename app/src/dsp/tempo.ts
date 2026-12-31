import { FFT } from './fft';

export const ANALYSIS_RATE = 22050;
const N = 1024;
const HOP = 256;
export const ENV_RATE = ANALYSIS_RATE / HOP;
export const MIN_BPM = 40;
export const MAX_BPM = 260;
const SEARCH_MIN = 55;
const SEARCH_MAX = 210;

export interface TempoResult {
  bpm: number;
  /** 0 עד 1 */
  confidence: number;
  /** מיקומי הפעמות בשניות */
  beats: number[];
}

/**
 * משקל החזרתיות במרחק של כך וכך פעמות. תיבה שלמה (4) ושתי תיבות (8) הן הסימן
 * החזק ביותר, והן מונעות בלבול עם קצב של 4/3 שנפוץ בגרוב עם סינקופות.
 * כויל על הקלטות של מתופפים מתוך Groove MIDI Dataset.
 */
const METRE: [beats: number, weight: number][] = [[0.25, 0.3], [0.5, 0.5], [1, 1], [2, 1], [4, 1.5], [8, 1]];

export const LOW_CONFIDENCE = 0.5;

/** עוצמת ההתקפות לאורך הזמן: כמה אנרגיה חדשה הופיעה בכל פריים. */
export function onsetEnvelope(mono: Float32Array): Float32Array<ArrayBuffer> {
  const fft = new FFT(N);
  const window = new Float32Array(N);
  for (let i = 0; i < N; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const frames = Math.max(1, Math.ceil(mono.length / HOP));
  const env = new Float32Array(frames);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  let prev = new Float32Array(N / 2);
  let cur = new Float32Array(N / 2);
  // רצועות ברוחב לוגריתמי עם משקל שווה. בלי זה ההיי-האט, שמתפרס על רוב
  // התדרים, מכריע את הבס והסנר ומושך את הזיהוי לכפל הקצב.
  const edges = [1, 5, 10, 20, 40, 90, 200, N / 2];
  for (let f = 0; f < frames; f++) {
    const start = f * HOP - N / 2; // הפריים ממורכז סביב הזמן שלו
    for (let i = 0; i < N; i++) {
      const p = start + i;
      re[i] = p >= 0 && p < mono.length ? mono[p] * window[i] : 0;
      im[i] = 0;
    }
    fft.forward(re, im);
    let flux = 0;
    for (let b = 0; b + 1 < edges.length; b++) {
      let sum = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) {
        cur[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));
        const d = cur[k] - prev[k];
        if (d > 0) sum += d;
      }
      flux += sum / (edges[b + 1] - edges[b]);
    }
    env[f] = f === 0 ? 0 : flux;
    [prev, cur] = [cur, prev];
  }
  return env;
}

/** מסיר ממוצע מקומי ומנרמל, כדי שקטעים שקטים וחזקים ישפיעו באופן דומה. */
function normalise(env: Float32Array): Float32Array {
  const n = env.length;
  const half = Math.round(ENV_RATE / 2);
  const sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i] + env[i];
  const out = new Float32Array(n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    out[i] = Math.max(0, env[i] - (sum[b] - sum[a]) / (b - a));
    sq += out[i] * out[i];
  }
  const std = Math.sqrt(sq / n) || 1;
  for (let i = 0; i < n; i++) out[i] /= std;
  return out;
}

/** מעקב פעמות בתכנות דינמי (Ellis 2007) סביב קצב נתון. */
export function trackBeats(envelope: Float32Array, bpm: number): number[] {
  const env = normalise(envelope);
  const n = env.length;
  const period = (60 * ENV_RATE) / bpm;
  // החלקה קלה סובלת פעמות שלא נופלות בדיוק על אותו פריים
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    sm[i] = 0.25 * (env[i - 1] ?? 0) + 0.5 * env[i] + 0.25 * (env[i + 1] ?? 0);
  }
  const lo = Math.max(1, Math.round(period * 0.6));
  const hi = Math.round(period * 1.6);
  const penalty = new Float32Array(hi + 1);
  for (let d = lo; d <= hi; d++) penalty[d] = -100 * Math.log(d / period) ** 2;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let d = lo; d <= hi && d <= i; d++) {
      const s = score[i - d] + penalty[d];
      if (s > best) { best = s; back[i] = i - d; }
    }
    score[i] = sm[i] + best;
  }
  let end = Math.max(0, n - Math.ceil(period));
  for (let i = end; i < n; i++) if (score[i] > score[end]) end = i;
  const idx: number[] = [];
  for (let i = end; i >= 0; i = back[i]) idx.push(i);
  idx.reverse();
  // דיוק מתחת לפריים באינטרפולציה פרבולית
  const beats = idx.map((i) => {
    const a = sm[i - 1] ?? 0;
    const b = sm[i];
    const c = sm[i + 1] ?? 0;
    const den = a - 2 * b + c;
    const shift = b >= a && b >= c && den < 0 ? (0.5 * (a - c)) / den : 0;
    return (i + shift) / ENV_RATE;
  });
  const steady = straighten(beats, 60 / bpm);
  // השלמת פעמות בפתיחה שקטה ובסיום
  const step = steady.length > 1 ? (steady[steady.length - 1] - steady[0]) / (steady.length - 1) : 60 / bpm;
  while (steady.length && steady[0] - step >= 0) steady.unshift(steady[0] - step);
  while (steady.length && steady[steady.length - 1] + step < n / ENV_RATE) steady.push(steady[steady.length - 1] + step);
  return steady;
}

/** שטף ספקטרלי מגיע לשיא מעט לפני ההתקפה עצמה */
const ONSET_BIAS = 0.0065;

/**
 * הפעמות הגולמיות קופצות בעשרות אלפיות שנייה, וזה נשמע רע במטרונום.
 * שיר בקצב קבוע מקבל רשת ישרה לגמרי, ושיר שהקצב שלו זז מקבל ממוצע מקומי.
 */
function straighten(raw: number[], period: number): number[] {
  const n = raw.length;
  if (n < 8) return raw.map((t) => t + ONSET_BIAS);
  // מספר הפעמה לפי הזמן שעבר, כדי שפעמה שדולגה לא תזיז את כל השאר
  const index = [0];
  for (let i = 1; i < n; i++) index.push(index[i - 1] + Math.max(1, Math.round((raw[i] - raw[i - 1]) / period)));
  const whole = fitLine(index, raw, 0, n);
  const total = index[n - 1] + 1;
  if (whole.error < 0.03) return Array.from({ length: total }, (_, i) => whole.at(i) + ONSET_BIAS);
  const out: number[] = [];
  for (let i = 0, k = 0; i < total; i++) {
    while (k < n - 1 && index[k] < i) k++;
    const from = Math.max(0, Math.min(n - 17, k - 8));
    out.push(fitLine(index, raw, from, Math.min(n, from + 17)).at(i) + ONSET_BIAS);
  }
  return out;
}

/** קו ישר דרך הנקודות, עם התעלמות מחריגות. error הוא הסטייה החציונית. */
function fitLine(x: number[], y: number[], from: number, to: number): { at: (i: number) => number; error: number } {
  let keep = Array.from({ length: to - from }, (_, i) => from + i);
  let a = 0;
  let b = 0;
  let error = 0;
  for (let round = 0; round < 3; round++) {
    let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
    const n = keep.length;
    for (const i of keep) { sx += x[i]; sy += y[i]; sxx += x[i] * x[i]; sxy += x[i] * y[i]; }
    b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    a = (sy - b * sx) / n;
    const off = (i: number): number => Math.abs(y[i] - a - b * x[i]);
    const sorted = Array.from({ length: to - from }, (_, i) => off(from + i)).sort((p, q) => p - q);
    error = sorted[sorted.length >> 1];
    const limit = Math.max(0.01, error * 2.5);
    const next = Array.from({ length: to - from }, (_, i) => from + i).filter((i) => off(i) <= limit);
    if (next.length < 4) break;
    keep = next;
  }
  return { at: (i) => a + b * i, error };
}

export function detectTempo(envelope: Float32Array): TempoResult {
  const env = normalise(envelope);
  const n = env.length;
  let energy = 0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += env[i] / n;
  const x = env.map((v) => v - mean);
  for (let i = 0; i < n; i++) energy += x[i] * x[i];
  if (n < ENV_RATE * 4 || energy < 1e-3) return { bpm: 120, confidence: 0, beats: [] };

  const maxLag = Math.min(n - 1, Math.ceil((8 * 60 * ENV_RATE) / SEARCH_MIN) + 2);
  const acf = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += x[i] * x[i - lag];
    acf[lag] = (s / energy) * (n / (n - lag));
  }
  const at = (lag: number): number => {
    const i = Math.round(lag);
    let m = 0;
    for (let j = i - 1; j <= i + 1; j++) if (j > 0 && j <= maxLag) m = Math.max(m, acf[j]);
    return m;
  };

  let best = 0;
  let bpm = 120;
  const curve: [number, number][] = [];
  for (let b = SEARCH_MIN; b <= SEARCH_MAX; b += 0.25) {
    const lag = (60 * ENV_RATE) / b;
    let sum = 0;
    let weights = 0;
    for (const [beats, w] of METRE) {
      if (beats * lag > maxLag) continue;
      sum += w * at(beats * lag);
      weights += w;
    }
    const comb = sum / weights;
    const prior = Math.exp(-0.5 * (Math.log2(b / 125) / 0.9) ** 2);
    const s = comb * prior;
    curve.push([b, s]);
    if (s > best) { best = s; bpm = b; }
  }

  // בקצב מהיר שבו כל פעמה שנייה חסרה, המהירות האמיתית היא חצי
  const beat = (60 * ENV_RATE) / bpm;
  const alternation = (at(beat) + at(3 * beat)) / (at(2 * beat) + at(4 * beat) || 1);
  if (bpm >= 125 && alternation < 0.3) bpm /= 2;
  // ולהפך: אם גם חצאי הפעמות זהות בעוצמתן ואין שום דבר ביניהן, הן הפעמות עצמן
  else if (bpm < 90 && Math.abs(at(beat / 2) / at(beat) - 1) < 0.15 && at(beat / 4) < 0.15) bpm *= 2;

  bpm = refine(env, bpm);
  const beats = trackBeats(envelope, bpm);
  const fit = fitTempo(beats);
  // שיר שהקצב שלו זז לאורך הדרך: מציגים את הקצב הממוצע בפועל
  if (fit.jitter > 0.001 && Math.abs(fit.bpm / bpm - 1) < 0.03) bpm = fit.bpm;

  // מתחרה שאינו כפל או חצי מעיד על זיהוי לא ברור
  let rival = 0;
  for (const [b, s] of curve) {
    const ratio = Math.abs(Math.log2(b / bpm));
    if (ratio > 0.08 && Math.abs(ratio - 1) > 0.08) rival = Math.max(rival, s);
  }
  const strength = Math.min(1, at((60 * ENV_RATE) / bpm) / 0.35);
  const clarity = Math.min(1, Math.max(0, (best / (rival || 1e-6) - 1) / 0.35));
  const steady = Math.min(1, Math.max(0, 1 - (fit.jitter - 0.04) / 0.12));
  return { bpm: Math.round(bpm * 10) / 10, confidence: strength * steady * (0.4 + 0.6 * clarity), beats };
}

/**
 * דיוק הקצב לפי השיר כולו: מחפשים סביב ההערכה את התדר שכל ההתקפות, מההתחלה
 * ועד הסוף, הכי נופלות עליו. בשיר של כמה דקות הדיוק הוא מאיות BPM.
 */
function refine(env: Float32Array, bpm: number): number {
  const power = (b: number, harmonic: number): number => {
    const w = (2 * Math.PI * harmonic * b) / (60 * ENV_RATE);
    const c = Math.cos(w);
    const s = Math.sin(w);
    let x = 1; let y = 0; let re = 0; let im = 0;
    for (let i = 0; i < env.length; i++) {
      re += env[i] * x;
      im += env[i] * y;
      const t = x * c - y * s;
      y = x * s + y * c;
      x = t;
    }
    return Math.hypot(re, im);
  };
  const score = (b: number): number => power(b, 1) + power(b, 2) + power(b, 4);
  let best = bpm;
  // הצעד הראשון עדין מספיק כדי לא לדלג על השיא גם בשיר ארוך
  const seconds = env.length / ENV_RATE;
  for (let [range, step] = [bpm * 0.012, Math.min(0.2, 5 / seconds)]; step > 0.002; range = step, step /= 5) {
    let top = 0;
    const centre = best;
    for (let b = centre - range; b <= centre + range; b += step) {
      const s = score(b);
      if (s > top) { top = s; best = b; }
    }
  }
  return best;
}

/** התאמת קו ישר לפעמות: הקצב הממוצע, והסטייה היחסית ממנו. */
function fitTempo(beats: number[]): { bpm: number; jitter: number } {
  if (beats.length < 4) return { bpm: 0, jitter: 1 };
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).sort((a, b) => a - b);
  const median = gaps[gaps.length >> 1];
  let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
  const n = beats.length;
  for (let i = 0; i < n; i++) { sx += i; sy += beats[i]; sxx += i * i; sxy += i * beats[i]; }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const dev = gaps.reduce((a, g) => a + Math.abs(g - median), 0) / gaps.length;
  return { bpm: 60 / slope, jitter: dev / median };
}

/** מזיז את כל הפעמות בחצי פעמה, למקרה שהזיהוי נפל על ה"וגם" שביניהן. */
export function shiftHalf(beats: number[]): number[] {
  if (beats.length < 2) return beats;
  const mid = beats.slice(1).map((b, i) => (b + beats[i]) / 2);
  const lead = beats[0] - (beats[1] - beats[0]) / 2;
  return lead >= 0 ? [lead, ...mid] : mid;
}

/** הפרש שאדם לא מתכוון אליו: לחיצה כזו קרובה לפעמה היא אותה פעמה */
const SAME_BEAT = 0.05;

/**
 * מזיז את הפעמות כך שאחת מהן תיפול בדיוק ב-at (שניות).
 * לחיצה שממילא על הפעמה לא מזיזה כלום, כדי שהזיהוי, שמדויק יותר מיד, יישאר.
 */
export function alignBeats(beats: number[], at: number): number[] {
  if (beats.length < 2) return beats;
  const shift = beats.reduce((best, b) => (Math.abs(at - b) < Math.abs(best) ? at - b : best), Infinity);
  const period = beats[1] - beats[0];
  if (Math.abs(shift) <= SAME_BEAT || Math.abs(shift) > period) return beats;
  const moved = beats.map((b) => b + shift).filter((b) => b >= 0);
  // הזזה קדימה פותחת מקום לפעמה נוספת בהתחלה, והזזה אחורה בסוף
  if (moved[0] >= period) moved.unshift(moved[0] - period);
  if (shift < 0) moved.push(moved[moved.length - 1] + beats[beats.length - 1] - beats[beats.length - 2]);
  return moved;
}

/** קצב מתוך הקשות. הפסקה של יותר משתי שניות מתחילה ספירה חדשה. */
export class TapTempo {
  private taps: number[] = [];

  tap(ms: number): number | null {
    if (this.taps.length && ms - this.taps[this.taps.length - 1] > 2000) this.taps = [];
    this.taps.push(ms);
    if (this.taps.length > 12) this.taps.shift();
    if (this.taps.length < 4) return null;
    const gaps = this.taps.slice(1).map((t, i) => t - this.taps[i]).sort((a, b) => a - b);
    const mid = gaps[gaps.length >> 1];
    const good = gaps.filter((g) => Math.abs(g / mid - 1) < 0.25);
    const bpm = 60000 / (good.reduce((a, g) => a + g, 0) / good.length);
    return Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(bpm * 10) / 10));
  }

  get count(): number {
    return this.taps.length;
  }
}
