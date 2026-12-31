/**
 * הזמן בסרטון לפי שעון הדף. הנגן של יוטיוב מדווח על הזמן כמה פעמים בשנייה וברעש של
 * אלפיות שנייה, ולכן משתמשים בחציון של הדיווחים האחרונים ולא בדיווח בודד.
 */
const WINDOW = 5;
const LOCK_AFTER = 15;
/** סטייה כזו, כמה דיווחים ברצף, היא מעבר בסרטון ולא רעש */
const JUMP = 0.08;

export class VideoClock {
  private samples: { now: number; offset: number }[] = [];
  private offset = 0;
  private rate = 1;
  private strange = 0;
  /** עולה בכל מעבר, עצירה או שינוי מהירות */
  version = 0;

  /** now בשניות של הדף, video בשניות של הסרטון */
  add(now: number, video: number, rate: number): void {
    if (rate !== this.rate) { this.reset(); this.rate = rate; }
    const offset = video - rate * now;
    if (this.samples.length && Math.abs(offset - this.offset) > JUMP) {
      if (++this.strange < 3) return;
      this.reset();
    }
    this.strange = 0;
    this.samples.push({ now, offset });
    while (this.samples[0].now < now - WINDOW) this.samples.shift();
    const sorted = this.samples.map((s) => s.offset).sort((a, b) => a - b);
    this.offset = sorted[sorted.length >> 1];
  }

  reset(): void {
    if (this.samples.length) this.version++;
    this.samples = [];
    this.strange = 0;
  }

  get locked(): boolean { return this.samples.length >= LOCK_AFTER && this.strange === 0; }
  get speed(): number { return this.rate; }
  at(now: number): number { return this.offset + this.rate * now; }
  when(video: number): number { return (video - this.offset) / this.rate; }
}
