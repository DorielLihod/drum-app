import { TapTempo } from '../dsp/tempo';
import { openPlayer, VideoError, videoId, type Video, type YouTubePlayer } from '../youtube';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const KEY = 'videos';
const TAP = 'הקישו כאן בקצב';

function load(): Video[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; }
}
const save = (videos: Video[]): void => localStorage.setItem(KEY, JSON.stringify(videos));

/** מסך הסרטון ורשימת הסרטונים. הסרטון לא עובר דרך הנגן של האפליקציה. */
export class VideoScreen {
  onopen: () => void = () => {};
  onclose: () => void = () => {};
  onplaying: (on: boolean) => void = () => {};
  private player: YouTubePlayer | null = null;
  private current: Video | null = null;
  private taps = new TapTempo();
  private tapReset = 0;
  /** מתקדם בכל פתיחה וסגירה, כדי שתשובה מאוחרת של יוטיוב לא תשפיע על מסך אחר */
  private turn = 0;

  constructor() {
    for (const b of document.querySelectorAll<HTMLElement>('.open-videos')) b.addEventListener('click', () => this.showList());
    $('video-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const id = videoId($<HTMLInputElement>('video-link').value);
      if (!id) {
        $('video-note').textContent = 'זה לא נראה כמו קישור לסרטון. ביוטיוב לוחצים "שיתוף" ואז "העתקת קישור", ומדביקים כאן.';
        return;
      }
      void this.open(load().find((v) => v.id === id) ?? { id, name: 'סרטון יוטיוב', bpm: null });
    });
    $('video-close').addEventListener('click', () => this.close());
    $('video-tap').addEventListener('pointerdown', (e) => {
      const bpm = this.taps.tap(e.timeStamp);
      $('video-tap').textContent = bpm ? TAP : `עוד ${4 - this.taps.count}…`;
      clearTimeout(this.tapReset);
      this.tapReset = window.setTimeout(() => { $('video-tap').textContent = TAP; }, 2500);
      if (bpm) this.update({ bpm });
    });
  }

  private showList(): void {
    $('video-note').textContent = '';
    $<HTMLInputElement>('video-link').value = '';
    this.renderList();
    $<HTMLDialogElement>('library').close();
    $<HTMLDialogElement>('videos').showModal();
  }

  private renderList(): void {
    $('video-list').replaceChildren(...load().map((v) => {
      const li = document.createElement('li');
      const pick = document.createElement('button');
      pick.className = 'pick';
      const name = document.createElement('strong');
      name.textContent = v.name;
      const info = document.createElement('span');
      info.className = 'note';
      info.textContent = v.bpm ? `${v.bpm} BPM` : 'עוד לא הוקש קצב';
      pick.append(name, info);
      pick.addEventListener('click', () => void this.open(v));
      const del = document.createElement('button');
      del.className = 'btn';
      del.textContent = 'מחיקה';
      del.addEventListener('click', () => {
        if (!del.classList.contains('danger')) {
          del.classList.add('danger');
          del.textContent = 'למחוק?';
          return;
        }
        save(load().filter((x) => x.id !== v.id));
        this.renderList();
      });
      li.append(pick, del);
      return li;
    }));
  }

  private update(patch: Partial<Video>): void {
    if (!this.current) return;
    this.current = { ...this.current, ...patch };
    const { id } = this.current;
    const videos = load();
    const at = videos.findIndex((v) => v.id === id);
    if (at >= 0) videos[at] = this.current;
    else videos.unshift(this.current);
    save(videos);
    this.render();
  }

  private render(): void {
    $('video-title').textContent = this.current?.name ?? '';
    $('video-bpm').textContent = this.current?.bpm ? String(this.current.bpm) : '–';
  }

  private async open(video: Video): Promise<void> {
    const turn = ++this.turn;
    this.current = video;
    this.taps = new TapTempo();
    $('video-tap').textContent = TAP;
    $<HTMLDialogElement>('videos').close();
    $('video-error').textContent = '';
    this.render();
    document.body.classList.add('watching');
    $('video').hidden = false;
    this.onopen();
    const spot = document.createElement('div');
    $('video-frame').replaceChildren(spot);
    try {
      const player = await openPlayer(spot, video.id, {
        // נשמר ברשימה רק סרטון שיוטיוב באמת פתח
        ready: (title) => { if (turn === this.turn) this.update(title ? { name: title } : {}); },
        playing: (on) => { if (turn === this.turn) this.onplaying(on); },
        error: (text) => { if (turn === this.turn) $('video-error').textContent = text; },
      });
      if (turn === this.turn) this.player = player;
      else player.destroy();
    } catch (e) {
      console.error(e);
      if (turn === this.turn) $('video-error').textContent = e instanceof VideoError ? e.message : 'משהו השתבש בפתיחת הסרטון.';
    }
  }

  private close(): void {
    this.turn++;
    this.player?.destroy();
    this.player = null;
    this.current = null;
    $('video-frame').replaceChildren();
    $('video').hidden = true;
    document.body.classList.remove('watching');
    this.onplaying(false);
    this.onclose();
  }
}
