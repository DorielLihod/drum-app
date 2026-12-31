/**
 * קריאת שירים מתיקייה פרטית ב-Google Drive של המשתמש, ישירות מהטלפון אל Google.
 * ההרשאה היא לקריאה בלבד, והיא נשמרת בזיכרון ולא על הטלפון.
 */

export const DRIVE_FOLDER = 'Drum App';
/** מזהה לקוח OAuth. ציבורי מעצם טבעו, ומוגבל לכתובת של האפליקציה. ריק: הכפתורים של Drive מוסתרים. */
const CLIENT_ID: string = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '';
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const API = 'https://www.googleapis.com/drive/v3';
const HINT = 'drive-account';

export const driveEnabled = CLIENT_ID !== '';

export interface DriveFile {
  id: string;
  name: string;
  size: number;
  /** משתנה כשהקובץ מוחלף, ולכן מזהה גרסה מסוימת שלו */
  key: string;
}

export class DriveError extends Error {}

interface TokenReply { access_token?: string; expires_in?: string | number; scope?: string; error?: string }
interface GoogleAccounts {
  accounts: { oauth2: { initTokenClient(o: {
    client_id: string; scope: string; prompt: string; login_hint?: string;
    callback: (r: TokenReply) => void; error_callback: (e: { type: string }) => void;
  }): { requestAccessToken(): void } } };
}

const OFFLINE = 'אין חיבור לאינטרנט. שירים שכבר הורדו לטלפון עובדים גם בלעדיו.';
let token: { value: string; until: number } | null = null;
let library: Promise<GoogleAccounts> | null = null;

/** הקוד של Google נטען רק כשמשתמשים ב-Drive */
function loadGoogle(): Promise<GoogleAccounts> {
  library ??= new Promise<GoogleAccounts>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = () => resolve((window as unknown as { google: GoogleAccounts }).google);
    s.onerror = () => { library = null; s.remove(); reject(new DriveError(OFFLINE)); };
    document.head.append(s);
  });
  return library;
}

async function signIn(): Promise<string> {
  if (token && token.until > Date.now()) return token.value;
  const google = await loadGoogle();
  const reply = await new Promise<TokenReply>((resolve, reject) => {
    google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      prompt: '', // אישור מוצג רק בפעם הראשונה
      login_hint: localStorage.getItem(HINT) ?? undefined,
      callback: resolve,
      error_callback: (e) => reject(new DriveError(e.type === 'popup_failed_to_open'
        ? 'הדפדפן חסם את חלון ההתחברות של Google. צריך לאשר חלונות קופצים לאתר ולנסות שוב.'
        : 'ההתחברות ל-Google לא הושלמה.')),
    }).requestAccessToken();
  });
  if (!reply.access_token) throw new DriveError(`Google לא אישר את הגישה${reply.error ? ` (${reply.error})` : ''}.`);
  if (!reply.scope?.split(' ').includes(SCOPE)) throw new DriveError('צריך לסמן במסך של Google את האישור לצפות בקבצים ב-Drive.');
  token = { value: reply.access_token, until: Date.now() + (Number(reply.expires_in) - 60) * 1000 };
  return token.value;
}

async function get(path: string, params: Record<string, string>): Promise<Response> {
  const value = await signIn();
  let r: Response;
  try {
    r = await fetch(`${API}/${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${value}` } });
  } catch {
    throw new DriveError(OFFLINE);
  }
  if (r.ok) return r;
  if (r.status === 401) token = null;
  console.error('drive', r.status, await r.text().catch(() => ''));
  throw new DriveError(
    r.status === 401 ? 'ההתחברות ל-Google פגה. צריך ללחוץ שוב.'
    : r.status === 403 ? 'Google חסם את הגישה. ייתכן ש-Drive API עוד לא הופעל בפרויקט.'
    : r.status === 404 ? 'הקובץ כבר לא נמצא ב-Drive.'
    : `Google Drive החזיר שגיאה (${r.status}). אפשר לנסות שוב עוד רגע.`);
}

const FOLDER_TYPE = 'application/vnd.google-apps.folder';

export async function listDrive(): Promise<DriveFile[]> {
  const query = async (q: string, fields: string): Promise<{ id: string; name: string; size?: string; md5Checksum?: string }[]> => {
    const all = [];
    let page = '';
    do {
      const r = await (await get('files', { q, fields: `nextPageToken,files(${fields})`, pageSize: '1000', ...(page && { pageToken: page }) })).json();
      all.push(...r.files);
      page = r.nextPageToken ?? '';
    } while (page);
    return all;
  };
  const folders = await query(`name = '${DRIVE_FOLDER}' and mimeType = '${FOLDER_TYPE}' and 'me' in owners and trashed = false`, 'id,name');
  void rememberAccount();
  if (!folders.length) throw new DriveError(`אין ב-Drive תיקייה בשם ${DRIVE_FOLDER}.`);
  const inside = folders.map((f) => `'${f.id}' in parents`).join(' or ');
  const files = await query(`(${inside}) and trashed = false`, 'id,name,size,md5Checksum');
  return files
    .filter((f) => /\.(zip|mp3|wav|m4a)$/i.test(f.name))
    .map((f) => ({ id: f.id, name: f.name.normalize('NFC'), size: Number(f.size ?? 0), key: `${f.id}:${f.md5Checksum ?? ''}` }))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));
}

/** נשמר רק בטלפון, כדי שלא יהיה צורך לבחור חשבון בכל פעם */
async function rememberAccount(): Promise<void> {
  if (localStorage.getItem(HINT)) return;
  const { user } = await (await get('about', { fields: 'user(emailAddress)' })).json();
  if (user?.emailAddress) localStorage.setItem(HINT, user.emailAddress);
}

export async function downloadDrive(f: DriveFile, onProgress: (part: number) => void): Promise<File> {
  const r = await get(`files/${encodeURIComponent(f.id)}`, { alt: 'media' });
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let got = 0;
  try {
    for (const reader = r.body!.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (f.size) onProgress(Math.min(1, got / f.size));
    }
  } catch {
    throw new DriveError('ההורדה נקטעה. כדאי לבדוק את החיבור ולנסות שוב.');
  }
  if (f.size && got !== f.size) throw new DriveError('ההורדה נקטעה. כדאי לבדוק את החיבור ולנסות שוב.');
  return new File(parts, f.name);
}
