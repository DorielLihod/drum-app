import { ENV_RATE } from './tempo';

/** חלק שלא נשמע והוא קצר מזה לא מפריע לזיהוי */
const GAP = 1.5;

/** עוצמת ההתקפות לפי הזמן בסרטון, מכל מה שנשמע עד עכשיו. אפשר לשמור ולהמשיך ביום אחר. */
export class Heard {
  private sum: number[] = [];
  private weight: number[] = [];
  private count = 0;

  /** הזמן בסרטון לא נופל בדיוק על פריים, ולכן כל ערך מתחלק בין שני השכנים */
  add(time: number, value: number): void {
    const at = time * ENV_RATE;
    const i = Math.floor(at);
    for (const [k, w] of [[i, 1 - at + i], [i + 1, at - i]]) {
      if (!this.weight[k]) this.count++;
      this.sum[k] = (this.sum[k] ?? 0) + w * value;
      this.weight[k] = (this.weight[k] ?? 0) + w;
    }
  }

  get seconds(): number { return this.count / ENV_RATE; }

  /** איפה מתחיל החלק הראשון שעוד לא נשמע. null כשהכול נשמע. */
  missing(duration: number): number | null {
    const end = Math.floor((duration - GAP) * ENV_RATE);
    const gap = Math.round(GAP * ENV_RATE);
    let run = 0;
    for (let i = 0; i < end; i++) {
      run = this.weight[i] ? 0 : run + 1;
      if (run >= gap || (run > 0 && i === end - 1 && run > gap / 2)) return Math.max(0, (i - run + 1) / ENV_RATE);
    }
    return null;
  }

  /** first בשניות: הזמן בסרטון של הערך הראשון */
  envelope(): { first: number; env: Float32Array<ArrayBuffer> } {
    const first = Math.max(0, this.weight.findIndex((w) => w > 0));
    const env = new Float32Array(this.sum.length - first);
    for (let i = 0; i < env.length; i++) {
      const w = this.weight[first + i] ?? 0;
      env[i] = w > 0.2 ? this.sum[first + i] / w : 0;
    }
    return { first: first / ENV_RATE, env };
  }

  /** בית אחד לכל ערך, ו-0 למה שלא נשמע */
  pack(): string {
    let top = 1e-9;
    for (let i = 0; i < this.sum.length; i++) if (this.weight[i] > 0.2) top = Math.max(top, this.sum[i] / this.weight[i]);
    let text = '';
    for (let i = 0; i < this.sum.length; i++) {
      text += String.fromCharCode(this.weight[i] > 0.2 ? 1 + Math.round((254 * this.sum[i]) / this.weight[i] / top) : 0);
    }
    return `${top.toPrecision(6)};${btoa(text)}`;
  }

  static unpack(packed: string): Heard {
    const h = new Heard();
    const [top, data] = packed.split(';');
    const text = atob(data);
    for (let i = 0; i < text.length; i++) {
      const v = text.charCodeAt(i);
      h.sum[i] = v ? ((v - 1) / 254) * Number(top) : 0;
      h.weight[i] = v ? 1 : 0;
      if (v) h.count++;
    }
    return h;
  }
}
