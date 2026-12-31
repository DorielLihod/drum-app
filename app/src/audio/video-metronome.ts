import type { TapGrid } from '../dsp/tap-grid';
import { makeClick } from './player-core';
import { VideoClock } from './video-clock';

export interface VideoTime { getCurrentTime(): number; getPlaybackRate(): number; getPlayerState(): number }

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
  volume = 0.7;
  on = false;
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

  constructor(private readonly grid: () => TapGrid) {}

  /** חייב לרוץ מתוך לחיצה, אחרת הדפדפן לא מתיר צליל */
  wake(): void {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 0.1 });
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      const shape = makeClick(this.ctx.sampleRate);
      this.click = this.ctx.createBuffer(1, shape.length, this.ctx.sampleRate);
      this.click.getChannelData(0).set(shape);
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
  }

  attach(video: VideoTime): void {
    this.detach();
    this.video = video;
    this.timer = window.setInterval(() => this.step(), EVERY);
  }

  detach(): void {
    clearInterval(this.timer);
    this.video = null;
    this.clock.reset();
    this.cancel();
    this.heard = [];
    void this.ctx?.suspend();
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
    this.gain!.gain.value = this.volume;
    const grid = this.grid();
    if (!this.on || !this.clock.locked || !grid.anchors.length || now < this.quietUntil) { this.cancel(); return; }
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
