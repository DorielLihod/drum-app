declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor { readonly port: MessagePort }

const BLOCK = 1024;

/** מעביר את מה שהמיקרופון שומע לחישוב הקצב, יחד עם הזמן המדויק בשעון האודיו */
class MicProcessor extends AudioWorkletProcessor {
  private block = new Float32Array(BLOCK);
  private filled = 0;
  private start = 0;
  private live = true;

  constructor() {
    super();
    this.port.onmessage = () => { this.live = false; };
  }

  process(inputs: Float32Array[][]): boolean {
    const x = inputs[0]?.[0];
    const n = x?.length ?? 128; // בלי קלט ממשיכים בשקט, כדי שהזמן לא יזוז
    if (this.filled === 0) this.start = currentFrame;
    if (x) this.block.set(x, this.filled);
    this.filled += n;
    if (this.filled >= BLOCK) {
      this.port.postMessage({ start: this.start, samples: this.block }, [this.block.buffer]);
      this.block = new Float32Array(BLOCK);
      this.filled = 0;
    }
    return this.live;
  }
}
registerProcessor('mic', MicProcessor);
