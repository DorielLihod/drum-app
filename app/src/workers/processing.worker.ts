import { separate } from '../dsp/hpss';
import { detectTempo, onsetEnvelope, type TempoResult } from '../dsp/tempo';
import { finishSeparation, isQuotaError, readChunk, writeChunk } from '../storage/db';

export type Job = { type: 'retempo'; envelope: Float32Array<ArrayBuffer> } | { type: 'tempo'; mono: Float32Array<ArrayBuffer> } | { type: 'separate'; id: string; length: number };
export type JobResult =
  | { type: 'tempo'; tempo: TempoResult; envelope: Float32Array<ArrayBuffer> }
  | { type: 'progress'; value: number }
  | { type: 'separated' }
  | { type: 'error'; quota: boolean; message: string };

const post = (r: JobResult): void => (self as unknown as Worker).postMessage(r);

self.onmessage = async (e: MessageEvent<Job>) => {
  const job = e.data;
  try {
    if (job.type === 'retempo') {
      post({ type: 'tempo', tempo: detectTempo(job.envelope), envelope: job.envelope });
      return;
    }
    if (job.type === 'tempo') {
      const envelope = onsetEnvelope(job.mono);
      post({ type: 'tempo', tempo: detectTempo(envelope), envelope });
      return;
    }
    await separate({
      length: job.length,
      read: (i) => readChunk(job.id, 'mix', i),
      write: async (i, drums, rest) => {
        await writeChunk(job.id, 'drums', i, drums);
        await writeChunk(job.id, 'rest', i, rest);
      },
      progress: (value) => post({ type: 'progress', value }),
    });
    await finishSeparation(job.id);
    post({ type: 'separated' });
  } catch (err) {
    post({ type: 'error', quota: isQuotaError(err), message: String(err) });
  }
};
