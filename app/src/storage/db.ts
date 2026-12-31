import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { StereoChunk } from '../audio/format';

export interface SongTempo {
  bpm: number;
  beats: number[];
  source: 'auto' | 'manual';
  autoBpm: number;
  confidence: number;
  /** גרסת הזיהוי שחישבה את הפעמות. חסר בשירים ישנים */
  version?: number;
}

export interface Loop { from: number; to: number }

export interface Song {
  id: string;
  name: string;
  /** אורך בדגימות */
  length: number;
  createdAt: number;
  /** pending: נשמר רק המקור (mix). ready: נשמרו drums ו-rest */
  status: 'pending' | 'ready';
  /** איפה השיר הופרד: בטלפון (HPSS) או במחשב (AI) */
  separation: 'phone' | 'computer';
  tempo: SongTempo;
  envelope: Float32Array<ArrayBuffer>;
  peaks: Uint8Array<ArrayBuffer>;
  drumGain: number;
  /** מהירות הניגון. חסר: 1 */
  speed?: number;
  /** קטעים לחזרה, בשניות */
  loops?: Loop[];
  /** הקטע הפעיל ברשימה, אם יש */
  loop?: number | null;
  /** הקובץ ב-Google Drive שממנו השיר הורד */
  driveKey?: string;
}

export type Stem = 'mix' | 'drums' | 'rest';

interface Schema extends DBSchema {
  songs: { key: string; value: Song };
  chunks: { key: [string, Stem, number]; value: StereoChunk };
  settings: { key: string; value: number };
}

let db: Promise<IDBPDatabase<Schema>> | null = null;
const open = (): Promise<IDBPDatabase<Schema>> => {
  db ??= openDB<Schema>('drum-app', 1, {
    upgrade(d) {
      d.createObjectStore('songs', { keyPath: 'id' });
      d.createObjectStore('chunks');
      d.createObjectStore('settings');
    },
  });
  return db;
};

const stemRange = (id: string, stem: Stem): IDBKeyRange => IDBKeyRange.bound([id, stem, 0], [id, stem, Infinity]);

export const isQuotaError = (e: unknown): boolean => e instanceof DOMException && e.name === 'QuotaExceededError';

export async function listSongs(): Promise<Song[]> {
  return (await (await open()).getAll('songs')).sort((a, b) => b.createdAt - a.createdAt);
}
export const getSong = async (id: string): Promise<Song | undefined> => (await open()).get('songs', id);
export const putSong = async (song: Song): Promise<void> => { await (await open()).put('songs', song); };

/** מעדכן שדות בתוך טרנזקציה אחת, כדי שה-Worker והממשק לא ידרסו זה את זה. */
export async function updateSong(id: string, patch: Partial<Song>): Promise<void> {
  const tx = (await open()).transaction('songs', 'readwrite');
  const song = await tx.store.get(id);
  if (song) await tx.store.put({ ...song, ...patch });
  await tx.done;
}

export async function deleteSong(id: string): Promise<void> {
  const tx = (await open()).transaction(['songs', 'chunks'], 'readwrite');
  void tx.objectStore('songs').delete(id);
  for (const s of ['mix', 'drums', 'rest'] as const) void tx.objectStore('chunks').delete(stemRange(id, s));
  await tx.done;
}

export async function writeChunk(id: string, stem: Stem, i: number, chunk: StereoChunk): Promise<void> {
  await (await open()).put('chunks', chunk, [id, stem, i]);
}
export async function readChunk(id: string, stem: Stem, i: number): Promise<StereoChunk> {
  const c = await (await open()).get('chunks', [id, stem, i]);
  if (!c) throw new Error(`missing chunk ${stem}/${i}`);
  return c;
}

/** ההפרדה הסתיימה: מסמן מוכן ומוחק את המקור באותה טרנזקציה. */
export async function finishSeparation(id: string): Promise<void> {
  const tx = (await open()).transaction(['songs', 'chunks'], 'readwrite');
  const song = await tx.objectStore('songs').get(id);
  if (song) {
    void tx.objectStore('songs').put({ ...song, status: 'ready' });
    void tx.objectStore('chunks').delete(stemRange(id, 'mix'));
  }
  await tx.done;
}

/** מוחק שאריות של ייבוא שנקטע, למשל כשהאפליקציה נסגרה באמצע. */
export async function cleanOrphans(): Promise<void> {
  const d = await open();
  const known = new Set(await d.getAllKeys('songs'));
  const ids = new Set((await d.getAllKeys('chunks')).map((k) => k[0]));
  for (const id of ids) if (!known.has(id)) await deleteSong(id);
}

export const getSetting = async (key: string, fallback: number): Promise<number> =>
  (await (await open()).get('settings', key)) ?? fallback;
export const setSetting = async (key: string, value: number): Promise<void> => { await (await open()).put('settings', value, key); };

/** כל ערוץ תופס 4 בתים לדגימה. בזמן הפרדה בטלפון שמורים יחד המקור ושני הערוצים. */
export async function hasRoomFor(length: number, stems: number): Promise<boolean> {
  const est = await navigator.storage?.estimate?.();
  if (!est?.quota) return true;
  return est.quota - (est.usage ?? 0) > length * 4 * stems;
}
