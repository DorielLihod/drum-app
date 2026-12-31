import { CHUNK, type StereoChunk } from './format';

export interface Track {
  length: number;
  /** הערוץ שהסליידר לא משפיע עליו: rest, או השיר המקורי לפני ההפרדה */
  base: StereoChunk[];
  drums: StereoChunk[] | null;
}

/** נקישת מטרונום קצרה, שנשמעת היטב מעל שיר */
function makeClick(sampleRate: number): Float32Array {
  const n = Math.round(0.04 * sampleRate);
  return Float32Array.from({ length: n }, (_, i) => {
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.0005);
    return 0.6 * attack * Math.exp(-t * 130) * (Math.sin(2 * Math.PI * 1760 * t) + 0.4 * Math.sin(2 * Math.PI * 3520 * t));
  });
}

/**
 * לב הנגן. שני הערוצים נקראים תמיד מאותו מונה מיקום, ולכן לא יכולה
 * להיווצר ביניהם סטייה. רץ בתוך AudioWorklet ונבדק גם בלי דפדפן.
 */
export class PlayerCore {
  position = 0;
  playing = false;
  private track: Track | null = null;
  private nextTrack: Track | null = null;
  private seekTo = -1;
  private fade = 0;
  private drumTarget = 1;
  private drumGain = 1;
  private masterTarget = 1;
  private masterGain = 1;
  private beats: number[] = [];
  /** הפעמה הבאה שעוד לא נשמעה */
  private nextBeat = 0;
  private metroTarget = 0;
  private metroGain = 0;
  private readonly click: Float32Array;
  private clickAt = Infinity;
  /** עוצמת הנקישה הנוכחית: קבועה בספירה לאחור, ואחרת לפי הסליידר */
  private counting = false;
  private countGain = 0;
  /** דגימות שנותרו עד תחילת השיר בזמן ספירה לאחור */
  private countLeft = 0;
  private countTicks: number[] = [];
  /** אורך פעמה בדגימות, למטרונום שמנקש כשהשיר עומד */
  private period = 0;
  /** דגימות עד הנקישה הבאה כשהמטרונום מנקש לבד, או -1 */
  private freeLeft = -1;
  private readonly smooth: number;
  private readonly fadeStep: number;

  constructor(sampleRate: number) {
    this.smooth = 1 - Math.exp(-1 / (0.008 * sampleRate));
    this.click = makeClick(sampleRate);
    this.fadeStep = 1 / (0.006 * sampleRate);
  }

  load(track: Track, position = 0): void {
    this.track = track;
    this.nextTrack = null;
    this.position = Math.min(position, track.length);
    this.seekTo = -1;
    this.playing = false;
    this.fade = 0;
    this.countLeft = 0;
    this.freeLeft = -1;
    this.findBeat();
  }

  /** מחליף את המקור בערוצים המופרדים בלי לעצור. הסכום זהה, לכן אין קפיצה. */
  swap(track: Track): void {
    if (this.track && this.track.length === track.length) this.nextTrack = track;
  }

  unload(): void {
    this.track = null;
    this.nextTrack = null;
    this.playing = false;
    this.freeLeft = -1;
    this.position = 0;
  }

  play(countIn = false): void {
    if (!this.track) return;
    if (this.position >= this.track.length) this.position = 0;
    this.findBeat();
    this.countLeft = 0;
    if (countIn && !this.playing) this.startCount();
    else if (this.freeLeft >= 0) this.joinFree();
    this.freeLeft = -1;
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
    this.countLeft = 0;
  }

  /** מיקומי הפעמות בדגימות, בסדר עולה, ואורך פעמה בדגימות */
  setBeats(beats: number[], period = 0): void {
    this.beats = beats;
    this.period = period;
    this.findBeat();
  }

  setMetronome(gain: number): void {
    this.metroTarget = gain;
    if (gain === 0) this.freeLeft = -1;
  }

  /**
   * המטרונום הופעל עכשיו. כשהשיר עומד הוא מתחיל לנקש מיד, לפי הקצב.
   * כשהשיר מתנגן הפעמות כבר הוזזו אל הלחיצה, ו-now קובע אם להשמיע נקישה גם ברגע זה.
   */
  strike(now: boolean): void {
    if (this.countLeft > 0) return;
    if (!this.playing) {
      if (this.period > 0) this.freeLeft = 0;
    } else if (now) {
      this.clickAt = 0;
      this.counting = false;
      // הפעמה של הלחיצה עצמה כבר נשמעה, ולא חוזרים עליה
      while (this.beats[this.nextBeat] < this.position + this.period / 4) this.nextBeat++;
    } else return;
    this.metroGain = this.metroTarget;
  }

  /** המטרונום מנקש לבד: השיר ממתין פחות מפעמה, ונכנס כך שהפעמות שלו ממשיכות את הנקישות */
  private joinFree(): void {
    const { period, beats, nextBeat } = this;
    if (nextBeat >= beats.length) return;
    const lead = beats[nextBeat] - this.position;
    const wait = (((this.freeLeft - lead) % period) + period) % period;
    this.countLeft = Math.round(wait);
    this.countTicks = this.freeLeft < wait ? [Math.round(wait - this.freeLeft)].filter((t) => t > 0) : [];
    this.countGain = this.metroTarget;
  }

  /** דגימות עד שהשיר עצמו מתחיל, או 0 */
  get waiting(): number { return this.countLeft; }

  /** ארבע נקישות, שהבאה אחריהן בתור נופלת בדיוק על הפעמה הבאה בשיר */
  private startCount(): void {
    const { beats } = this;
    const i = Math.min(this.nextBeat, beats.length - 1);
    if (beats.length < 2) return;
    const period = i > 0 ? beats[i] - beats[i - 1] : beats[1] - beats[0];
    const lead = Math.max(0, beats[i] - this.position) % period;
    this.countLeft = Math.round(4 * period - lead);
    this.countTicks = [0, 1, 2, 3].map((k) => this.countLeft - Math.round(k * period));
    this.countGain = this.metroTarget || 0.7;
  }

  private findBeat(): void {
    let lo = 0;
    let hi = this.beats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.beats[mid] < this.position) lo = mid + 1;
      else hi = mid;
    }
    this.nextBeat = lo;
  }

  seek(position: number): void {
    if (!this.track) return;
    const p = Math.max(0, Math.min(this.track.length, Math.round(position)));
    this.countLeft = 0;
    if (this.fade > 0) this.seekTo = p;
    else this.position = p;
    this.findBeat();
  }

  /** המיקום לתצוגה: אם יש מעבר שממתין לסוף ההנמכה, היעד שלו */
  get reported(): number { return this.seekTo >= 0 ? this.seekTo : this.position; }

  setDrums(gain: number): void { this.drumTarget = gain; }
  setMaster(gain: number): void { this.masterTarget = gain; }

  /** ממלא את הפלט. מחזיר true אם השיר הסתיים במהלך הקריאה. */
  process(outL: Float32Array, outR: Float32Array): boolean {
    if (this.nextTrack) {
      // לפני ההפרדה התופים נשמעו במלואם, ומכאן העוצמה נעה חלק אל ערך הסליידר
      if (!this.track?.drums) this.drumGain = 1;
      this.track = this.nextTrack;
      this.nextTrack = null;
    }
    const t = this.track;
    let ended = false;
    for (let i = 0; i < outL.length; i++) {
      this.drumGain += (this.drumTarget - this.drumGain) * this.smooth;
      this.masterGain += (this.masterTarget - this.masterGain) * this.smooth;
      this.metroGain += (this.metroTarget - this.metroGain) * this.smooth;
      let tick = 0;
      if (this.clickAt < this.click.length) tick = this.click[this.clickAt++] * this.masterGain * (this.counting ? this.countGain : this.metroGain);
      if (this.countLeft > 0) {
        if (this.countLeft === this.countTicks[0]) { this.countTicks.shift(); this.clickAt = 0; this.counting = true; }
        this.countLeft--;
        outL[i] = outR[i] = tick;
        continue;
      }
      if (this.freeLeft >= 0) {
        if (this.freeLeft < 1) { this.clickAt = 0; this.counting = false; this.freeLeft += this.period; }
        this.freeLeft--;
      }
      const up = this.playing && this.seekTo < 0;
      this.fade = up ? Math.min(1, this.fade + this.fadeStep) : Math.max(0, this.fade - this.fadeStep);
      if (this.fade === 0 && this.seekTo >= 0) {
        this.position = this.seekTo;
        this.seekTo = -1;
        this.findBeat();
      }
      if (!t || this.fade === 0) { outL[i] = tick; outR[i] = tick; continue; }
      if (this.position >= t.length) {
        outL[i] = tick; outR[i] = tick;
        if (this.playing) { this.playing = false; ended = true; }
        this.fade = 0;
        continue;
      }
      const c = Math.floor(this.position / CHUNK);
      const o = this.position - c * CHUNK;
      const g = (this.masterGain * this.fade) / 32768;
      let l = t.base[c].l[o];
      let r = t.base[c].r[o];
      if (t.drums) {
        l += t.drums[c].l[o] * this.drumGain;
        r += t.drums[c].r[o] * this.drumGain;
      }
      // הנקישה נקבעת לפי מיקום השיר עצמו, ולכן אינה יכולה להיסחף ממנו
      if (this.position >= this.beats[this.nextBeat]) {
        this.nextBeat++;
        if (this.playing && this.metroGain > 0.001) { this.clickAt = 0; this.counting = false; }
      }
      outL[i] = l * g + tick;
      outR[i] = r * g + tick;
      this.position++;
    }
    return ended;
  }
}
