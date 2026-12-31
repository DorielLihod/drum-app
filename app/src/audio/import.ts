import { deleteSong, hasRoomFor, isQuotaError, putSong, writeChunk, type Song, type Stem } from '../storage/db';
import { TEMPO_VERSION } from '../dsp/tempo';
import { analyseTempo } from '../workers/client';
import { CHUNK, chunkCount, chunkLength, SAMPLE_RATE } from './format';
import { ImportError, isZip, readPackage } from './package';

export const MAX_MINUTES = 15;
const PEAKS = 600;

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

const TOO_LONG = `השיר ארוך מ-${MAX_MINUTES} דקות, וזה יותר מדי לזיכרון של טלפון. כדאי לקצר את הקובץ.`;

const decode = (data: ArrayBuffer): Promise<AudioBuffer> => new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(data);
const newId = (): string => crypto.randomUUID();
const right = (a: AudioBuffer): Float32Array => a.getChannelData(a.numberOfChannels > 1 ? 1 : 0);

/** צורת הגל ואות חד-ערוצי בחצי הקצב, שנאספים תוך כדי השמירה */
class Summary {
  readonly peaks = new Uint8Array(PEAKS);
  readonly mono: Float32Array<ArrayBuffer>;
  constructor(readonly length: number) { this.mono = new Float32Array(length >> 1); }
}

/** שומר ערוץ במקטעים של 16 ביט. forTempo ו-forPeaks קובעים מה הערוץ תורם לסיכום. */
async function store(id: string, stem: Stem, audio: AudioBuffer, scale: number, sum: Summary, forTempo: boolean, forPeaks: boolean): Promise<void> {
  const { length } = audio;
  const left = audio.getChannelData(0);
  const other = right(audio);
  for (let c = 0; c < chunkCount(length); c++) {
    const n = chunkLength(length, c);
    const l = new Int16Array(n);
    const r = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const p = c * CHUNK + i;
      l[i] = Math.round(left[p] * scale);
      r[i] = Math.round(other[p] * scale);
      const m = ((left[p] + other[p]) * scale) / 65536;
      if (forTempo && p >> 1 < sum.mono.length) sum.mono[p >> 1] += m / 2;
      if (forPeaks) {
        const k = Math.floor((p / length) * PEAKS);
        sum.peaks[k] = Math.max(sum.peaks[k], Math.min(255, Math.abs(m) * 255));
      }
    }
    await writeChunk(id, stem, c, { l, r });
  }
}

/** מריץ ייבוא, ומנקה אחריו אם הוא נכשל באמצע */
async function guarded(id: string, work: () => Promise<Song>): Promise<Song> {
  try {
    const song = await work();
    await putSong(song);
    return song;
  } catch (e) {
    await deleteSong(id).catch(() => {});
    throw isQuotaError(e) ? new ImportError(NO_ROOM) : e;
  }
}

export async function importSong(file: File, onStep: (text: string) => void): Promise<Song> {
  if (file.size === 0) throw new ImportError('הקובץ ריק.');
  onStep('קורא את הקובץ…');
  return (await isZip(file)) ? importPackage(file, onStep) : importAudio(file, onStep);
}

async function importAudio(file: File, onStep: (text: string) => void): Promise<Song> {
  // בדיקת אורך לפני הפענוח, כי הפענוח תופס כ-20MB לכל דקה
  const seconds = await probeDuration(file);
  if (seconds && seconds > MAX_MINUTES * 60) throw new ImportError(TOO_LONG);

  let audio: AudioBuffer;
  try {
    audio = await decode(await file.arrayBuffer());
  } catch {
    const ext = /\.([^.]+)$/.exec(file.name)?.[1]?.toUpperCase();
    throw new ImportError(`אי אפשר לפתוח את הקובץ${ext ? ` (${ext})` : ''}. ייתכן שהוא פגום, מוגן, או בפורמט שהדפדפן לא תומך בו. מומלץ MP3, WAV או M4A.`);
  }
  const { length } = audio;
  if (length < SAMPLE_RATE) throw new ImportError('הקובץ קצר משנייה אחת.');
  if (length > MAX_MINUTES * 60 * SAMPLE_RATE) throw new ImportError(TOO_LONG);
  if (!(await hasRoomFor(length, 3))) throw new ImportError(NO_ROOM);

  const id = newId();
  return guarded(id, async () => {
    onStep('שומר בטלפון…');
    let peak = 1;
    for (const x of [audio.getChannelData(0), right(audio)]) for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(x[i]));
    const sum = new Summary(length);
    await store(id, 'mix', audio, 32767 / peak, sum, true, true); // קובץ שחורג מהטווח מונמך במקום להיחתך
    onStep('מזהה קצב…');
    const { tempo, envelope } = await analyseTempo(sum.mono);
    return {
      id,
      name: file.name.replace(/\.[^.]+$/, '').normalize('NFC') || 'שיר ללא שם',
      length,
      createdAt: Date.now(),
      status: 'pending',
      separation: 'phone',
      tempo: { bpm: tempo.bpm, beats: tempo.beats, source: 'auto', autoBpm: tempo.bpm, confidence: tempo.confidence, version: TEMPO_VERSION },
      envelope,
      peaks: sum.peaks,
      drumGain: 1,
    };
  });
}

/** ZIP שהוכן בסקריפט במחשב: שני ערוצים מופרדים ו-song.json */
async function importPackage(file: File, onStep: (text: string) => void): Promise<Song> {
  const { info, drums, rest } = await readPackage(file);
  if (info.length > MAX_MINUTES * 60 * SAMPLE_RATE) throw new ImportError(TOO_LONG);
  if (!(await hasRoomFor(info.length, 2))) throw new ImportError(NO_ROOM);
  const id = newId();
  return guarded(id, async () => {
    const sum = new Summary(info.length);
    // ערוץ אחד בכל פעם, כדי שלא יהיו בזיכרון שניים מפוענחים יחד
    for (const [stem, data, text] of [['drums', drums, 'שומר את התופים…'], ['rest', rest, 'שומר את שאר השיר…']] as const) {
      onStep(text);
      let audio: AudioBuffer;
      try {
        audio = await decode(data);
      } catch {
        throw new ImportError(`הערוץ ${stem} בתוך ה-ZIP פגום. כדאי להעביר את הקובץ שוב מהמחשב.`);
      }
      if (audio.length !== info.length) throw new ImportError('האורך של הערוצים ב-ZIP לא תואם, ולכן הם לא יהיו מסונכרנים. כדאי להפריד את השיר מחדש במחשב.');
      await store(id, stem, audio, 32768, sum, stem === 'drums', stem === 'rest');
    }
    onStep('מסיים…');
    // הזיהוי כאן עדכני גם כשהסקריפט במחשב ישן. הערכים מה-ZIP נשארים כשכמעט אין בשיר תופים, כי במחשב הזיהוי אז הוא מהשיר המלא.
    const { tempo, envelope } = await analyseTempo(sum.mono);
    const { bpm, beats, confidence } = tempo.beats.length && tempo.confidence + 0.1 >= info.confidence ? tempo : info;
    return {
      id,
      name: info.name,
      length: info.length,
      createdAt: Date.now(),
      status: 'ready',
      separation: 'computer',
      tempo: { bpm, beats, source: 'auto', autoBpm: bpm, confidence, version: TEMPO_VERSION },
      envelope,
      peaks: sum.peaks,
      drumGain: 1,
    };
  });
}
