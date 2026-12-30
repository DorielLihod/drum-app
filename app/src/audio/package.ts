import { unzip } from 'fflate';
import { SAMPLE_RATE } from './format';

/** שגיאה שההודעה שלה מוצגת למשתמש כמו שהיא */
export class ImportError extends Error {}

export const FORMAT_VERSION = 1;

export interface SongInfo {
  name: string;
  /** אורך בדגימות */
  length: number;
  bpm: number;
  confidence: number;
  beats: number[];
}

export interface SongPackage {
  info: SongInfo;
  drums: ArrayBuffer;
  rest: ArrayBuffer;
}

const REDO = 'כדאי להעביר שוב את ה-ZIP מהמחשב, או להפריד את השיר מחדש.';

export async function isZip(file: Blob): Promise<boolean> {
  const b = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return b[0] === 0x50 && b[1] === 0x4b;
}

export function parseInfo(text: string): SongInfo & { stems: { drums: string; rest: string } } {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ImportError(`הקובץ song.json ב-ZIP פגום. ${REDO}`);
  }
  if (typeof j?.formatVersion === 'number' && j.formatVersion > FORMAT_VERSION) {
    throw new ImportError('ה-ZIP נוצר בגרסה חדשה יותר של הסקריפט. צריך לרענן את האפליקציה.');
  }
  const number = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && v >= min && v <= max;
  const { name, length, bpm, beats, sampleRate, confidence } = j ?? {};
  const stems = j?.stems as { drums?: unknown; rest?: unknown } | undefined;
  const ok =
    j?.formatVersion === FORMAT_VERSION &&
    typeof name === 'string' && name.trim() !== '' &&
    number(length, SAMPLE_RATE, 1e10) && Number.isInteger(length) &&
    sampleRate === SAMPLE_RATE &&
    number(bpm, 20, 400) &&
    Array.isArray(beats) && beats.every((b, i) => number(b, 0, 1e6) && (i === 0 || b > beats[i - 1])) &&
    typeof stems?.drums === 'string' && typeof stems.rest === 'string';
  if (!ok) throw new ImportError(`חסרים ב-song.json פרטים, או שהם לא תקינים. ${REDO}`);
  return {
    name: name.normalize('NFC'), length, bpm, beats: beats as number[],
    confidence: number(confidence, 0, 1) ? confidence : 0,
    stems: { drums: stems.drums as string, rest: stems.rest as string },
  };
}

export async function readPackage(file: Blob): Promise<SongPackage> {
  let files: Record<string, Uint8Array>;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    files = await new Promise((resolve, reject) => unzip(data, (e, f) => (e ? reject(e) : resolve(f))));
  } catch {
    throw new ImportError(`ה-ZIP פגום או לא הועבר עד הסוף. ${REDO}`);
  }
  // מאפשר גם ZIP שנארז מחדש עם תיקייה בפנים
  const find = (name: string): Uint8Array | undefined => {
    const key = Object.keys(files).find((k) => k.split('/').pop() === name && !k.startsWith('__MACOSX'));
    return key === undefined ? undefined : files[key];
  };
  const json = find('song.json');
  if (!json) throw new ImportError('אין ב-ZIP קובץ song.json. צריך לבחור ZIP שהסקריפט במחשב יצר.');
  const { stems, ...info } = parseInfo(new TextDecoder().decode(json));
  const drums = find(stems.drums);
  const rest = find(stems.rest);
  if (!drums?.length || !rest?.length) throw new ImportError(`חסר ב-ZIP ערוץ ${drums?.length ? 'של שאר השיר' : 'התופים'}. ${REDO}`);
  return { info, drums: drums.slice().buffer as ArrayBuffer, rest: rest.slice().buffer as ArrayBuffer };
}
