import { CHUNK, SAMPLE_RATE, chunkCount, type StereoChunk } from '../src/audio/format';

/** מחולל רעש קבוע, כדי שהבדיקות יחזרו על עצמן */
export function rng(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

function hit(out: Float32Array, at: number, rate: number, kind: 'kick' | 'snare' | 'hat', noise: () => number): void {
  const start = Math.round(at * rate);
  const len = Math.round(rate * (kind === 'hat' ? 0.05 : 0.15));
  for (let i = 0; i < len && start + i < out.length; i++) {
    const t = i / rate;
    if (kind === 'kick') out[start + i] += 0.7 * Math.exp(-t * 28) * Math.sin(2 * Math.PI * (50 * t + 4 * (1 - Math.exp(-t * 30))));
    if (kind === 'snare') out[start + i] += 0.4 * Math.exp(-t * 30) * noise();
    if (kind === 'hat') out[start + i] += 0.12 * Math.exp(-t * 80) * noise();
  }
}

export function drumTrack(bpm: number, seconds: number, rate: number, pattern: 'clicks' | 'rock' = 'rock'): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const noise = rng(7);
  const beat = 60 / bpm;
  for (let b = 0; b * beat < seconds; b++) {
    if (pattern === 'clicks') { hit(out, b * beat, rate, 'snare', noise); continue; }
    hit(out, b * beat, rate, b % 2 ? 'snare' : 'kick', noise);
    hit(out, b * beat, rate, 'hat', noise);
    hit(out, (b + 0.5) * beat, rate, 'hat', noise);
  }
  return out;
}

/** אקורד מתמשך שמתחלף בכל ארבע פעמות */
export function chords(bpm: number, seconds: number, rate: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const bar = (240 / bpm) * rate;
  const sets = [[110, 220, 277.2, 329.6], [98, 196, 246.9, 293.7], [130.8, 261.6, 329.6, 392]];
  for (let i = 0; i < out.length; i++) {
    const k = Math.floor(i / bar);
    const x = (i - k * bar) / rate;
    const env = Math.min(1, x / 0.03) * Math.min(1, (bar / rate - x) / 0.03);
    for (const f of sets[k % 3]) out[i] += 0.07 * env * (Math.sin((2 * Math.PI * f * i) / rate) + 0.4 * Math.sin((4 * Math.PI * f * i) / rate));
  }
  return out;
}

export function add(a: Float32Array, b: Float32Array): Float32Array {
  return a.map((v, i) => v + b[i]);
}

export function toChunks(l: Float32Array, r = l): StereoChunk[] {
  const cut = (x: Float32Array, i: number): Int16Array<ArrayBuffer> =>
    Int16Array.from(x.subarray(i * CHUNK, (i + 1) * CHUNK), (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32768))));
  return Array.from({ length: chunkCount(l.length) }, (_, i) => ({ l: cut(l, i), r: cut(r, i) }));
}

export { SAMPLE_RATE };
