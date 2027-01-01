/**
 * חיפוש סרטונים ב-YouTube Data API v3, ישירות מהטלפון אל Google.
 * המפתח של המשתמש נשמר רק בטלפון: הקוד פתוח לכולם, וכללי יוטיוב אוסרים לשים בו מפתח.
 * יש כ-100 חיפושים ביום, ולכן מחפשים רק בלחיצה ולא בכל אות. תוצאות לא נשמרות (מותר עד 30 יום).
 */
const API = 'https://www.googleapis.com/youtube/v3';
const KEY = 'youtube-key';

export interface Found {
  id: string;
  name: string;
  channel: string;
  thumb: string;
  /** "3:45". חסר אם יוטיוב לא החזיר אותו */
  length?: string;
}

export class SearchError extends Error {
  /** badKey: הבעיה במפתח עצמו, וכדאי להציע להדביק אחר */
  constructor(message: string, readonly badKey = false) { super(message); }
}

export const searchKey = (): string | null => localStorage.getItem(KEY);

/** שומר את המפתח גם אם הודבקו סביבו רווחים. false אם זה לא נראה כמו מפתח */
export function saveSearchKey(text: string): boolean {
  const key = text.trim();
  if (!/^[\w.-]{30,}$/.test(key)) return false;
  localStorage.setItem(KEY, key);
  return true;
}

/** משך בפורמט ISO 8601, למשל PT1H2M3S. בשידור חי הוא אפס, ואז לא מציגים כלום */
export function lengthText(iso: string): string | undefined {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return undefined;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0));
  const hours = d * 24 + h;
  if (!hours && !min && !s) return undefined;
  const two = (n: number): string => String(n).padStart(2, '0');
  return hours ? `${hours}:${two(min)}:${two(s)}` : `${min}:${two(s)}`;
}

interface ErrorReply { error?: { message?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] } }

export function searchError(status: number, reply: ErrorReply | null): SearchError {
  const e = reply?.error;
  const reasons = [...(e?.details ?? []), ...(e?.errors ?? [])].map((x) => x.reason ?? '');
  const has = (...names: string[]): boolean => names.some((n) => reasons.includes(n));
  if (has('quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'RATE_LIMIT_EXCEEDED') || status === 429)
    return new SearchError('נגמרו החיפושים להיום. המכסה מתאפסת בערך ב-10:00 בבוקר שעון ישראל. בינתיים אפשר להדביק קישור.');
  if (has('API_KEY_INVALID', 'keyInvalid', 'API_KEY_EXPIRED', 'keyExpired'))
    return new SearchError('Google לא מכיר את המפתח. כדאי להעתיק אותו שוב ולהדביק כאן. מפתח חדש מתחיל לעבוד אחרי כמה דקות.', true);
  if (has('API_KEY_HTTP_REFERRER_BLOCKED', 'ipRefererBlocked'))
    return new SearchError(`המפתח לא מאשר את הכתובת של האפליקציה. ב-Google Cloud, תחת Websites, מוסיפים ${location.origin} וגם ${location.origin}/*`, true);
  if (has('SERVICE_DISABLED', 'accessNotConfigured'))
    return new SearchError('צריך להפעיל את YouTube Data API v3 בפרויקט ב-Google Cloud (כפתור Enable). אחרי ההפעלה מחכים כמה דקות.');
  if (has('API_KEY_SERVICE_BLOCKED'))
    return new SearchError('המפתח לא מאשר חיפוש ביוטיוב. ב-Google Cloud, תחת API restrictions, מסמנים YouTube Data API v3.', true);
  return new SearchError(`החיפוש נכשל (שגיאה ${status}). אפשר לנסות שוב, או להדביק קישור.`);
}

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${API}/${path}?${new URLSearchParams({ ...params, key: searchKey() ?? '' })}`, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new SearchError('אין תשובה מיוטיוב. חיפוש צריך חיבור לאינטרנט.');
  }
  const reply = await r.json().catch(() => null);
  if (!r.ok || !reply) throw searchError(r.status, reply);
  return reply as T;
}

/** יוטיוב מחזיר כותרות עם קודים כמו &#39; */
const plain = (text: string): string => new DOMParser().parseFromString(text, 'text/html').documentElement.textContent ?? '';

interface SearchReply { items?: { id: { videoId?: string }; snippet: { title: string; channelTitle: string; thumbnails: Record<string, { url: string } | undefined> } }[] }

export async function searchVideos(q: string): Promise<Found[]> {
  const { items = [] } = await get<SearchReply>('search', {
    part: 'snippet', type: 'video', maxResults: '10', q, regionCode: 'IL',
    videoEmbeddable: 'true', videoSyndicated: 'true', // רק סרטונים שמותר לנגן מחוץ ליוטיוב
  });
  const found = items.flatMap(({ id, snippet: s }): Found[] => (id.videoId ? [{
    id: id.videoId, name: plain(s.title), channel: plain(s.channelTitle), thumb: (s.thumbnails.medium ?? s.thumbnails.default)?.url ?? '',
  }] : []));
  if (!found.length) return found;
  try { // האורך עוזר לבחור, אבל אפשר גם בלעדיו
    const r = await get<{ items?: { id: string; contentDetails?: { duration?: string } }[] }>('videos', { part: 'contentDetails', id: found.map((f) => f.id).join(',') });
    const lengths = new Map(r.items?.map((v) => [v.id, lengthText(v.contentDetails?.duration ?? '')]));
    for (const f of found) f.length = lengths.get(f.id);
  } catch (e) { console.warn(e); }
  return found;
}
