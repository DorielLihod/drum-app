/** צורת גל שאפשר לגעת ולגרור בה. הזמן זורם משמאל לימין. */
export class Waveform {
  onseek: (fraction: number) => void = () => {};
  private peaks: Uint8Array | null = null;
  private fraction = 0;
  private drag: number | null = null;
  private drawn = '';
  private loop: { from: number; to: number } | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {
    new ResizeObserver(() => this.draw(true)).observe(canvas);
    const at = (e: PointerEvent): number => {
      const b = canvas.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - b.left) / b.width));
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.peaks) return;
      canvas.setPointerCapture(e.pointerId);
      this.drag = at(e);
      this.draw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.drag === null) return;
      this.drag = at(e);
      this.draw();
    });
    canvas.addEventListener('pointerup', () => {
      if (this.drag === null) return;
      this.fraction = this.drag;
      this.drag = null;
      this.onseek(this.fraction);
    });
    canvas.addEventListener('pointercancel', () => { this.drag = null; });
    canvas.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 0.02, ArrowLeft: -0.02 }[e.key];
      if (d && this.peaks) { e.preventDefault(); this.onseek(Math.max(0, Math.min(1, this.fraction + d))); }
    });
  }

  /** המיקום שמוצג כרגע, כולל בזמן גרירה */
  get shown(): number { return this.drag ?? this.fraction; }

  setPeaks(peaks: Uint8Array | null): void {
    this.peaks = peaks;
    this.fraction = 0;
    this.draw(true);
  }

  /** קטע מסומן, כחלקים מאורך השיר */
  setLoop(loop: { from: number; to: number } | null): void {
    this.loop = loop;
    this.draw(true);
  }

  setPosition(fraction: number): void {
    this.fraction = fraction;
    this.draw();
  }

  private draw(force = false): void {
    const { canvas, peaks } = this;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    const x = Math.round(this.shown * w);
    const key = `${w},${h},${x}`;
    if (!w || !h || (!force && key === this.drawn)) return;
    this.drawn = key;
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d')!;
    if (!peaks) return;
    if (this.loop) {
      g.fillStyle = 'rgb(242 181 68 / .22)';
      g.fillRect(this.loop.from * w, 0, Math.max(2 * dpr, (this.loop.to - this.loop.from) * w), h);
    }
    const step = 5 * dpr;
    const bars = Math.floor(w / step);
    const bw = 3 * dpr;
    for (let i = 0; i < bars; i++) {
      const a = Math.floor((i / bars) * peaks.length);
      const b = Math.max(a + 1, Math.floor(((i + 1) / bars) * peaks.length));
      let m = 0;
      for (let k = a; k < b; k++) m = Math.max(m, peaks[k]);
      const bh = Math.max(bw, (m / 255) * h * 0.94);
      g.fillStyle = i * step < x ? '#f6efe4' : '#635a55';
      g.beginPath();
      g.roundRect(i * step, (h - bh) / 2, bw, bh, bw / 2);
      g.fill();
    }
    g.fillStyle = '#f2b544';
    g.beginPath();
    g.roundRect(Math.max(0, Math.min(w - 4 * dpr, x - 2 * dpr)), 0, 4 * dpr, h, 2 * dpr);
    g.fill();
  }
}
