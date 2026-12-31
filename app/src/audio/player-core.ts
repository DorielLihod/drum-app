import { CHUNK, type StereoChunk } from './format';
import { Splicer, spliceSizes } from './splice';

export interface Track {
  length: number;
  /** הערוץ שהסליידר לא משפיע עליו: rest, או השיר המקורי לפני ההפרדה */
  base: StereoChunk[];
  drums: StereoChunk[] | null;
}

/** נקישת מטרונום קצרה, שנשמעת היטב מעל שיר */
export function makeClick(sampleRate: number): Float32Array {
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
  private speed = 1;
  /** בכמה דגימות השיר מקדים את המהירות המבוקשת. שינוי מהירות נעשה בקפיצות קטנות שמאפסות אותו. */
  private lag = 0;
  private retry = 0;
  private readonly splicer: Splicer;
  /** המקום הקודם בשיר, שעדיין דועך אחרי קפיצה. שני הערוצים קופצים תמיד יחד. */
  private tail = 0;
  private tailLeft = 0;
  private tailLength = 1;
  private loopFrom = 0;
  private loopTo = 0;
  private inLoop = false;
  private readonly loopFade: number;
  private readonly smooth: number;
  private readonly fadeStep: number;

  constructor(sampleRate: number) {
    this.smooth = 1 - Math.exp(-1 / (0.008 * sampleRate));
    this.click = makeClick(sampleRate);
    this.fadeStep = 1 / (0.006 * sampleRate);
    this.loopFade = Math.round(0.006 * sampleRate);
    this.splicer = new Splicer(spliceSizes(sampleRate));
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
    this.moved();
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
    this.moved();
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

  /** 1 היא המהירות המקורית */
  setSpeed(speed: number): void {
    this.speed = speed;
    if (speed === 1) this.lag = 0;
  }

  /** חזרה על קטע. to קטן או שווה ל-from מבטל. */
  setLoop(from: number, to: number): void {
    this.loopFrom = Math.max(0, Math.round(from));
    this.loopTo = Math.round(to);
    // הסוף סומן ממש עכשיו, תוך כדי ניגון: חוזרים מיד להתחלה
    this.inLoop = to > from && this.position >= from && this.position < to + CHUNK;
  }

  /** המיקום השתנה בבת אחת */
  private moved(): void {
    this.lag = 0;
    this.tailLeft = 0;
    this.inLoop = this.loopTo > this.loopFrom && this.position >= this.loopFrom && this.position < this.loopTo;
    this.findBeat();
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

  /** המטרונום מנקש לבד כשהשיר עומד. כשהשיר מתנגן הנקישות הן תמיד על הפעמות שלו, בלי קשר לרגע ההפעלה. */
  startFree(): void {
    if (this.playing || this.countLeft > 0 || !(this.period > 0)) return;
    this.freeLeft = 0;
    this.metroGain = this.metroTarget;
  }

  /** המטרונום מנקש לבד: השיר ממתין פחות מפעמה, ונכנס כך שהפעמות שלו ממשיכות את הנקישות */
  private joinFree(): void {
    const { beats, nextBeat } = this;
    const period = this.period / this.speed;
    if (nextBeat >= beats.length) return;
    const lead = (beats[nextBeat] - this.position) / this.speed;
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
    const period = (i > 0 ? beats[i] - beats[i - 1] : beats[1] - beats[0]) / this.speed;
    const lead = (Math.max(0, beats[i] - this.position) / this.speed) % period;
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
    else { this.position = p; this.moved(); }
  }

  /** המיקום לתצוגה: אם יש מעבר שממתין לסוף ההנמכה, היעד שלו */
  get reported(): number { return this.seekTo >= 0 ? this.seekTo : this.position; }

  setDrums(gain: number): void { this.drumTarget = gain; }
  setMaster(gain: number): void { this.masterTarget = gain; }

  private jump(to: number, fade: number): void {
    this.tail = this.position;
    this.tailLeft = this.tailLength = fade;
    this.position = to;
  }

  /** קפיצות בתוך השיר: חזרה לתחילת הלולאה, ותיקון המהירות */
  private steer(t: Track): void {
    const { loopFrom, loopTo, loopFade } = this;
    // מתחילים את המעבר רגע לפני הסוף, כדי שהפעמה הראשונה בלולאה תישמע במלואה
    if (this.inLoop && this.position >= loopTo - loopFade) {
      this.jump(Math.max(0, loopFrom - (loopTo - this.position)), loopFade);
      this.findBeat();
      return;
    }
    if (this.speed === 1 || this.tailLeft > 0) return;
    const { fade, soft, maxJump } = this.splicer.size;
    if (Math.abs(this.lag) < soft || --this.retry > 0) return;
    this.retry = 64;
    if (this.inLoop && this.position > loopTo - 2 * fade - maxJump) return;
    if (this.position + maxJump + 2 * fade >= t.length) return;
    const by = this.splicer.choose(this.position, this.lag, this.window, this.beatBetween);
    if (by === 0 || this.position + by < 0) return;
    this.jump(this.position + by, fade);
    this.lag += by;
    this.retry = 0;
  }

  private readonly beatBetween = (from: number, to: number): boolean => {
    const b = this.beats[this.nextBeat];
    return b >= from && b <= to;
  };

  /** מה שנשמע עכשיו, בערוץ אחד, סביב מקום מסוים */
  private readonly window = (from: number, out: Float32Array): void => {
    const t = this.track!;
    const d = this.drumGain;
    for (let i = 0; i < out.length;) {
      const p = from + i;
      if (p < 0) { out[i++] = 0; continue; }
      if (p >= t.length) { out.fill(0, i); return; }
      const c = Math.floor(p / CHUNK);
      const base = t.base[c];
      const drums = t.drums?.[c];
      for (let o = p - c * CHUNK; i < out.length && o < base.l.length; o++, i++) {
        out[i] = (base.l[o] + base.r[o] + (drums ? (drums.l[o] + drums.r[o]) * d : 0)) / 65536;
      }
    }
  };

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
        if (this.freeLeft < 1) { this.clickAt = 0; this.counting = false; this.freeLeft += this.period / this.speed; }
        this.freeLeft--;
      }
      const up = this.playing && this.seekTo < 0;
      this.fade = up ? Math.min(1, this.fade + this.fadeStep) : Math.max(0, this.fade - this.fadeStep);
      if (this.fade === 0 && this.seekTo >= 0) {
        this.position = this.seekTo;
        this.seekTo = -1;
        this.moved();
      }
      if (!t || this.fade === 0) { outL[i] = tick; outR[i] = tick; continue; }
      if (this.position >= t.length) {
        outL[i] = tick; outR[i] = tick;
        if (this.playing) { this.playing = false; ended = true; }
        this.fade = 0;
        continue;
      }
      if (this.inLoop || this.speed !== 1) this.steer(t);
      const c = Math.floor(this.position / CHUNK);
      const o = this.position - c * CHUNK;
      const g = (this.masterGain * this.fade) / 32768;
      let l = t.base[c].l[o];
      let r = t.base[c].r[o];
      if (t.drums) {
        l += t.drums[c].l[o] * this.drumGain;
        r += t.drums[c].r[o] * this.drumGain;
      }
      if (this.tailLeft > 0) {
        const w = 0.5 - 0.5 * Math.cos((Math.PI * this.tailLeft) / this.tailLength);
        const tc = Math.floor(this.tail / CHUNK);
        const to = this.tail - tc * CHUNK;
        let tl = 0;
        let tr = 0;
        if (this.tail < t.length) {
          tl = t.base[tc].l[to];
          tr = t.base[tc].r[to];
          if (t.drums) {
            tl += t.drums[tc].l[to] * this.drumGain;
            tr += t.drums[tc].r[to] * this.drumGain;
          }
        }
        l += (tl - l) * w;
        r += (tr - r) * w;
        this.tail++;
        this.tailLeft--;
      }
      // הנקישה נקבעת לפי מיקום השיר עצמו, ולכן אינה יכולה להיסחף ממנו
      if (this.position >= this.beats[this.nextBeat]) {
        this.nextBeat++;
        if (this.playing && this.metroGain > 0.001) { this.clickAt = 0; this.counting = false; }
      }
      outL[i] = l * g + tick;
      outR[i] = r * g + tick;
      this.position++;
      this.lag += 1 - this.speed;
    }
    return ended;
  }
}
