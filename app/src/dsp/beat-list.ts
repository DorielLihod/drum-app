import { shiftHalf } from './tempo';

/** פעמות שזוהו בחלק של הסרטון. לפני ואחרי מה שנשמע ממשיכים בקצב של הקצה הקרוב. */
export class BeatList {
  constructor(public beats: number[]) {}

  get empty(): boolean { return this.beats.length < 8; }

  next(time: number): number {
    const b = this.beats;
    const t = time + 1e-6;
    const last = b.length - 1;
    if (t < b[0]) {
      const p = this.pace(0, 64);
      return b[0] - Math.floor((b[0] - t) / p - 1e-9) * p;
    }
    if (t >= b[last]) {
      const p = this.pace(-64);
      return b[last] + (Math.floor((t - b[last]) / p) + 1) * p;
    }
    let lo = 0;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (b[mid] > t) hi = mid;
      else lo = mid + 1;
    }
    return b[lo];
  }

  /**
   * הקצב שבו ממשיכים מעבר למה שנשמע. האזנה קצרה לא מבדילה בין 96 ל-96.1, וזה מצטבר.
   * כשהקצב קבוע ו-BPM שלם נמצא בתוך טווח הטעות, הוא הסביר ביותר.
   */
  private pace(from: number, to?: number): number {
    const b = this.beats;
    const n = b.length;
    const whole = edge(b);
    const straight = b.every((t, i) => Math.abs(t - b[0] - i * whole) < 0.004);
    if (!straight) return edge(b.slice(from, to));
    const bpm = Math.round(60 / whole);
    const doubt = (2 * 0.01 * Math.sqrt(12)) / n ** 1.5;
    return Math.abs(60 / bpm - whole) < doubt ? 60 / bpm : whole;
  }

  get bpm(): number { return 60 / edge(this.beats); }

  shiftHalf(): void { this.beats = shiftHalf(this.beats); }
  halve(): void { this.beats = this.beats.filter((_, i) => i % 2 === 0); }
  double(): void { this.beats = this.beats.flatMap((t, i, b) => (i + 1 < b.length ? [t, (t + b[i + 1]) / 2] : [t])); }
}

const edge = (b: number[]): number => (b[b.length - 1] - b[0]) / (b.length - 1);
