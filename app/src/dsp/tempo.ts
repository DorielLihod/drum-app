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
/** להעלות בכל שינוי בזיהוי, כדי ששירים שכבר שמורים בטלפון יחושבו מחדש */
export const TEMPO_VERSION = 3;

// רצועות ברוחב לוגריתמי עם משקל שווה. בלי זה ההיי-האט, שמתפרס על רוב
// התדרים, מכריע את הבס והסנר ומושך את הזיהוי לכפל הקצב.
const EDGES = [1, 5, 10, 20, 40, 90, 200, N / 2];

/** כמה אנרגיה חדשה הופיעה בכל פריים, ביחס לפריים שלפניו */
class Flux {
  private readonly fft = new FFT(N);
  private readonly window = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  private readonly re = new Float32Array(N);
  private readonly im = new Float32Array(N);
  private prev = new Float32Array(N / 2);
  private cur = new Float32Array(N / 2);

  frame(sample: (i: number) => number): number {
    const { re, im, window, prev, cur } = this;
    for (let i = 0; i < N; i++) {
      re[i] = sample(i) * window[i];
      im[i] = 0;
    }
    this.fft.forward(re, im);
    let flux = 0;
    for (let b = 0; b + 1 < EDGES.length; b++) {
      let sum = 0;
      for (let k = EDGES[b]; k < EDGES[b + 1]; k++) {
        cur[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));
        const d = cur[k] - prev[k];
        if (d > 0) sum += d;
      }
      flux += sum / (EDGES[b + 1] - EDGES[b]);
    }
    [this.prev, this.cur] = [cur, prev];
    return flux;
  }
}

/** עוצמת ההתקפות לאורך הזמן */
export function onsetEnvelope(mono: Float32Array): Float32Array<ArrayBuffer> {
  const flux = new Flux();
  const env = new Float32Array(Math.max(1, Math.ceil(mono.length / HOP)));
  for (let f = 0; f < env.length; f++) {
    const start = f * HOP - N / 2; // הפריים ממורכז סביב הזמן שלו
    env[f] = flux.frame((i) => mono[start + i] ?? 0);
  }
  env[0] = 0;
  return env;
}

/** אותו חישוב על צליל שמגיע בזמן אמת. שומר בזיכרון רק את הדגימות של הפריים הנוכחי. */
export class OnsetStream {
  private readonly flux = new Flux();
  private readonly ring = new Float32Array(N);
  private count = 0;

  /** emit מקבל את מרכז הפריים, בדגימות מתחילת הזרם */
  push(samples: Float32Array, emit: (at: number, value: number) => void): void {
    for (const x of samples) {
      this.ring[this.count++ % N] = x;
      if (this.count < N || (this.count - N) % HOP) continue;
      const value = this.flux.frame((i) => this.ring[(this.count + i) % N]);
      if (this.count > N) emit(this.count - N / 2, value);
    }
  }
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

/** שטף ספקטרלי מגיע לשיא מעט לפני ההתקפה עצמה */
const ONSET_BIAS = 0.0065;
/** כמה מצבי מופע לכל פריים */
const FINE = 2;
/** השינוי הגדול ביותר בקצב ביחס לממוצע */
const MAX_BEND = 0.07;
/** המחיר של שינוי בקצב מפעמה לפעמה, ושל התרחקות באחוזים מהקצב הממוצע */
const TURN_COST = 0.1;
const AWAY_COST = 0.02;
/** סטייה קטנה מזו מקו ישר היא נגינה אנושית ולא שינוי קצב, והמטרונום נשאר ישר */
const STRAIGHT = 0.012;

/**
 * הפעמות של השיר סביב קצב נתון, בשניות.
 * 1. לכל פעמה יש "מופע", כלומר ההסטה שלה מרשת קבועה. Viterbi מוצא לכל השיר יחד את
 *    מסלול המופע שהכי הרבה התקפות יושבות עליו. המופע משתנה רק לאט, ולכן המסלול
 *    עוקב אחרי שיר שמאיץ או מאט, ולא קופץ אל בין הפעמות בגלל מעבר או קטע שקט.
 * 2. ליד כל פעמה מוצאים את ההתקפה עצמה, ומעבירים דרך כולן קו ישר, או עקומה חלקה
 *    אם הקצב באמת זז.
 */
export function trackBeats(envelope: Float32Array, bpm: number): number[] {
  const env = normalise(envelope);
  const n = env.length;
  const period = (60 * ENV_RATE) / bpm;
  if (n < period * 2) return [];
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) sm[i] = 0.25 * (env[i - 1] ?? 0) + 0.5 * env[i] + 0.25 * (env[i + 1] ?? 0);

  let rough = phasePath(sm, period);
  // הזיהוי יכול לתפוס קטע מהיר או איטי של השיר. אם הממוצע לאורך השיר אחר, מתחילים ממנו.
  const mean = rough.length > 1 ? (rough[rough.length - 1] - rough[0]) / (rough.length - 1) : period;
  if (Math.abs(mean / period - 1) > 0.005) rough = phasePath(sm, mean);

  const reach = Math.round(0.04 * ENV_RATE);
  let grid = Array.from(rough, (v) => v / ENV_RATE);
  // בסיבוב השני מחפשים סביב העקומה שנמצאה, שקרובה להתקפות יותר מהמסלול המשוער
  for (let round = 0; round < 2; round++) {
    const found = new Float64Array(grid.length);
    const weight = new Float64Array(grid.length);
    let good = 0;
    for (let k = 0; k < grid.length; k++) {
      const centre = Math.round(grid[k] * ENV_RATE);
      let i = Math.max(1, centre - reach);
      for (let j = i; j <= Math.min(n - 2, centre + reach); j++) if (sm[j] > sm[i]) i = j;
      const [l, m, r] = [sm[i - 1], sm[i], sm[i + 1]];
      const curve = l - 2 * m + r;
      if (!(m >= 0.3 && m >= l && m >= r && curve < 0)) continue;
      found[k] = (i + (0.5 * (l - r)) / curve) / ENV_RATE;
      weight[k] = Math.min(m, 2);
      good++;
    }
    if (good < 8) break;
    grid = smoothGrid(found, weight, Float64Array.from(grid));
  }
  const beats = grid.map((t) => t + ONSET_BIAS).filter((t) => t >= 0 && t < n / ENV_RATE);
  if (beats.length > 1) for (const step = beats[1] - beats[0]; beats[0] - step >= 0;) beats.unshift(beats[0] - step);
  return beats;
}

/**
 * מיקום משוער לכל פעמה, בפריימים. המצב הוא המופע יחד עם הקצב שבו הוא זז, ולכן שיר שמאיץ
 * לאט משלם רק על השינוי בקצב. כשמחירים כל תזוזה מהרשת, פעמה שלמה הולכת לאיבוד בדרך.
 */
function phasePath(sm: Float32Array, period: number): Float64Array {
  const n = sm.length;
  const states = Math.round(period * FINE);
  const count = Math.ceil(n / period) + 1;
  const reach = Math.ceil(MAX_BEND * states);
  const speeds = 2 * reach + 1;
  const strength = (k: number, s: number): number => {
    const at = (k + s / states) * period;
    const i = Math.floor(at);
    if (at > n - 1) return 0;
    return Math.min(4, sm[i] + (at - i) * ((sm[i + 1] ?? 0) - sm[i]));
  };
  const away = Float64Array.from({ length: speeds }, (_, v) => AWAY_COST * ((100 * (v - reach)) / states) ** 2);
  let score = new Float64Array(states * speeds);
  let next = new Float64Array(states * speeds);
  for (let s = 0; s < states; s++) score.fill(strength(0, s), s * speeds, (s + 1) * speeds);
  const back = new Int8Array(count * states * speeds);
  for (let k = 1; k < count; k++) {
    for (let s = 0; s < states; s++) {
      const here = strength(k, s);
      for (let v = 0; v < speeds; v++) {
        const from = ((s - v + reach + states) % states) * speeds + v;
        let best = -Infinity;
        for (let d = Math.max(-2, -v); d <= 2 && v + d < speeds; d++) {
          const q = score[from + d] - TURN_COST * d * d;
          if (q > best) { best = q; back[(k * states + s) * speeds + v] = d; }
        }
        next[s * speeds + v] = best + here - away[v];
      }
    }
    [score, next] = [next, score];
  }
  let top = 0;
  for (let i = 1; i < score.length; i++) if (score[i] > score[top]) top = i;
  let s = Math.floor(top / speeds);
  let v = top % speeds;
  const out = new Float64Array(count);
  // offset אינו מוגבל לפעמה אחת, כדי שסטייה שמצטברת לא תקפוץ חזרה
  for (let k = count - 1, offset = s; k >= 0; k--) {
    out[k] = (k + offset / states) * period;
    const turn = back[(k * states + s) * speeds + v];
    offset -= v - reach;
    s = (s - v + reach + states) % states;
    v += turn;
  }
  return out;
}

/** קו ישר דרך ההתקפות, או עקומה חלקה כשהן מתרחקות ממנו בעקביות */
function smoothGrid(found: Float64Array, weight: Float64Array, rough: Float64Array): number[] {
  const n = found.length;
  let a = 0;
  let b = 0;
  let keep = weight.map((w) => (w > 0 ? 1 : 0));
  for (let round = 0; round < 4; round++) {
    let sw = 0; let sx = 0; let sy = 0; let sxx = 0; let sxy = 0;
    for (let i = 0; i < n; i++) {
      const w = keep[i] * weight[i];
      sw += w; sx += w * i; sy += w * found[i]; sxx += w * i * i; sxy += w * i * found[i];
    }
    b = (sw * sxy - sx * sy) / (sw * sxx - sx * sx);
    a = (sy - b * sx) / sw;
    const off = found.map((y, i) => (weight[i] > 0 ? Math.abs(y - a - b * i) : Infinity));
    const limit = Math.max(0.008, 2.5 * quantile(off.filter(Number.isFinite), 0.5));
    const next = off.map((d) => (d <= limit ? 1 : 0));
    if (next.reduce((p, c) => p + c, 0) < 4) break;
    keep = next;
  }
  const rest = found.map((y, i) => (weight[i] > 0 ? y - a - b * i : 0));
  let bend = smoothCurve(rest, weight, 20000);
  if (quantile(bend.map(Math.abs), 0.95) < STRAIGHT) bend = new Float64Array(n);
  else {
    // שינוי מהיר מדי לעקומה הקשיחה: עקומה גמישה יותר
    const loose = smoothCurve(rest, weight, 2000);
    if (quantile(loose.map((v, i) => Math.abs(v - bend[i])), 0.9) > 0.008) bend = loose;
    // ושינוי גדול: מתחילים מהמסלול המשוער, אחרת ההתקפות הרחוקות מהקו נחשבות חריגות
    const path = smoothCurve(rough.map((v, i) => v - a - b * i), new Float64Array(n).fill(1), 300, 1);
    const around = smoothCurve(rest.map((v, i) => (weight[i] > 0 ? v - path[i] : 0)), weight, 500).map((v, i) => v + path[i]);
    if (quantile(around.map((v, i) => Math.abs(v - bend[i])), 0.9) > 0.008) bend = around;
  }
  return Array.from(bend, (z, i) => a + b * i + z);
}

function quantile(values: Float64Array, q: number): number {
  return Float64Array.from(values).sort()[Math.floor(q * (values.length - 1))];
}

/** החלקה עם קנס על עיקול (Whittaker), שבה התקפות חריגות מאבדות משקל מסיבוב לסיבוב */
function smoothCurve(y: Float64Array, weight: Float64Array, stiffness: number, rounds = 8): Float64Array {
  const n = y.length;
  let w = Float64Array.from(weight);
  let z = new Float64Array(n);
  for (let round = 0; round < rounds; round++) {
    // (W + stiffness * D'D) z = W y, מטריצה סימטרית ברוחב 5, בפירוק LDL
    const d = new Float64Array(n);
    const e = new Float64Array(n);
    const f = new Float64Array(n);
    for (let i = 0; i < n; i++) d[i] = w[i] + 1e-9;
    for (let i = 0; i + 2 < n; i++) {
      d[i] += stiffness; d[i + 1] += 4 * stiffness; d[i + 2] += stiffness;
      e[i] -= 2 * stiffness; e[i + 1] -= 2 * stiffness;
      f[i] += stiffness;
    }
    z = y.map((v, i) => w[i] * v);
    for (let i = 0; i < n; i++) {
      const [p, q] = [e[i] / d[i], f[i] / d[i]];
      if (i + 1 < n) { d[i + 1] -= p * e[i]; e[i + 1] -= p * f[i]; z[i + 1] -= p * z[i]; }
      if (i + 2 < n) { d[i + 2] -= q * f[i]; z[i + 2] -= q * z[i]; }
      z[i] /= d[i];
      e[i] = p;
      f[i] = q;
    }
    for (let i = n - 1; i >= 0; i--) z[i] -= (i + 1 < n ? e[i] * z[i + 1] : 0) + (i + 2 < n ? f[i] * z[i + 2] : 0);
    const off = y.map((v, i) => Math.abs(v - z[i]));
    const scale = Math.max(0.006, 1.5 * quantile(off.filter((_, i) => weight[i] > 0), 0.5));
    w = weight.map((v, i) => v / (1 + (off[i] / scale) ** 2));
  }
  return z;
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
  // הפעמות עצמן הן המדידה המדויקת ביותר, וכשהקצב זז זה הממוצע שלהן
  if (Math.abs(fit.bpm / bpm - 1) < 0.03) bpm = fit.bpm;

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
