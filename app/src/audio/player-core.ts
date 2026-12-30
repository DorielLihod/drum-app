import { CHUNK, type StereoChunk } from './format';

export interface Track {
  length: number;
  /** הערוץ שהסליידר לא משפיע עליו: rest, או השיר המקורי לפני ההפרדה */
  base: StereoChunk[];
  drums: StereoChunk[] | null;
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
  private readonly smooth: number;
  private readonly fadeStep: number;

  constructor(sampleRate: number) {
    this.smooth = 1 - Math.exp(-1 / (0.008 * sampleRate));
    this.fadeStep = 1 / (0.006 * sampleRate);
  }

  load(track: Track, position = 0): void {
    this.track = track;
    this.nextTrack = null;
    this.position = Math.min(position, track.length);
    this.seekTo = -1;
    this.playing = false;
    this.fade = 0;
  }

  /** מחליף את המקור בערוצים המופרדים בלי לעצור. הסכום זהה, לכן אין קפיצה. */
  swap(track: Track): void {
    if (this.track && this.track.length === track.length) this.nextTrack = track;
  }

  unload(): void {
    this.track = null;
    this.nextTrack = null;
    this.playing = false;
    this.position = 0;
  }

  play(): void {
    if (!this.track) return;
    if (this.position >= this.track.length) this.position = 0;
    this.playing = true;
  }

  pause(): void {
    this.playing = false;
  }

  seek(position: number): void {
    if (!this.track) return;
    const p = Math.max(0, Math.min(this.track.length, Math.round(position)));
    if (this.fade > 0) this.seekTo = p;
    else this.position = p;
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
      const up = this.playing && this.seekTo < 0;
      this.fade = up ? Math.min(1, this.fade + this.fadeStep) : Math.max(0, this.fade - this.fadeStep);
      if (this.fade === 0 && this.seekTo >= 0) {
        this.position = this.seekTo;
        this.seekTo = -1;
      }
      if (!t || this.fade === 0) { outL[i] = 0; outR[i] = 0; continue; }
      if (this.position >= t.length) {
        outL[i] = 0; outR[i] = 0;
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
      outL[i] = l * g;
      outR[i] = r * g;
      this.position++;
    }
    return ended;
  }
}
