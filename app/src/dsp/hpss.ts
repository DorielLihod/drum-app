import { CHUNK, chunkCount, chunkLength, type StereoChunk } from '../audio/format';
import { FFT } from './fft';
import { SlidingMedian } from './median';

// הפרדה הרמונית-פרקוסיבית (Fitzgerald 2010): בספקטרוגרמה צלילים מתמשכים הם
// קווים אופקיים ומכות הן קווים אנכיים. חציון לאורך הזמן מדגיש את הראשונים,
// חציון לאורך התדר את האחרונים, והיחס ביניהם נותן מסכה רכה.
const N = 2048;
const HOP = N / 4;
const BINS = N / 2 + 1;
const TIME_MEDIAN = 31; // ~360ms
const FREQ_MEDIAN = 31; // ~670Hz
// מעל 1 מנמיך יותר את התופים ופוגע יותר בשאר השיר. ב-2 השיר נפגע מדי בשירים אמיתיים
const DRUM_BIAS = 1;
const BLOCK = 256;
const CTX = TIME_MEDIAN >> 1;
const FRAMES = BLOCK + 2 * CTX;

export interface SeparationIO {
  length: number;
  read(i: number): Promise<StereoChunk>;
  write(i: number, drums: StereoChunk, rest: StereoChunk): Promise<void>;
  progress?(fraction: number): void;
}

const newChunk = (n: number): StereoChunk => ({ l: new Int16Array(n), r: new Int16Array(n) });

/** מחלק דגימה כך ש-drums + rest שווה בדיוק למקור, גם אם אחד מהם נחתך. */
function split(mix: number, wanted: number): number {
  let d = Math.round(wanted * 32768);
  d = d > 32767 ? 32767 : d < -32768 ? -32768 : d;
  const r = mix - d;
  if (r > 32767) return mix - 32767;
  if (r < -32768) return mix + 32768;
  return d;
}

/** מעבד במקטעים: בזיכרון נמצאות רק כמה שניות של אודיו בכל רגע. */
export async function separate(io: SeparationIO): Promise<void> {
  const { length } = io;
  const fft = new FFT(N);
  const window = new Float32Array(N);
  for (let i = 0; i < N; i++) window[i] = Math.sin((Math.PI * i) / N); // שורש Hann

  // ערוץ שמאל בחלק הממשי וימין בחלק המדומה, כך ש-FFT אחד מטפל בשניהם
  const re = Array.from({ length: FRAMES }, () => new Float32Array(N));
  const im = Array.from({ length: FRAMES }, () => new Float32Array(N));
  const pow = Array.from({ length: FRAMES }, () => new Float32Array(BINS));
  const harm = new Float32Array(FRAMES * BINS);
  const perc = new Float32Array(BINS);
  const line = new Float32Array(FRAMES);
  const lineOut = new Float32Array(FRAMES);
  const timeMedian = new SlidingMedian(TIME_MEDIAN);
  const freqMedian = new SlidingMedian(FREQ_MEDIAN);
  const outL = new Float32Array(BLOCK * HOP + N);
  const outR = new Float32Array(BLOCK * HOP + N);

  const total = Math.ceil((length + N - HOP) / HOP);
  const cache = new Map<number, StereoChunk>();
  const load = async (from: number, to: number): Promise<void> => {
    const a = Math.max(0, Math.floor(from / CHUNK));
    const b = Math.min(chunkCount(length) - 1, Math.floor((to - 1) / CHUNK));
    for (let i = a; i <= b; i++) if (!cache.has(i)) cache.set(i, await io.read(i));
  };

  const analyse = (slot: number, frame: number): void => {
    const r = re[slot];
    const m = im[slot];
    const p = pow[slot];
    if (frame < 0 || frame >= total) {
      r.fill(0); m.fill(0); p.fill(0);
      return;
    }
    const start = frame * HOP - (N - HOP);
    let ci = -1;
    let c: StereoChunk | undefined;
    for (let i = 0; i < N; i++) {
      const pos = start + i;
      if (pos < 0 || pos >= length) { r[i] = 0; m[i] = 0; continue; }
      const k = Math.floor(pos / CHUNK);
      if (k !== ci) { ci = k; c = cache.get(k)!; }
      const o = pos - k * CHUNK;
      const w = window[i] / 32768;
      r[i] = c!.l[o] * w;
      m[i] = c!.r[o] * w;
    }
    fft.forward(r, m);
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) & (N - 1);
      p[k] = r[k] * r[k] + m[k] * m[k] + r[j] * r[j] + m[j] * m[j]; // ∝ |L|² + |R|²
    }
  };

  let ci = 0;
  let drums = newChunk(length ? chunkLength(length, 0) : 0);
  let rest = newChunk(drums.l.length);

  for (let f0 = 0; f0 < total; f0 += BLOCK) {
    const first = f0 === 0;
    if (!first) {
      // הקשר שכבר חושב עובר לתחילת החלון
      for (let s = 0; s < 2 * CTX; s++) {
        for (const a of [re, im, pow]) { const t = a[s]; a[s] = a[s + BLOCK]; a[s + BLOCK] = t; }
      }
    }
    const lo = first ? 0 : 2 * CTX;
    const outStart = f0 * HOP - (N - HOP);
    await load(Math.max(0, outStart), Math.min(length, (f0 - CTX + FRAMES) * HOP + N));
    for (let s = lo; s < FRAMES; s++) analyse(s, f0 - CTX + s);

    for (let k = 0; k < BINS; k++) {
      for (let s = 0; s < FRAMES; s++) line[s] = pow[s][k];
      timeMedian.run(line, FRAMES, lineOut);
      for (let s = CTX; s < CTX + BLOCK; s++) harm[s * BINS + k] = lineOut[s];
    }

    const tmpR = new Float32Array(N);
    const tmpI = new Float32Array(N);
    for (let s = CTX; s < CTX + BLOCK && f0 + s - CTX < total; s++) {
      freqMedian.run(pow[s], BINS, perc);
      for (let k = 0; k < BINS; k++) {
        const p = DRUM_BIAS * perc[k];
        const mask = p / (p + harm[s * BINS + k] + 1e-12);
        const j = (N - k) & (N - 1);
        tmpR[k] = re[s][k] * mask;
        tmpI[k] = im[s][k] * mask;
        tmpR[j] = re[s][j] * mask;
        tmpI[j] = im[s][j] * mask;
      }
      fft.inverse(tmpR, tmpI);
      const o = (s - CTX) * HOP;
      for (let i = 0; i < N; i++) {
        const w = window[i] * 0.5; // סכום חלונות Hann בחפיפה 75% הוא 2
        outL[o + i] += tmpR[i] * w;
        outR[o + i] += tmpI[i] * w;
      }
    }

    for (let i = 0; i < BLOCK * HOP; i++) {
      const pos = outStart + i;
      if (pos < 0) continue;
      if (pos >= length) break;
      const o = pos - ci * CHUNK;
      const mix = cache.get(ci)!;
      const dl = split(mix.l[o], outL[i]);
      const dr = split(mix.r[o], outR[i]);
      drums.l[o] = dl; rest.l[o] = mix.l[o] - dl;
      drums.r[o] = dr; rest.r[o] = mix.r[o] - dr;
      if (o === drums.l.length - 1) {
        await io.write(ci, drums, rest);
        cache.delete(ci);
        ci++;
        if (ci < chunkCount(length)) {
          drums = newChunk(chunkLength(length, ci));
          rest = newChunk(drums.l.length);
        }
      }
    }
    outL.copyWithin(0, BLOCK * HOP);
    outR.copyWithin(0, BLOCK * HOP);
    outL.fill(0, N);
    outR.fill(0, N);
    io.progress?.(Math.min(1, (f0 + BLOCK) / total));
  }
}
