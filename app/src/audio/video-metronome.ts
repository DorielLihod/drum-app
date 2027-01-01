import { ANALYSIS_RATE } from '../dsp/tempo';
import { makeClick } from './player-core';
import { VideoClock } from './video-clock';

/** הפעמות בזמן של הסרטון */
export interface VideoBeats { readonly empty: boolean; next(time: number): number }

export interface VideoTime { getCurrentTime(): number; getPlaybackRate(): number; getPlayerState(): number }

/** עד כמה אפשר להגביר את הנקישה מעל העוצמה הרגילה */
export const MAX_VOLUME = 3;
const EVERY = 40;
const AHEAD = 0.25;
const PLAYING = 1;

/**
 * מטרונום לצד סרטון יוטיוב. הצליל של הסרטון לא עובר באפליקציה, ולכן אין שעון משותף:
 * מתרגמים את זמן הסרטון לשעון הדף, וממנו לשעון האודיו, ומתזמנים כל נקישה מראש.
 */
export class VideoMetronome {
  /** שמיעה בפועל, אחרי כיוון ידני. חיובי: הנקישה מאוחרת יותר */
  nudge = 0;
  /** 1 זו העוצמה הרגילה, ועד MAX_VOLUME */
  volume = 1;
  on = false;
  /** בזמן האזנה למיקרופון הנקישות היו נשמעות כחלק מהשיר */
  muted = false;
  /** בזמן הקשה הנקישות שותקות, כדי שההקשה תהיה לפי השיר ולא לפיהן */
  quietUntil = 0;
  readonly clock = new VideoClock();
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private click: AudioBuffer | null = null;
  private video: VideoTime | null = null;
  private timer = 0;
  private pending: { node: AudioBufferSourceNode; at: number }[] = [];
  private upTo = -Infinity;
  /** מתי תישמע הנקישה האחרונה שלא בוטלה. מונע נקישה כפולה אחרי תיקון קטן בזמן */
  private lastClick = -Infinity;
  private seen = 0;
  private heard: number[] = [];

  constructor(private readonly grid: () => VideoBeats) {}

  /** חייב לרוץ מתוך לחיצה, אחרת הדפדפן לא מתיר צליל */
  wake(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 0.1, sampleRate: ANALYSIS_RATE });
      this.gain = this.ctx.createGain();
      // מעל העוצמה הרגילה הנקישה נדחסת ולא נחתכת. WaveShaper לא מוסיף השהיה, בניגוד ל-DynamicsCompressor
      const limiter = this.ctx.createWaveShaper();
      limiter.curve = Float32Array.from({ length: 2049 }, (_, i) => Math.tanh((i / 1024 - 1) * MAX_VOLUME));
      this.gain.connect(limiter).connect(this.ctx.destination);
      const shape = makeClick(this.ctx.sampleRate);
      this.click = this.ctx.createBuffer(1, shape.length, this.ctx.sampleRate);
      this.click.getChannelData(0).set(shape);
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  attach(video: VideoTime): void {
    this.release();
    this.video = video;
    this.timer = window.setInterval(() => this.step(), EVERY);
  }

  detach(): void {
    this.release();
    void this.ctx?.suspend();
  }

  private release(): void {
    clearInterval(this.timer);
    this.video = null;
    this.clock.reset();
    this.cancel();
    this.heard = [];
  }

  get context(): AudioContext | null { return this.ctx; }

  /** נקישות בודדות, למדידת הזמן שעובר עד שהמיקרופון שומע את הרמקול */
  probe(times: number[]): Float32Array {
    for (const at of times) {
      const node = this.ctx!.createBufferSource();
      node.buffer = this.click;
      node.connect(this.ctx!.destination);
      node.start(at);
    }
    return this.click!.getChannelData(0);
  }

  /**
   * הזמן בסרטון שנקישה שתוזמנה לרגע נתון תישמע יחד איתו. זה בדיוק ההפך מהתזמון ב-step,
   * ולכן מה שנמדד כאן יושב נכון גם אם הדפדפן מדווח לא נכון על ההשהיות. null כשאין זמן יציב.
   */
  videoTime(audio: number): number | null {
    const toAudio = this.offset();
    return toAudio === null || !this.clock.locked ? null : this.clock.at(audio - toAudio);
  }

  /** הנקישות שכבר תוזמנו מבוטלות ומחושבות מחדש, למשל אחרי שינוי בקצב */
  refresh(): void { this.cancel(); }

  private step(): void {
    const v = this.video!;
    const now = performance.now() / 1000;
    if (v.getPlayerState() === PLAYING) this.clock.add(now, v.getCurrentTime(), v.getPlaybackRate());
    else this.clock.reset();
    if (this.clock.version !== this.seen) {
      this.seen = this.clock.version;
      this.cancel();
    }
    if (!this.ctx || this.ctx.state !== 'running') { this.heard = []; return; }
    this.measure();
    this.pending = this.pending.filter((p) => p.at > this.ctx!.currentTime - 1);
    this.gain!.gain.value = this.volume / MAX_VOLUME;
    const grid = this.grid();
    if (!this.on || this.muted || !this.clock.locked || grid.empty || now < this.quietUntil) { this.cancel(); return; }
    const toAudio = this.offset();
    if (toAudio === null) return;
    const earliest = this.ctx.currentTime + 0.01;
    // הזמן בסרטון שיישמע כשנקישה שמתוזמנת לרגע מסוים תישמע
    const videoAt = (audio: number): number => this.clock.at(audio - toAudio - this.nudge);
    const until = videoAt(earliest + AHEAD);
    for (let beat = grid.next(Math.max(videoAt(earliest), this.upTo)); beat < until; beat = grid.next(beat + 0.01)) {
      const at = this.clock.when(beat) + this.nudge + toAudio;
      this.upTo = beat + 0.1;
      if (at - this.lastClick < 0.1) continue;
      this.lastClick = at;
      const node = this.ctx.createBufferSource();
      node.buffer = this.click;
      node.connect(this.gain!);
      node.start(Math.max(at, this.ctx.currentTime));
      this.pending.push({ node, at });
    }
  }

  private cancel(): void {
    const now = this.ctx?.currentTime ?? 0;
    let played = -Infinity;
    for (const p of this.pending) {
      if (p.at > now) p.node.stop();
      else played = p.at;
    }
    if (this.lastClick > now) this.lastClick = played;
    this.pending = [];
    this.upTo = -Infinity;
  }

  /** ההפרש בין שעון האודיו, כפי שנשמע ברמקול או באוזניות, לשעון הדף */
  private measure(): void {
    const ctx = this.ctx!;
    const t = ctx.getOutputTimestamp?.();
    const offset = t?.performanceTime && t.contextTime
      ? t.contextTime - t.performanceTime / 1000
      : ctx.currentTime - (ctx.outputLatency || 0) - performance.now() / 1000;
    const typical = this.offset();
    // החיבור לשמע התחלף, למשל לבלוטוס
    if (typical !== null && this.heard.length > 20 && this.heard.slice(-5).every((h) => Math.abs(h - typical) > 0.03)) {
      this.heard = [];
      this.cancel();
    }
    this.heard.push(offset);
    if (this.heard.length > 75) this.heard.shift();
  }

  private offset(): number | null {
    if (this.heard.length < 5) return null;
    return [...this.heard].sort((a, b) => a - b)[this.heard.length >> 1];
  }
}
