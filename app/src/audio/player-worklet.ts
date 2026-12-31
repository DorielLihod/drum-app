import type { StereoChunk } from './format';
import { PlayerCore } from './player-core';
import type { ToWorklet, FromWorklet } from './player';

// טיפוסים של AudioWorkletGlobalScope, שאינם חלק מ-lib.dom
declare const sampleRate: number;
declare const currentTime: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor { readonly port: MessagePort }

class PlayerProcessor extends AudioWorkletProcessor {
  private readonly core = new PlayerCore(sampleRate);
  private incoming: { id: number; length: number; base: StereoChunk[]; drums: StereoChunk[] | null } | null = null;
  private blocks = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorklet>) => this.handle(e.data);
  }

  private handle(m: ToWorklet): void {
    const { core } = this;
    switch (m.type) {
      case 'begin':
        this.incoming = { id: m.id, length: m.length, base: [], drums: m.stems ? [] : null };
        return;
      case 'chunk': {
        const t = this.incoming;
        if (t?.id === m.id) (m.drums ? t.drums! : t.base)[m.index] = { l: m.l, r: m.r };
        return;
      }
      case 'commit': {
        const t = this.incoming;
        if (t?.id !== m.id) return;
        this.incoming = null;
        if (m.swap) core.swap(t);
        else core.load(t);
        break;
      }
      case 'unload': core.unload(); this.incoming = null; break;
      case 'play': core.play(m.countIn); break;
      case 'pause': core.pause(); break;
      case 'seek': core.seek(m.position); break;
      case 'drums': core.setDrums(m.gain); return;
      case 'metronome': core.setMetronome(m.gain); return;
      case 'beats': core.setBeats(m.beats, m.period); return;
      case 'free': core.startFree(); return;
      case 'speed': core.setSpeed(m.speed); return;
      case 'loop': core.setLoop(m.from, m.to); return;
      case 'master': core.setMaster(m.gain); return;
    }
    this.report(false);
  }

  private report(ended: boolean): void {
    const msg: FromWorklet = { position: this.core.reported, waiting: this.core.waiting, playing: this.core.playing, time: currentTime, ended };
    this.port.postMessage(msg);
  }

  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [l, r] = outputs[0];
    const ended = this.core.process(l, r ?? new Float32Array(l.length));
    if (ended || (this.core.playing && ++this.blocks % 64 === 0)) this.report(ended);
    return true;
  }
}

registerProcessor('drum-player', PlayerProcessor);
