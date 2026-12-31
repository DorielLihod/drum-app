import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE } from '../src/audio/format';
import { PlayerCore } from '../src/audio/player-core';
import { toChunks } from './synth';

const SECONDS = 25;
const LEN = SAMPLE_RATE * SECONDS;
const silent = new Float32Array(LEN);
const tone = Float32Array.from({ length: LEN }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE));
const BEAT = 22050;
/** מכת תוף חדה בכל חצי שנייה */
const hits = new Float32Array(LEN);
for (let b = 0; b * BEAT + 1000 < LEN - 4000; b++) {
  let seed = b + 1;
  for (let i = 0; i < 3000; i++) {
    seed = (seed * 16807) % 2147483647;
    hits[1000 + b * BEAT + i] = 0.7 * Math.exp(-i / 500) * ((2 * seed) / 2147483647 - 1);
  }
}
const beats = Array.from({ length: 49 }, (_, b) => 1000 + b * BEAT);

function render(p: PlayerCore, n: number, each?: (block: number) => void): Float32Array {
  const l = new Float32Array(n - (n % 128));
  const r = new Float32Array(128);
  for (let i = 0; i < l.length; i += 128) {
    each?.(i / 128);
    p.process(l.subarray(i, i + 128), r);
  }
  return l;
}
/** מכות: קפיצה פתאומית בתדרים הגבוהים, גם אם היא באה מיד אחרי מכה אחרת */
function onsets(x: Float32Array): number[] {
  const out: number[] = [];
  let before = 0;
  for (let o = 1; o + 64 <= x.length; o += 64) {
    let now = 0;
    let first = 0;
    for (let i = o; i < o + 64; i++) {
      const d = Math.abs(x[i] - x[i - 1]);
      if (d > 0.04 && !first) first = i;
      now = Math.max(now, d);
    }
    if (first && now > 2.5 * before && first - (out[out.length - 1] ?? -1e9) > 130) out.push(first);
    before = Math.max(now, before * 0.8);
  }
  return out;
}
const core = (base: Float32Array, drums: Float32Array | null): PlayerCore => {
  const p = new PlayerCore(SAMPLE_RATE);
  p.load({ length: LEN, base: toChunks(base), drums: drums && toChunks(drums) });
  return p;
};

describe('שינוי מהירות', () => {
  for (const speed of [0.5, 0.7, 0.85, 0.95, 1.1, 1.2]) {
    it(`${Math.round(speed * 100)}%: כל מכה נשמעת פעם אחת ובזמן, והמטרונום יחד איתה`, () => {
      const p = core(tone, hits);
      p.setSpeed(speed);
      p.play();
      const n = SAMPLE_RATE * 18;
      const at = onsets(render(p, n)).filter((t) => t < n - 3000);
      const expected = beats.map((b) => b / speed).filter((t) => t < n - 3000);
      const off = at.map((t) => Math.min(...expected.map((e) => Math.abs(e - t))) / 44.1);
      expect(at.length).toBe(expected.length);
      expect(Math.max(...off)).toBeLessThan(25);
    });

    it(`${Math.round(speed * 100)}%: גובה הצליל נשמר ואין קליקים`, () => {
      const p = core(tone, silent);
      p.setSpeed(speed);
      p.play();
      const x = render(p, SAMPLE_RATE * 8).subarray(4410);
      let crossings = 0;
      let step = 0;
      for (let i = 1; i < x.length; i++) { if (x[i - 1] < 0 && x[i] >= 0) crossings++; step = Math.max(step, Math.abs(x[i] - x[i - 1])); }
      expect(Math.abs((crossings * SAMPLE_RATE) / x.length - 220)).toBeLessThan(1);
      expect(step).toBeLessThan(0.3 * ((2 * Math.PI * 220) / SAMPLE_RATE) * 1.2);
      expect(p.position / (SAMPLE_RATE * 8)).toBeCloseTo(speed, 1);
    });
  }

  it('שני הערוצים נשארים מסונכרנים בדיוק בכל מהירות, עם לולאה, מעברים ושינוי תוך כדי', () => {
    const mix = tone.map((v, i) => v * 0.8 + hits[i] * 0.6);
    const drums = toChunks(mix);
    const p = new PlayerCore(SAMPLE_RATE);
    p.load({ length: LEN, base: drums.map((c) => ({ l: c.l.map((v) => -v), r: c.r.map((v) => -v) })), drums });
    p.play();
    const l = render(p, SAMPLE_RATE * 20, (b) => {
      if (b % 700 === 50) p.setSpeed([0.5, 0.8, 1, 1.2][(b / 50) % 4 | 0]);
      if (b === 1200) p.setLoop(SAMPLE_RATE * 9.5, SAMPLE_RATE * 10.7);
      if (b === 1300) p.seek(SAMPLE_RATE * 10);
      if (b === 5000) p.setLoop(0, 0);
    });
    expect(l.reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThan(1e-6);
  });
});

describe('לולאה', () => {
  for (const speed of [1, 0.75]) {
    it(`חוזרת בקצב רצוף, כולל המטרונום (${Math.round(speed * 100)}%)`, () => {
      const p = core(silent, null);
      p.setBeats(beats, BEAT);
      p.setMetronome(1);
      p.setSpeed(speed);
      p.setLoop(beats[4], beats[8]);
      p.seek(beats[4]);
      p.play();
      const at = onsets(render(p, SAMPLE_RATE * 14));
      expect(at.length).toBeGreaterThan(18);
      const jitter = at.slice(1).map((t, i) => Math.abs(t - at[i] - BEAT / speed) / 44.1);
      expect(Math.max(...jitter)).toBeLessThan(speed === 1 ? 0.2 : 40);
      expect(p.position).toBeGreaterThanOrEqual(beats[4] - 300);
      expect(p.position).toBeLessThan(beats[8]);
    });
  }
  it('הפעמה הראשונה אחרי החזרה נשמעת במלואה, ובלי קליק', () => {
    const p = core(silent, hits);
    p.setLoop(beats[2], beats[4]);
    p.seek(beats[2]);
    p.play();
    const x = render(p, SAMPLE_RATE * 5);
    for (let k = 1; k < 4; k++) {
      const from = k * 2 * BEAT;
      for (let i = 0; i < 2000; i++) expect(x[from + i]).toBeCloseTo(hits[beats[2] + i], 3);
    }
  });
  it('מעבר אל אחרי הלולאה ממשיך עד סוף השיר, וביטול ממשיך הלאה', () => {
    const p = core(tone, null);
    p.setLoop(SAMPLE_RATE, SAMPLE_RATE * 2);
    p.seek(SAMPLE_RATE * 5);
    p.play();
    render(p, SAMPLE_RATE * 2);
    expect(p.position).toBeGreaterThan(SAMPLE_RATE * 6.9);
    p.seek(SAMPLE_RATE * 1.5);
    render(p, SAMPLE_RATE * 2);
    expect(p.position).toBeLessThan(SAMPLE_RATE * 2);
    p.setLoop(0, 0);
    render(p, SAMPLE_RATE * 2);
    expect(p.position).toBeGreaterThan(SAMPLE_RATE * 2.9);
  });
});
