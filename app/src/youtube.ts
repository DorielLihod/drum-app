/**
 * הנגן המוטמע הרשמי של יוטיוב (IFrame Player API). רק ניגון: לא מורידים ולא מחלצים את השמע,
 * ולכן אין כאן שליטה בתופים או זיהוי קצב. המטרונום נקבע בהקשה ורץ לפי הזמן שהנגן מדווח.
 */
import type { Anchor } from './dsp/tap-grid';

export interface Video {
  id: string;
  name: string;
  bpm: number | null;
  /** איפה הקישו בסרטון, והקצב שם */
  anchors?: Anchor[];
  /** פעמות שזוהו בהאזנה, בשניות. קודמות להקשות */
  beats?: number[];
  /** בשניות. יוטיוב מדווח אותו רק אחרי שהסרטון מתחיל, ולכן הוא נשמר */
  duration?: number;
}

export class VideoError extends Error {}

const HOSTS = /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtube-nocookie\.com)$/;

/** מוצא מזהה סרטון בתוך טקסט שהודבק, גם כשיש סביב הקישור מילים */
export function videoId(text: string): string | null {
  for (const word of text.trim().split(/\s+/)) {
    let u: URL;
    try { u = new URL(/^https?:\/\//i.test(word) ? word : `https://${word}`); } catch { continue; }
    const path = u.pathname.split('/').filter(Boolean);
    const id = u.hostname === 'youtu.be' ? path[0]
      : !HOSTS.test(u.hostname) ? null
      : ['shorts', 'embed', 'live'].includes(path[0]) ? path[1]
      : u.searchParams.get('v');
    if (id && /^[\w-]{11}$/.test(id)) return id;
  }
  return null;
}

export interface YouTubePlayer {
  destroy(): void;
  getCurrentTime(): number;
  getPlaybackRate(): number;
  getPlayerState(): number;
  playVideo(): void;
  pauseVideo(): void;
  setVolume(percent: number): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getDuration(): number;
  /** לא מתועד רשמית, ולכן לא מניחים שהוא קיים */
  getVideoData?(): { title?: string };
}
interface Api {
  Player: new (el: HTMLElement, o: {
    width: string; height: string; videoId: string; playerVars: Record<string, string | number>;
    events: { onReady(e: { target: YouTubePlayer }): void; onError(e: { data: number }): void; onStateChange(e: { data: number }): void };
  }) => YouTubePlayer;
}
type YouTubeWindow = Window & { YT?: Api; onYouTubeIframeAPIReady?: () => void };

let api: Promise<Api> | null = null;

/** הקוד של יוטיוב נטען רק כשפותחים סרטון */
function loadApi(): Promise<Api> {
  api ??= new Promise<Api>((resolve, reject) => {
    const w = window as YouTubeWindow;
    const s = document.createElement('script');
    const fail = (): void => {
      clearTimeout(timer);
      api = null;
      s.remove();
      reject(new VideoError('יוטיוב לא נטען. סרטונים צריכים חיבור לאינטרנט.'));
    };
    const timer = setTimeout(fail, 20000);
    w.onYouTubeIframeAPIReady = () => { clearTimeout(timer); resolve(w.YT!); };
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = fail;
    document.head.append(s);
  });
  return api;
}

const errorText = (code: number): string =>
  code === 101 || code === 150 ? 'בעל הסרטון לא מאפשר לנגן אותו מחוץ ליוטיוב. כדאי לנסות סרטון אחר של אותו שיר.'
  : code === 100 ? 'הסרטון לא נמצא. ייתכן שנמחק או שהוא פרטי.'
  : code === 2 ? 'הקישור לסרטון לא תקין.'
  : `יוטיוב לא הצליח לנגן את הסרטון (שגיאה ${code}).`;

export async function openPlayer(el: HTMLElement, id: string, on: {
  ready(title: string | null, player: YouTubePlayer): void; playing(on: boolean): void; ended(): void; error(text: string): void;
}): Promise<YouTubePlayer> {
  const { Player } = await loadApi();
  return new Player(el, {
    width: '100%',
    height: '100%',
    videoId: id,
    playerVars: { playsinline: 1, rel: 0, hl: 'he', origin: location.origin },
    events: {
      onReady: (e) => on.ready(e.target.getVideoData?.().title || null, e.target),
      onStateChange: (e) => {
        on.playing(e.data === 1 || e.data === 3); // מנגן או טוען
        if (e.data === 0) on.ended();
      },
      onError: (e) => { on.playing(false); on.error(errorText(e.data)); },
    },
  });
}
