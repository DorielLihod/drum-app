import { chunkCount, SAMPLE_RATE, type StereoChunk } from './format';
import workletUrl from './player-worklet.ts?worker&url';

type Pcm = Int16Array<ArrayBuffer>;
export type ToWorklet =
  | { type: 'begin'; id: number; length: number; stems: boolean }
  | { type: 'chunk'; id: number; drums: boolean; index: number; l: Pcm; r: Pcm }
  | { type: 'commit'; id: number; swap: boolean }
  | { type: 'seek'; position: number }
  | { type: 'drums' | 'master' | 'metronome'; gain: number }
  | { type: 'beats'; beats: number[]; period: number }
  | { type: 'speed'; speed: number }
  | { type: 'loop'; from: number; to: number }
  | { type: 'play'; countIn: boolean }
  | { type: 'pause' | 'unload' | 'free' };
export interface FromWorklet { position: number; waiting: number; playing: boolean; time: number; ended: boolean }

export interface TrackSource {
  length: number;
  stems: boolean;
  read(part: 'base' | 'drums', index: number): Promise<StereoChunk>;
}

/**
 * כמה שניות של שמע מוכנות מראש. עם 'playback' כרום באנדרואיד מכין רק כ-23ms, וכל עיכוב קצר
 * בטלפון נשמע כקפיצה בשיר. המחיר: עצירה ושינוי עוצמה נשמעים באיחור של שבריר שנייה.
 */
const CUSHION = 0.1;

interface PlaybackStats { underrunEvents: number; underrunDuration: number }

/** הצד של ה-UI: יוצר את ה-AudioContext, מזרים אליו מקטעים ועוקב אחרי המיקום. */
export class Player {
  onchange: () => void = () => {};
  playing = false;
  /** המטרונום מנקש לבד, כשהשיר עומד */
  ticking = false;
  length = 0;
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private ready: Promise<AudioWorkletNode> | null = null;
  private last: FromWorklet = { position: 0, waiting: 0, playing: false, time: 0, ended: false };
  private loadId = 0;
  private loading: Promise<boolean> = Promise.resolve(false);
  private suspendTimer = 0;
  private beats: number[] = [];
  private period = 0;
  private rate = 1;
  private loop = { from: 0, to: 0 };
  private gains = { drums: 1, master: 1, metronome: 0 };

  private init(): Promise<AudioWorkletNode> {
    this.ready ??= (async () => {
      // באייפון: ניגון שלא מושתק על ידי מתג השקט
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      const ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: CUSHION });
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'drum-player', { numberOfInputs: 0, outputChannelCount: [2] });
      node.port.onmessage = (e: MessageEvent<FromWorklet>) => {
        this.last = e.data;
        if (e.data.ended) {
          this.playing = false;
          this.suspendSoon();
          this.onchange();
        }
      };
      node.connect(ctx.destination);
      // שיחה נכנסת או אפליקציה אחרת עצרו את האודיו: מציגים עצירה, והמשך בלחיצה
      ctx.addEventListener('statechange', () => {
        if (this.playing && ctx.state !== 'running') {
          this.pause();
        } else if (this.ticking && ctx.state !== 'running') {
          this.stopTicking();
        }
      });
      this.node = node;
      this.send({ type: 'drums', gain: this.gains.drums });
      this.send({ type: 'master', gain: this.gains.master });
      this.send({ type: 'metronome', gain: this.gains.metronome });
      this.send({ type: 'beats', beats: this.beats, period: this.period });
      this.send({ type: 'speed', speed: this.rate });
      this.send({ type: 'loop', ...this.loop });
      return node;
    })();
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }

  private send(m: ToWorklet, transfer: Transferable[] = []): void {
    this.node?.port.postMessage(m, transfer);
  }

  /** טוען שיר. עם swap מחליף את המקור בערוצים המופרדים בלי לעצור. */
  load(source: TrackSource, swap = false): Promise<boolean> {
    const done = this.transfer(source, swap);
    if (!swap) this.loading = done;
    return done;
  }

  private async transfer(source: TrackSource, swap: boolean): Promise<boolean> {
    const id = ++this.loadId;
    await this.init();
    if (id !== this.loadId) return false;
    if (!swap) {
      this.playing = false;
      this.ticking = false;
      this.send({ type: 'unload' });
      this.last = { position: 0, waiting: 0, playing: false, time: 0, ended: false };
      this.length = source.length;
    }
    this.send({ type: 'begin', id, length: source.length, stems: source.stems });
    for (let index = 0; index < chunkCount(source.length); index++) {
      for (const part of source.stems ? (['base', 'drums'] as const) : (['base'] as const)) {
        const { l, r } = await source.read(part, index);
        if (id !== this.loadId) return false;
        this.send({ type: 'chunk', id, drums: part === 'drums', index, l, r }, [l.buffer, r.buffer]);
      }
    }
    this.send({ type: 'commit', id, swap });
    this.onchange();
    return true;
  }

  unload(): void {
    this.loadId++;
    this.pause();
    this.ticking = false;
    this.send({ type: 'unload' });
    this.length = 0;
  }

  async play(countIn = false): Promise<void> {
    clearTimeout(this.suspendTimer);
    const resumed = this.ctx?.resume(); // לפני כל המתנה, כדי שזה עדיין ייחשב חלק מהלחיצה
    // לחיצה בזמן שהשיר עוד נטען: ממתינים, אחרת הנגן יציג ניגון בלי צליל
    if (!(await this.loading.catch(() => false)) || !this.ctx || !this.length) return;
    await (resumed ?? this.ctx.resume());
    this.last = { ...this.last, time: this.ctx.currentTime, playing: true };
    if (this.last.position >= this.length) this.last.position = 0;
    this.playing = true;
    this.ticking = false;
    this.send({ type: 'play', countIn });
    this.onchange();
  }

  pause(): void {
    if (!this.playing) return;
    this.last = { ...this.last, position: this.position, playing: false };
    this.playing = false;
    this.send({ type: 'pause' });
    this.suspendSoon();
    this.onchange();
  }

  private suspendSoon(): void {
    clearTimeout(this.suspendTimer);
    this.suspendTimer = window.setTimeout(() => {
      if (!this.playing && !this.ticking) void this.ctx?.suspend();
    }, 1000);
  }

  seek(position: number): void {
    const p = Math.max(0, Math.min(this.length, position));
    this.last = { ...this.last, position: p, waiting: 0, time: this.ctx?.currentTime ?? 0 };
    this.send({ type: 'seek', position: p });
  }

  /** כשהשיר עומד, המטרונום מנקש לבד החל מעכשיו */
  async startTicking(): Promise<void> {
    if (this.playing) return;
    clearTimeout(this.suspendTimer);
    this.ticking = true;
    const resumed = this.ctx?.resume();
    if (!(await this.loading.catch(() => false)) || !this.length) { this.ticking = false; return; }
    await (resumed ?? this.ctx?.resume());
    if (!this.ticking || this.playing) return; // כובה, או שהשיר הופעל בינתיים
    this.send({ type: 'free' });
    this.onchange();
  }

  stopTicking(): void {
    if (!this.ticking) return;
    this.ticking = false;
    this.send({ type: 'metronome', gain: 0 });
    this.send({ type: 'metronome', gain: this.gains.metronome });
    this.suspendSoon();
    this.onchange();
  }

  /** ההשהיה בשניות בין הנגן לאוזן, לפי דיווח הדפדפן */
  get outputLatency(): number { return this.ctx?.outputLatency || 0; }

  /** כמה פעמים השמע לא היה מוכן בזמן, לפי הדפדפן. null כשהדפדפן לא מודד. */
  get dropouts(): number | null {
    const stats = (this.ctx as unknown as { playbackStats?: PlaybackStats } | null)?.playbackStats;
    return stats ? stats.underrunEvents : null;
  }

  setGain(which: 'drums' | 'master' | 'metronome', gain: number): void {
    this.gains[which] = gain;
    this.send({ type: which, gain });
  }

  /** 1 היא המהירות המקורית. גובה הצליל לא משתנה. */
  setSpeed(speed: number): void {
    this.last = { ...this.last, position: this.position, waiting: 0, time: this.ctx?.currentTime ?? 0 };
    this.rate = speed;
    this.send({ type: 'speed', speed });
  }

  /** חזרה על קטע, בדגימות. null מבטל. */
  setLoop(loop: { from: number; to: number } | null): void {
    this.loop = loop ? { from: Math.round(loop.from), to: Math.round(loop.to) } : { from: 0, to: 0 };
    this.send({ type: 'loop', ...this.loop });
  }

  /** המקום בשיר שנשמע ברגע זה, בדגימות: מה שהנגן כבר שלח פחות מה שעוד בדרך לאוזן */
  get heard(): number {
    return this.playing ? Math.max(0, this.position - this.outputLatency * this.rate * SAMPLE_RATE) : this.position;
  }

  /** מיקומי הפעמות בשניות, למטרונום ולספירה לאחור */
  setBeats(seconds: number[], bpm: number): void {
    this.beats = seconds.map((s) => Math.max(0, Math.round(s * SAMPLE_RATE)));
    this.period = (60 / bpm) * SAMPLE_RATE;
    this.send({ type: 'beats', beats: this.beats, period: this.period });
  }

  /** המיקום הנוכחי בדגימות, לפי שעון האודיו */
  get position(): number {
    const { position, waiting, playing, time } = this.last;
    if (!playing || !this.ctx) return position;
    const passed = (this.ctx.currentTime - time) * SAMPLE_RATE - waiting; // בספירה לאחור השיר עוד עומד
    const now = position + Math.max(0, passed) * this.rate;
    const { from, to } = this.loop;
    if (to > from && position >= from && position < to && now >= to) return from + ((now - from) % (to - from));
    return Math.min(this.length, now);
  }
}
