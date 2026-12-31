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

  describe('מטרונום', () => {
    const beats = [1000, 23050, 45100, 67150, 441000, 463050];
    /** דגימות שבהן מתחילה נקישה */
    const onsets = (x: Float32Array) => {
      const out: number[] = [];
      let quiet = 1e9;
      x.forEach((v, i) => { if (Math.abs(v) > 1e-4) { if (quiet > 1000) out.push(i); quiet = 0; } else quiet++; });
      return out;
    };
    const player = () => {
      const p = make(toChunks(silent), null);
      p.setBeats(beats);
      p.setMetronome(1);
      p.play();
      return p;
    };

    it('הנקישות על הפעמות, גם אחרי מעבר בשיר', () => {
      const p = player();
      let from = 0;
      const { l } = render(p, 128 * 900, (b) => { if (b === 600) { p.seek(440000); from = b * 128; } });
      const at = onsets(l);
      expect(at.length).toBe(6);
      [1000, 23050, 45100, 67150].forEach((b, i) => expect(Math.abs(at[i] - b)).toBeLessThan(6));
      // אחרי המעבר: אותה סטייה קבועה של הנמכת המעבר לשתי הנקישות
      expect(Math.abs(at[5] - at[4] - 22050)).toBeLessThan(3);
      expect(at[4] - from - 1000).toBeLessThan(400);
    });

    it('כבוי: אין נקישות', () => {
      const p = player();
      p.setMetronome(0);
      render(p, 128 * 5);
      expect(peak(render(p, 128 * 700).l)).toBeLessThan(0.01);
    });

    it('הפעלה כשהשיר עומד: נקישה מיד, המשך לפי הקצב, והשיר נכנס על הפעמה', () => {
      const p = make(toChunks(silent), null);
      p.setBeats(Array.from({ length: 40 }, (_, i) => 1000 + i * 22050), 22050);
      p.setMetronome(1);
      p.startFree();
      const before = 128 * 500;
      const { l } = render(p, 128 * 1400, (b) => { if (b === 500) p.play(); });
      const at = onsets(l);
      expect(at[0]).toBeLessThan(40);
      expect(at.length).toBeGreaterThanOrEqual(8);
      for (let i = 1; i < 8; i++) expect(Math.abs(at[i] - at[i - 1] - 22050)).toBeLessThan(6);
      expect(p.position).toBeGreaterThan(128 * 1400 - before - 22050);
      p.pause();
      expect(peak(render(p, 128 * 900).l.subarray(4000))).toBeLessThan(0.01);
    });

    it('הפעלה בכל רגע בזמן ניגון: הנקישות רק על הפעמות של השיר', () => {
      for (const start of [3, 77, 130, 171]) {
        const p = make(toChunks(silent), null);
        p.setBeats(Array.from({ length: 40 }, (_, i) => 1000 + i * 22050), 22050);
        p.play();
        const { l } = render(p, 128 * 900, (b) => { if (b === start) { p.setMetronome(1); p.startFree(); } });
        const at = onsets(l);
        expect(at.length).toBeGreaterThanOrEqual(4);
        for (const x of at) expect((x - 1000 + 22050) % 22050).toBeLessThan(40);
      }
    });

    it('ספירה לאחור: ארבע נקישות, והפעמה הראשונה בשיר ממשיכה אותן', () => {
      const p = make(toChunks(silent), null);
      p.setBeats(beats);
      p.setMetronome(1);
      p.play(true);
      const { l } = render(p, 128 * 1100);
      const at = onsets(l);
      expect(at.length).toBeGreaterThanOrEqual(6);
      for (let i = 1; i < 6; i++) expect(Math.abs(at[i] - at[i - 1] - 22050)).toBeLessThan(6);
      expect(p.position).toBe(128 * 1100 - (4 * 22050 - 1000));
    });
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
