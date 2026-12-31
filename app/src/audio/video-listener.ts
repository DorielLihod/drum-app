import { ENV_RATE, OnsetStream, type TempoResult } from '../dsp/tempo';
import { MAX_TRIP, roundTrip } from '../dsp/round-trip';
import { redetect } from '../workers/client';
import workletUrl from './mic-worklet.ts?worker&url';
import type { VideoMetronome } from './video-metronome';

export class ListenError extends Error {}

/** מרווחים לא שווים, כדי שאי אפשר יהיה לבלבל בין נקישה לבאה אחריה */
const PROBES = [0.3, 0.65, 1.12, 1.5, 2.01];
const FIRST_RESULT = 12;
const UPDATE_EVERY = 6;

/**
 * שומע את הסרטון דרך המיקרופון ומוצא את הפעמות שלו. מכל רגע נשמר רק מספר אחד, עוצמת
 * ההתקפה, ולא הצליל עצמו.
 */
export class VideoListener {
  onresult: (r: TempoResult) => void = () => {};
  private stream: MediaStream | null = null;
  private nodes: AudioNode[] = [];
  private onsets = new OnsetStream();
  private origin: number | null = null;
  /** השהיית רמקול, אוויר ומיקרופון יחד, בשניות */
  private trip: number | null = null;
  private probing: { from: number; samples: Float32Array } | null = null;
  private sum: number[] = [];
  private weight: number[] = [];
  private frames = 0;
  private analysedAt = 0;
  private busy: Promise<void> | null = null;

  constructor(private readonly metronome: VideoMetronome) {}

  /** כמה שניות מהסרטון כבר נשמעו */
  get seconds(): number { return this.frames / ENV_RATE; }

  /** מבקש את המיקרופון ומודד את ההשהיה. הסרטון צריך לעמוד בינתיים. */
  async start(quiet: () => Promise<void>): Promise<void> {
    const ctx = this.metronome.context!;
    if (!navigator.mediaDevices?.getUserMedia) throw new ListenError('הדפדפן הזה לא מאפשר להשתמש במיקרופון.');
    try {
      // העיבוד של שיחות טלפון היה מוחק דווקא את מה שיוצא מהרמקול
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      const name = (e as DOMException).name;
      throw new ListenError(name === 'NotAllowedError'
        ? 'בלי אישור למיקרופון אי אפשר לזהות את הקצב. אפשר לאשר אותו בהגדרות האתר ב-Chrome.'
        : 'המיקרופון לא זמין. ייתכן שאפליקציה אחרת משתמשת בו.');
    }
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = (e: MessageEvent<{ start: number; samples: Float32Array }>) => this.hear(e.data.start, e.data.samples);
    source.connect(node).connect(ctx.destination); // היציאה שקטה, והחיבור רק מפעיל את החישוב
    this.nodes = [source, node];
    await quiet();
    this.trip = await this.measureTrip(ctx);
  }

  private async measureTrip(ctx: AudioContext): Promise<number> {
    const rate = ctx.sampleRate;
    const from = Math.round((ctx.currentTime + 0.2) * rate);
    const probing = { from, samples: new Float32Array(Math.ceil((PROBES[PROBES.length - 1] + MAX_TRIP + 0.1) * rate)) };
    this.probing = probing;
    const at = PROBES.map((p) => Math.round(p * rate));
    const shape = this.metronome.probe(at.map((a) => (from + a) / rate));
    await new Promise((r) => setTimeout(r, (probing.samples.length / rate + 0.5) * 1000));
    this.probing = null;
    const trip = roundTrip(probing.samples, at, shape, rate);
    if (trip === null) throw new ListenError('המיקרופון לא שומע את הרמקול של הטלפון. צריך לנתק בלוטוס ואוזניות, להגביר את עוצמת המדיה ולנסות שוב.');
    return trip / rate;
  }

  private hear(start: number, samples: Float32Array): void {
    const p = this.probing;
    if (p) {
      for (let i = 0; i < samples.length; i++) {
        const at = start + i - p.from;
        if (at >= 0 && at < p.samples.length) p.samples[at] = samples[i];
      }
    }
    this.origin ??= start;
    const rate = this.metronome.context!.sampleRate;
    this.onsets.push(samples, (at, value) => {
      if (this.trip === null || this.metronome.clock.speed !== 1) return;
      const video = this.metronome.videoTime((this.origin! + at) / rate - this.trip);
      if (video !== null && video >= 0) this.keep(video * ENV_RATE, value);
    });
    if (this.seconds >= FIRST_RESULT && this.seconds - this.analysedAt >= UPDATE_EVERY && !this.busy) void this.analyse();
  }

  /** הזמן בסרטון לא נופל בדיוק על פריים, ולכן כל ערך מתחלק בין שני השכנים */
  private keep(at: number, value: number): void {
    const i = Math.floor(at);
    for (const [k, w] of [[i, 1 - at + i], [i + 1, at - i]]) {
      if ((this.weight[k] ?? 0) === 0) this.frames++;
      this.sum[k] = (this.sum[k] ?? 0) + w * value;
      this.weight[k] = (this.weight[k] ?? 0) + w;
    }
  }

  private analyse(): Promise<void> {
    this.busy ??= (async () => {
      this.analysedAt = this.seconds;
      const first = this.weight.findIndex((w) => w > 0);
      const env = new Float32Array(this.sum.length - first);
      for (let i = 0; i < env.length; i++) {
        const w = this.weight[first + i] ?? 0;
        env[i] = w > 0.2 ? this.sum[first + i] / w : 0;
      }
      try {
        const r = await redetect(env);
        if (r.beats.length >= 8) this.onresult({ ...r, beats: r.beats.map((b) => b + first / ENV_RATE) });
      } finally {
        this.busy = null;
      }
    })();
    return this.busy;
  }

  /** עוצר את המיקרופון. אם נשמע מספיק, מחשב פעם אחרונה על הכול. */
  async stop(): Promise<void> {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    for (const n of this.nodes) n.disconnect();
    this.stream = null;
    this.nodes = [];
    await this.busy;
    if (this.seconds >= FIRST_RESULT && this.seconds > this.analysedAt) await this.analyse();
  }
}
