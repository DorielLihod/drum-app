import { beforeAll, describe, expect, it } from 'vitest';
import type { StereoChunk } from '../src/audio/format';
import { separate } from '../src/dsp/hpss';
import { add, chords, drumTrack, rng, SAMPLE_RATE, toChunks } from './synth';

async function run(mix: StereoChunk[], length: number) {
  const drums: StereoChunk[] = [];
  const rest: StereoChunk[] = [];
  const progress: number[] = [];
  await separate({
    length,
    read: async (i) => mix[i],
    write: async (i, d, r) => { drums[i] = d; rest[i] = r; },
    progress: (p) => progress.push(p),
  });
  return { drums, rest, progress };
}

const flat = (c: StereoChunk[], ch: 'l' | 'r' = 'l') => Float32Array.from(c.flatMap((x) => Array.from(x[ch], (v) => v / 32768)));
/** כמה מ-ref נמצא ב-x, בדציבלים ביחס ל-ref המלא */
function level(x: Float32Array, ref: Float32Array): number {
  let xy = 0; let yy = 0;
  for (let i = 0; i < ref.length; i++) { xy += x[i] * ref[i]; yy += ref[i] * ref[i]; }
  return 20 * Math.log10(Math.abs(xy / yy));
}

describe('HPSS', () => {
  const seconds = 23; // יותר משני מקטעים, כדי לבדוק גם את התפרים
  const d = drumTrack(120, seconds, SAMPLE_RATE);
  const h = chords(120, seconds, SAMPLE_RATE);
  const mix = toChunks(add(d, h), h);
  let out: Awaited<ReturnType<typeof run>>;
  beforeAll(async () => { out = await run(mix, d.length); });

  it('drums + rest שווה בדיוק למקור בכל דגימה ובשני הערוצים', () => {
    let wrong = 0;
    mix.forEach((m, c) => {
      for (const ch of ['l', 'r'] as const) {
        expect(out.drums[c][ch].length).toBe(m[ch].length);
        for (let i = 0; i < m[ch].length; i++) if (out.drums[c][ch][i] + out.rest[c][ch][i] !== m[ch][i]) wrong++;
      }
    });
    expect(wrong).toBe(0);
  });

  it('מחליש את התופים ושומר על הצלילים המתמשכים', () => {
    const rest = flat(out.rest);
    console.log('drums in rest', level(rest, d).toFixed(1), 'dB; chords in rest', level(rest, h).toFixed(1), 'dB');
    expect(level(rest, d)).toBeLessThan(-12);
    expect(level(rest, h)).toBeGreaterThan(-1.5);
  });

  it('ההתקדמות עולה עד 100%', () => {
    expect(out.progress.at(-1)).toBe(1);
    expect([...out.progress].sort((a, b) => a - b)).toEqual(out.progress);
  });

  it('השחזור מדויק גם באות חזק שמגיע לקצה הטווח, ובקובץ קצר מאוד', async () => {
    for (const n of [1, 700, 50000]) {
      const noise = rng(3);
      const x = Float32Array.from({ length: n }, () => (noise() > 0 ? 1 : -1));
      const m = toChunks(x);
      const o = await run(m, n);
      expect(o.drums[0].l.every((v, i) => v + o.rest[0].l[i] === m[0].l[i])).toBe(true);
    }
  });
});
