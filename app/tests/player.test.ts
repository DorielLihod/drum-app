import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE, type StereoChunk } from '../src/audio/format';
import { PlayerCore } from '../src/audio/player-core';
import { toChunks } from './synth';

const LEN = SAMPLE_RATE * 25;
const sine = Float32Array.from({ length: LEN }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 200 * i) / SAMPLE_RATE));
const silent = new Float32Array(LEN);

function render(p: PlayerCore, n: number, each?: (block: number) => void) {
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let ended = false;
  for (let i = 0, b = 0; i < n; i += 128, b++) {
    each?.(b);
    ended = p.process(l.subarray(i, i + 128), r.subarray(i, i + 128)) || ended;
  }
  return { l, r, ended };
}
const maxStep = (x: Float32Array) => x.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - x[i - 1])) : 0), 0);
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const make = (base: StereoChunk[], drums: StereoChunk[] | null) => {
  const p = new PlayerCore(SAMPLE_RATE);
  p.load({ length: LEN, base, drums });
  return p;
};

describe('נגן', () => {
  it('הערוצים נשארים מסונכרנים בדיוק גם אחרי מעברים, עצירות וחציית מקטע', () => {
    // rest הוא ההיפוך של drums, לכן כל סטייה של דגימה אחת תשמע
    const drums = toChunks(sine);
    const p = make(drums.map((c) => ({ l: c.l.map((v) => -v), r: c.r.map((v) => -v) })), drums);
    p.play();
    const { l } = render(p, SAMPLE_RATE * 6 - (SAMPLE_RATE * 6) % 128, (b) => {
      if (b % 300 === 100) p.seek(((b * 7919) % 25) * SAMPLE_RATE + 13);
      if (b === 1000) p.seek(SAMPLE_RATE * 10 - 500);
      if (b === 1500) p.pause();
      if (b === 1520) p.play();
    });
    expect(peak(l)).toBeLessThan(1e-6);
  });

  it('שינוי עוצמת תופים, מעבר ועצירה בלי קליקים', () => {
    const natural = maxStep(sine);
    const p = make(toChunks(silent), toChunks(sine));
    p.play();
    const { l } = render(p, 128 * 1000, (b) => {
      if (b === 100) p.setDrums(0);
      if (b === 200) p.setDrums(1);
      if (b === 300) p.seek(500123);
      if (b === 400) p.pause();
      if (b === 450) p.play();
      if (b === 600) p.setMaster(0.2);
    });
    expect(maxStep(l)).toBeLessThan(natural * 1.35);
  });

  it('0% משתיק את ערוץ התופים, 100% משחזר את המקור', () => {
    const p = make(toChunks(silent), toChunks(sine));
    p.setDrums(0);
    p.play();
    render(p, 128 * 400);
    expect(peak(render(p, 1280).l)).toBeLessThan(1e-4);
    p.setDrums(1);
    render(p, 128 * 400);
    const at = p.position;
    const { l } = render(p, 1280);
    expect(Math.abs(l[700] - sine[at + 700])).toBeLessThan(1e-3);
  });

  it('החלפה לערוצים המופרדים תוך כדי ניגון לא משנה את הצליל', () => {
    const p = make(toChunks(sine), null);
    p.play();
    const { l } = render(p, 128 * 400, (b) => {
      if (b === 200) p.swap({ length: LEN, base: toChunks(silent), drums: toChunks(sine) });
    });
    expect(maxStep(l)).toBeLessThan(maxStep(sine) * 1.05);
  });

  it('מדווח על סוף השיר, וניגון נוסף מתחיל מההתחלה', () => {
    const p = make(toChunks(sine), null);
    p.seek(LEN - 1000);
    p.play();
    expect(render(p, 1280).ended).toBe(true);
    expect(p.playing).toBe(false);
    p.play();
    expect(p.position).toBe(0);
  });
});
