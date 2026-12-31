import type { TempoResult } from '../dsp/tempo';
import type { Job, JobResult } from './processing.worker';

export class ProcessingError extends Error {
  constructor(message: string, readonly quota: boolean) { super(message); }
}

function run(job: Job, transfer: Transferable[], onProgress?: (v: number) => void) {
  const worker = new Worker(new URL('./processing.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<JobResult>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<JobResult>) => {
      const r = e.data;
      if (r.type === 'progress') { onProgress?.(r.value); return; }
      worker.terminate();
      if (r.type === 'error') reject(new ProcessingError(r.message, r.quota));
      else resolve(r);
    };
    worker.onerror = (e) => { worker.terminate(); reject(new ProcessingError(e.message, false)); };
    worker.postMessage(job, transfer);
  });
  return { result, cancel: () => worker.terminate() };
}

export async function analyseTempo(mono: Float32Array<ArrayBuffer>): Promise<{ tempo: TempoResult; envelope: Float32Array<ArrayBuffer> }> {
  const r = await run({ type: 'tempo', mono }, [mono.buffer]).result;
  if (r.type !== 'tempo') throw new Error('unexpected worker reply');
  return r;
}

/** זיהוי מחדש מתוך ההתקפות ששמורות עם השיר */
export async function redetect(envelope: Float32Array<ArrayBuffer>): Promise<TempoResult> {
  const r = await run({ type: 'retempo', envelope }, []).result;
  if (r.type !== 'tempo') throw new Error('unexpected worker reply');
  return r.tempo;
}

export function separateSong(id: string, length: number, onProgress: (v: number) => void) {
  const { result, cancel } = run({ type: 'separate', id, length }, [], onProgress);
  return { done: result.then(() => undefined), cancel };
}
