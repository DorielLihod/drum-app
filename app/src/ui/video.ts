import { VideoMetronome } from '../audio/video-metronome';
import { TAP_GAP, TapGrid } from '../dsp/tap-grid';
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
  /** הקשה כשהסרטון עומד: רק BPM, בלי מקום בסרטון */
  private taps = new TapTempo();
  private grid = new TapGrid();
  private metronome = new VideoMetronome(() => this.grid);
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
    $('video-tap').addEventListener('pointerdown', (e) => this.tap(e.timeStamp));

    const m = this.metronome;
    m.on = localStorage.getItem('video-metronome') !== '0';
    m.volume = Number(localStorage.getItem('video-volume') ?? 70) / 100;
    m.nudge = Number(localStorage.getItem('video-nudge') ?? 0) / 1000;
    $('video-metronome').addEventListener('click', () => {
      m.on = !m.on;
      m.wake();
      localStorage.setItem('video-metronome', String(Number(m.on)));
      this.render();
    });
    const volume = $<HTMLInputElement>('video-volume');
    volume.value = String(Math.round(m.volume * 100));
    volume.addEventListener('input', () => { m.volume = Number(volume.value) / 100; localStorage.setItem('video-volume', volume.value); });
    for (const [id, by] of [['video-earlier', -10], ['video-later', 10]] as const) {
      $(id).addEventListener('click', () => {
        const ms = Math.min(400, Math.max(-400, Math.round(m.nudge * 1000) + by));
        m.nudge = ms / 1000;
        m.refresh();
        localStorage.setItem('video-nudge', String(ms));
        this.render();
      });
    }
    $('video-shift').addEventListener('click', () => { this.grid.shiftHalf(); this.keepGrid(); });
    $('video-reset').addEventListener('click', () => {
      this.grid.clear();
      this.update({ bpm: null });
      this.keepGrid();
    });
    // נגיעה בנגן של יוטיוב לא מגיעה לכאן, ולכן מעירים את השמע בכל נגיעה אחרת במסך
    $('video').addEventListener('pointerdown', () => m.wake());
    const flash = (): void => {
      requestAnimationFrame(flash);
      if (!this.current) return;
      const at = m.clock.at(performance.now() / 1000);
      $('video-bpm').classList.toggle('beat', m.clock.locked && this.grid.anchors.length > 0 && this.grid.next(at - 0.1) <= at);
    };
    requestAnimationFrame(flash);
  }

  private tap(ms: number): void {
    const { clock } = this.metronome;
    let enough: boolean;
    let count: number;
    if (clock.locked) {
      this.metronome.quietUntil = ms / 1000 + 1.5;
      enough = this.grid.tap(clock.at(ms / 1000));
      count = this.grid.count;
      if (enough) this.keepGrid();
    } else {
      const bpm = this.taps.tap(ms);
      enough = bpm !== null;
      count = this.taps.count;
      if (bpm && !this.grid.anchors.length) this.update({ bpm });
    }
    $('video-tap').textContent = enough ? `${count} הקשות` : `עוד ${4 - count}…`;
    clearTimeout(this.tapReset);
    this.tapReset = window.setTimeout(() => { $('video-tap').textContent = TAP; }, TAP_GAP * 1000);
  }

  private keepGrid(): void {
    this.metronome.refresh();
    const { anchors } = this.grid;
    const bpm = anchors.length ? Math.round(this.grid.bpm(anchors[anchors.length - 1].at)! * 10) / 10 : this.current?.bpm ?? null;
    this.update({ bpm, anchors });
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
    const m = this.metronome;
    const tapped = this.grid.anchors.length > 0;
    $('video-metronome').setAttribute('aria-pressed', String(m.on));
    $('video-metronome').textContent = m.on ? 'מטרונום: פועל' : 'מטרונום: כבוי';
    $('video-nudge').textContent = `${Math.round(m.nudge * 1000)} ms`;
    for (const id of ['video-shift', 'video-reset']) $<HTMLButtonElement>(id).disabled = !tapped;
    $('video-help').textContent = tapped
      ? 'הנקישות מתחילות כשמפסיקים להקיש. אם הן מתרחקות מהשיר בהמשך, מקישים שוב באותו מקום וזה מתדייק.'
      : 'מפעילים את הסרטון ומקישים עם השיר, לפחות 16 פעמים. אחר כך המטרונום ממשיך לבד.';
  }

  private async open(video: Video): Promise<void> {
    const turn = ++this.turn;
    this.current = video;
    this.taps = new TapTempo();
    this.grid = new TapGrid(video.anchors ?? []);
    this.metronome.wake(); // הפתיחה היא לחיצה, ואחריה אפשר ללחוץ רק בנגן של יוטיוב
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
        ready: (title, player) => {
          if (turn !== this.turn) return;
          this.update(title ? { name: title } : {});
          this.metronome.attach(player);
        },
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
    this.metronome.detach();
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
