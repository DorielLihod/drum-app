/**
 * שינוי מהירות בלי לשנות את גובה הצליל, במישור הזמן.
 *
 * השיר מתנגן כמו שהוא, דגימה אחר דגימה. כדי להאט, מדי כמה עשרות אלפיות שנייה חוזרים
 * מעט אחורה ומנגנים קטע קצר שוב. כדי להאיץ, מדלגים על קטע. כאן נבחר לאן לקפוץ: למקום שבו הגל
 * נראה הכי דומה להמשך הטבעי, ורק כשאין התקפה של תוף בקטע שיחזור או ידולג. כך כל מכה
 * נשמעת בדיוק פעם אחת ונשארת חדה.
 */
export interface SpliceSizes {
  /** אורך המעבר ההדרגתי בין שני המקומות */
  fade: number;
  minJump: number;
  maxJump: number;
  /** סטייה מהקצב המבוקש שממנה מתחילים לחפש קפיצה */
  soft: number;
  /** סטייה שבה קופצים בכל מקרה */
  hard: number;
}

export const spliceSizes = (rate: number): SpliceSizes => ({
  fade: Math.round(0.012 * rate),
  minJump: Math.round(0.006 * rate),
  maxJump: Math.round(0.025 * rate),
  soft: Math.round(0.005 * rate),
  hard: Math.round(0.02 * rate),
});

const STEP = 4;
const BLOCK = 64;

export class Splicer {
  private readonly buffer: Float32Array;
  private readonly before: number;

  constructor(readonly size: SpliceSizes) {
    this.before = size.maxJump + 6 * BLOCK;
    this.buffer = new Float32Array(this.before + size.maxJump + 2 * size.fade + BLOCK);
  }

  /**
   * lag הוא כמה השיר מקדים את הקצב המבוקש (שלילי: מפגר). מחזיר את הקפיצה בדגימות, או 0
   * כשכדאי לחכות. read ממלא חלון מהשיר, ו-guard אומר אם יש פעמה בין שתי נקודות.
   */
  choose(position: number, lag: number, read: (from: number, out: Float32Array) => void, guard: (from: number, to: number) => boolean): number {
    const { fade, minJump, maxJump, hard } = this.size;
    const { buffer, before } = this;
    const back = lag > 0;
    const forced = Math.abs(lag) >= hard;
    read(position - before, buffer);
    // הקפיצה הארוכה ביותר שלא עוברת על התקפה
    let reach = maxJump;
    if (back) {
      const hit = this.lastAttack(before - maxJump, before + fade);
      if (hit >= 0) reach = Math.min(reach, before - hit - 2 * BLOCK);
      if (hit >= before) reach = 0;
    } else {
      const hit = this.firstAttack(before, before + maxJump + fade);
      if (hit >= 0) reach = Math.min(reach, hit - before - fade - BLOCK);
      while (reach >= minJump && guard(position, position + reach + fade)) reach -= minJump;
    }
    if (reach < minJump) {
      if (!forced) return 0;
      reach = maxJump;
    }

    const energyAt = (o: number): number => {
      let e = 0;
      for (let i = 0; i < fade; i += STEP) e += buffer[o + i] * buffer[o + i];
      return e;
    };
    const own = energyAt(before);
    const likeness = (jump: number, step: number): number => {
      const o = before + (back ? -jump : jump);
      let dot = 0;
      let e = 0;
      for (let i = 0; i < fade; i += step) {
        dot += buffer[before + i] * buffer[o + i];
        e += buffer[o + i] * buffer[o + i];
      }
      return dot / Math.sqrt(e * (step === STEP ? own : energyFine) + 1e-9);
    };
    let energyFine = 0;
    for (let i = 0; i < fade; i++) energyFine += buffer[before + i] * buffer[before + i];
    // בין מקומות דומים מעדיפים את זה שמחזיר את הסטייה קרוב לאפס
    const score = (jump: number, step: number): number => likeness(jump, step) - 0.4 * (Math.abs(Math.abs(lag) - jump) / maxJump);
    let best = minJump;
    let top = -Infinity;
    for (let j = minJump; j <= reach; j += STEP) {
      const s = score(j, STEP);
      if (s > top) { top = s; best = j; }
    }
    const centre = best;
    top = -Infinity;
    for (let j = Math.max(minJump, centre - STEP + 1); j <= Math.min(reach, centre + STEP - 1); j++) {
      const s = score(j, 1);
      if (s > top) { top = s; best = j; }
    }
    // עוד לא דומה מספיק: יש זמן לחכות למקום טוב יותר
    if (!forced && own > 1e-6 && top < 0.6 && Math.abs(lag) < hard * 0.7) return 0;
    return back ? -best : best;
  }

  private rise(o: number): boolean {
    const energy = (from: number): number => {
      let e = 0;
      for (let i = Math.max(1, from); i < from + BLOCK; i++) {
        const d = this.buffer[i] - this.buffer[i - 1];
        e += d * d;
      }
      return e;
    };
    const past = (energy(o - BLOCK) + energy(o - 2 * BLOCK) + energy(o - 3 * BLOCK)) / 3;
    return energy(o) > 5 * past + BLOCK * 1e-6;
  }

  private lastAttack(from: number, to: number): number {
    for (let o = to - BLOCK; o >= from; o -= BLOCK) if (this.rise(o)) return o;
    return -1;
  }

  private firstAttack(from: number, to: number): number {
    for (let o = from; o + BLOCK <= to; o += BLOCK) if (this.rise(o)) return o;
    return -1;
  }
}
