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
  // השלמת פעמות בפתיחה שקטה ובסיום
  const step = 60 / bpm;
  while (beats.length && beats[0] - step >= 0) beats.unshift(beats[0] - step);
  while (beats.length && beats[beats.length - 1] + step < n / ENV_RATE) beats.push(beats[beats.length - 1] + step);
  return beats;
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

  const maxLag = Math.min(n - 1, Math.ceil((4 * 60 * ENV_RATE) / SEARCH_MIN) + 2);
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
    const comb = (at(lag) + at(2 * lag) + at(3 * lag) + at(4 * lag)) / 4;
    const prior = Math.exp(-0.5 * (Math.log2(b / 125) / 0.9) ** 2);
    const s = comb * prior;
    curve.push([b, s]);
    if (s > best) { best = s; bpm = b; }
  }

  // אם בקצב מהיר כל פעמה שנייה חלשה בבירור, אלה כנראה שמיניות ולא רבעים
  const beat = (60 * ENV_RATE) / bpm;
  if (bpm >= 130 && at(beat) + at(3 * beat) < 0.88 * (at(2 * beat) + at(4 * beat))) bpm /= 2;

  let beats = trackBeats(envelope, bpm);
  let fit = fitTempo(beats);
  if (Math.abs(fit.bpm / bpm - 1) < 0.06) {
    bpm = fit.bpm;
    beats = trackBeats(envelope, bpm);
    fit = fitTempo(beats);
  }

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
