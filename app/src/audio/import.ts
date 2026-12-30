import { deleteSong, hasRoomFor, isQuotaError, putSong, writeChunk, type Song } from '../storage/db';
import { analyseTempo } from '../workers/client';
import { CHUNK, chunkCount, chunkLength, SAMPLE_RATE } from './format';

export const MAX_MINUTES = 15;
const PEAKS = 600;

/** שגיאה שההודעה שלה מוצגת למשתמש כמו שהיא */
export class ImportError extends Error {}

const NO_ROOM = 'אין מספיק מקום פנוי בטלפון לשיר הזה. אפשר למחוק שירים מהרשימה ולנסות שוב.';

function probeDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    const done = (v: number | null): void => { clearTimeout(timer); a.removeAttribute('src'); URL.revokeObjectURL(url); resolve(v); };
    const timer = setTimeout(() => done(null), 4000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : null);
    a.onerror = () => done(null);
    a.src = url;
  });
}

export async function importSong(file: File, onStep: (text: string) => void): Promise<Song> {
  const tooLong = `השיר ארוך מ-${MAX_MINUTES} דקות, וזה יותר מדי לזיכרון של טלפון. כדאי לקצר את הקובץ.`;
  if (file.size === 0) throw new ImportError('הקובץ ריק.');
  onStep('קורא את הקובץ…');
  // בדיקת אורך לפני הפענוח, כי הפענוח תופס כ-20MB לכל דקה
  const seconds = await probeDuration(file);
  if (seconds && seconds > MAX_MINUTES * 60) throw new ImportError(tooLong);

  let audio: AudioBuffer;
  try {
    audio = await new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
  } catch {
    const ext = /\.([^.]+)$/.exec(file.name)?.[1]?.toUpperCase();
    throw new ImportError(`אי אפשר לפתוח את הקובץ${ext ? ` (${ext})` : ''}. ייתכן שהוא פגום, מוגן, או בפורמט שהדפדפן לא תומך בו. מומלץ MP3, WAV או M4A.`);
  }
  const { length } = audio;
  if (length < SAMPLE_RATE) throw new ImportError('הקובץ קצר משנייה אחת.');
  if (length > MAX_MINUTES * 60 * SAMPLE_RATE) throw new ImportError(tooLong);
  if (!(await hasRoomFor(length))) throw new ImportError(NO_ROOM);

  const id = crypto.randomUUID();
  try {
    onStep('שומר בטלפון…');
    const left = audio.getChannelData(0);
    const right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
    let peak = 1;
    for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const scale = 32767 / peak; // קובץ שחורג מהטווח מונמך במקום להיחתך

    const peaks = new Uint8Array(PEAKS);
    const mono = new Float32Array(length >> 1);
    for (let c = 0; c < chunkCount(length); c++) {
      const n = chunkLength(length, c);
      const l = new Int16Array(n);
      const r = new Int16Array(n);
      for (let i = 0; i < n; i++) {
        const p = c * CHUNK + i;
        l[i] = Math.round(left[p] * scale);
        r[i] = Math.round(right[p] * scale);
        const m = (left[p] + right[p]) / (2 * peak);
        if (p >> 1 < mono.length) mono[p >> 1] += m / 2;
        const k = Math.floor((p / length) * PEAKS);
        peaks[k] = Math.max(peaks[k], Math.min(255, Math.abs(m) * 255));
      }
      await writeChunk(id, 'mix', c, { l, r });
    }

    onStep('מזהה קצב…');
    const { tempo, envelope } = await analyseTempo(mono);
    const song: Song = {
      id,
      name: file.name.replace(/\.[^.]+$/, '').normalize('NFC') || 'שיר ללא שם',
      length,
      createdAt: Date.now(),
      status: 'pending',
      tempo: { bpm: tempo.bpm, beats: tempo.beats, source: 'auto', autoBpm: tempo.bpm, confidence: tempo.confidence },
      envelope,
      peaks,
      drumGain: 1,
    };
    await putSong(song);
    return song;
  } catch (e) {
    await deleteSong(id).catch(() => {});
    throw isQuotaError(e) ? new ImportError(NO_ROOM) : e;
  }
}
