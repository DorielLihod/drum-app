import { VideoMetronome } from '../audio/video-metronome';
import { ListenError, VideoListener } from '../audio/video-listener';
import { BeatList } from '../dsp/beat-list';
import { Heard } from '../dsp/heard';
import { TAP_GAP, TapGrid } from '../dsp/tap-grid';
import { LOW_CONFIDENCE, MAX_BPM, MIN_BPM, TapTempo } from '../dsp/tempo';
import { fillRange } from './range';
import { openPlayer, VideoError, videoId, type Video, type YouTubePlayer } from '../youtube';
import { saveSearchKey, SearchError, searchKey, searchVideos, type Found } from '../youtube-search';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const KEY = 'videos';
const HEARD = 'heard-';
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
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
  /** עוצמת הסרטון, באחוזים */
  private sound = 100;
  private metronome = new VideoMetronome(() => this.beats ?? this.grid);
  /** פעמות שזוהו בהאזנה. כשיש כאלה הן קובעות, ולא ההקשות */
  private beats: BeatList | null = null;
  private listener: VideoListener | null = null;
  /** מה שנשמע מהסרטון, גם בהאזנות קודמות */
  private heard = new Heard();
  private stage = '';
  private unsure = false;
  private tapReset = 0;
  /** מתקדם בכל פתיחה וסגירה, כדי שתשובה מאוחרת של יוטיוב לא תשפיע על מסך אחר */
  private turn = 0;

  private found: Found[] = [];
  /** מתקדם בכל חיפוש, כדי שתשובה מאוחרת לא תחליף חיפוש חדש יותר */
  private searches = 0;

  constructor() {
    for (const b of document.querySelectorAll<HTMLElement>('.open-videos')) b.addEventListener('click', () => this.showList());
    $('video-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = $<HTMLInputElement>('video-link').value.trim();
      if (!text) return;
      const id = videoId(text);
      if (id) {
        this.found = [];
        void this.open(load().find((v) => v.id === id) ?? { id, name: 'סרטון יוטיוב', bpm: null });
      } else if (/^https?:|youtu\.?be/i.test(text) && !/\s/.test(text)) {
        $('video-note').textContent = 'זה לא נראה כמו קישור לסרטון. אפשר לחפש לפי שם השיר, או ללחוץ ביוטיוב "שיתוף" ואז "העתקת קישור", ולהדביק כאן.';
      } else void this.search(text);
    });
    // ניקוי התיבה מחזיר לרשימה השמורה
    $('video-link').addEventListener('input', () => { if (!$<HTMLInputElement>('video-link').value) this.clearSearch(); });
    $('video-key').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $<HTMLInputElement>('video-key-input');
      if (!saveSearchKey(input.value)) {
        $('video-note').textContent = 'זה לא נראה כמו מפתח. מעתיקים אותו מ-Google Cloud עם כפתור ההעתקה ומדביקים כאן.';
        return;
      }
      input.value = '';
      $('video-key').hidden = true;
      $('video-note').textContent = 'המפתח נשמר.';
      const text = $<HTMLInputElement>('video-link').value.trim();
      if (text) void this.search(text);
    });
    $('video-close').addEventListener('click', () => this.close());
    $('video-tap').addEventListener('pointerdown', (e) => this.tap(e.timeStamp));

    const m = this.metronome;
    m.on = localStorage.getItem('video-metronome') !== '0';
    $('video-metronome').addEventListener('click', () => {
      m.on = !m.on;
      m.wake();
      localStorage.setItem('video-metronome', String(Number(m.on)));
      this.render();
    });
    for (const [id, set] of [['video-volume', (v: number) => { m.volume = v / 100; }], ['video-sound', (v: number) => { this.sound = v; this.applySound(); }]] as const) {
      const slider = $<HTMLInputElement>(id);
      const apply = (): void => { set(Number(slider.value)); $(`${id}-value`).textContent = `${slider.value}%`; };
      slider.value = localStorage.getItem(id) ?? slider.value;
      slider.addEventListener('input', () => { apply(); localStorage.setItem(id, slider.value); });
      apply();
      fillRange(slider);
    }
    // באייפון העוצמה נעולה, והנגן של יוטיוב לא מדווח על זה. בודקים על נגן ריק
    const test = document.createElement('video');
    test.volume = 0.5;
    const locked = test.volume !== 0.5;
    $<HTMLInputElement>('video-sound').disabled = locked;
    $('video-locked').hidden = !locked;
    for (const [id, by] of [['video-earlier', -10], ['video-later', 10]] as const) {
      $(id).addEventListener('click', () => {
        const ms = Math.min(400, Math.max(-400, Math.round(m.nudge * 1000) + by));
        m.nudge = ms / 1000;
        m.refresh();
        localStorage.setItem(this.nudgeKey, String(ms));
        this.render();
      });
    }
    $('video-listen').addEventListener('click', () => void (this.listener ? this.stopListening() : this.listen()));
    $('video-shift').addEventListener('click', () => {
      if (this.beats) this.keepBeats((b) => b.shiftHalf());
      else { this.grid.shiftHalf(); this.keepGrid(); }
    });
    $('video-half').addEventListener('click', () => { if (this.beats && this.beats.bpm / 2 >= MIN_BPM) this.keepBeats((b) => b.halve()); });
    $('video-double').addEventListener('click', () => { if (this.beats && this.beats.bpm * 2 <= MAX_BPM) this.keepBeats((b) => b.double()); });
    $('video-reset').addEventListener('click', () => {
      this.grid.clear();
      this.beats = null;
      this.unsure = false;
      this.forgetHeard();
      this.update({ bpm: null });
      this.keepGrid();
    });
    // נגיעה בנגן של יוטיוב לא מגיעה לכאן, ולכן מעירים את השמע בכל נגיעה אחרת במסך
    $('video').addEventListener('pointerdown', () => m.wake());
    const flash = (): void => {
      requestAnimationFrame(flash);
      if (!this.current) return;
      if (this.listener) this.renderListening();
      const at = m.clock.at(performance.now() / 1000);
      $('video-bpm').classList.toggle('beat', m.clock.locked && !this.active.empty && this.active.next(at - 0.1) <= at);
    };
    requestAnimationFrame(flash);
  }

  /** בזמן האזנה הסרטון בעוצמה מלאה, כדי שהמיקרופון ישמע אותו */
  private applySound(): void { this.player?.setVolume(this.listener ? 100 : this.sound); }

  private get active(): BeatList | TapGrid { return this.beats ?? this.grid; }

  /** בהקשה הכיוון מתקן את היד, ובהאזנה רק את הבלוטוס. לכן הם נשמרים בנפרד. */
  private get nudgeKey(): string { return this.beats ? 'video-nudge-heard' : 'video-nudge'; }

  private forgetHeard(): void {
    this.heard = new Heard();
    if (this.current) localStorage.removeItem(HEARD + this.current.id);
  }

  private async listen(): Promise<void> {
    const { player, metronome, turn } = this;
    if (!player) return;
    if (this.coverage().full) this.forgetHeard(); // זיהוי מחדש מתחיל מאפס
    metronome.wake();
    const listener = new VideoListener(metronome, this.heard);
    this.listener = listener;
    this.applySound();
    metronome.muted = true;
    $('video-error').textContent = '';
    this.stage = 'מבקש את המיקרופון…';
    this.render();
    listener.onresult = (r) => {
      if (turn !== this.turn) return;
      this.beats = new BeatList(r.beats);
      this.unsure = r.confidence < LOW_CONFIDENCE;
      this.keepBeats();
    };
    try {
      await listener.start(async () => {
        this.stage = 'בודק שהמיקרופון שומע את הרמקול. יישמעו כמה נקישות…';
        player.pauseVideo();
        await new Promise((r) => setTimeout(r, 600));
      });
      if (this.listener !== listener) return;
      this.stage = '';
      // ממשיכים מהמקום הראשון שעוד לא נשמע, קצת לפניו
      player.seekTo(Math.max(0, (this.heard.missing(this.duration) ?? 0) - 1), true);
      player.playVideo();
    } catch (e) {
      if (this.listener !== listener) return;
      console.error(e);
      await this.stopListening();
      $('video-error').textContent = e instanceof ListenError ? e.message : 'משהו השתבש בהאזנה. אפשר לנסות שוב.';
    }
  }

  private async stopListening(): Promise<void> {
    const { listener } = this;
    const id = this.current?.id;
    this.listener = null;
    await listener?.stop();
    this.saveHeard(id);
    if (this.listener) return; // בינתיים התחילה האזנה חדשה
    this.metronome.muted = false;
    this.applySound();
    if (this.current) this.render();
  }

  private saveHeard(id: string | undefined): void {
    if (!id || this.current?.id !== id || !this.heard.seconds) return;
    try { localStorage.setItem(HEARD + id, this.heard.pack()); } catch (e) { console.error(e); } // אין מקום: פשוט אי אפשר להמשיך אחר כך
  }

  private get duration(): number { return this.player?.getDuration() || this.current?.duration || 0; }

  /** כמה נשמע מתוך השיר, ואם זה מספיק כדי שהנקישה לא תתרחק */
  private coverage(): { text: string; full: boolean } {
    const total = this.duration;
    const full = total > 0 && this.heard.missing(total) === null;
    return { text: total ? `${clock(Math.min(this.heard.seconds, total))} מתוך ${clock(total)}` : clock(this.heard.seconds), full };
  }

  private renderListening(): void {
    const { text: progress, full } = this.coverage();
    if (full && !this.stage) return void this.stopListening();
    const { locked, speed } = this.metronome.clock;
    const text = this.stage
      || (speed !== 1 ? 'ההאזנה עובדת רק במהירות רגילה. צריך להחזיר את הסרטון ל-1.'
        : !locked ? 'מחכה לסרטון. אם הוא לא מתנגן, מפעילים אותו בנגן.'
        : 'מאזין. נותנים לשיר לנגן עד הסוף, בלי לתופף. ההאזנה נעצרת לבד.');
    if ($('video-help').textContent !== text) $('video-help').textContent = text;
    const button = `עצירה · נשמעו ${progress}`;
    if ($('video-listen').textContent !== button) $('video-listen').textContent = button;
  }

  private keepBeats(change: (b: BeatList) => void = () => {}): void {
    const b = this.beats!;
    change(b);
    this.metronome.refresh();
    this.update({ bpm: Math.round(b.bpm * 10) / 10, duration: this.duration || undefined, beats: b.beats.map((t) => Math.round(t * 1000) / 1000) });
  }

  private tap(ms: number): void {
    if (this.listener) return;
    const { clock } = this.metronome;
    let enough: boolean;
    let count: number;
    if (clock.locked) {
      this.metronome.quietUntil = ms / 1000 + 1.5;
      enough = this.grid.tap(clock.at(ms / 1000));
      count = this.grid.count;
      if (enough) {
        this.beats = null;
        this.unsure = false;
        this.keepGrid();
      }
    } else {
      const bpm = this.taps.tap(ms);
      enough = bpm !== null;
      count = this.taps.count;
      if (bpm && this.active.empty) this.update({ bpm });
    }
    $('video-tap').textContent = enough ? `${count} הקשות` : `עוד ${4 - count}…`;
    clearTimeout(this.tapReset);
    this.tapReset = window.setTimeout(() => { $('video-tap').textContent = TAP; }, TAP_GAP * 1000);
  }

  private keepGrid(): void {
    this.metronome.refresh();
    const { anchors } = this.grid;
    const bpm = anchors.length ? Math.round(this.grid.bpm(anchors[anchors.length - 1].at)! * 10) / 10 : this.current?.bpm ?? null;
    this.update({ bpm, anchors, beats: this.beats?.beats });
  }

  private async search(text: string): Promise<void> {
    const note = $('video-note');
    if (!searchKey()) {
      note.textContent = '';
      $('video-key').hidden = false;
      $('video-key-input').focus();
      return;
    }
    const turn = ++this.searches;
    $('video-link').blur(); // סוגר את המקלדת, שמסתירה את התוצאות
    $('video-key').hidden = true;
    note.textContent = 'מחפש…';
    try {
      const found = await searchVideos(text);
      if (turn !== this.searches) return;
      this.found = found;
      $<HTMLAnchorElement>('video-more').href = `https://www.youtube.com/results?${new URLSearchParams({ search_query: text })}`;
      note.textContent = found.length ? '' : 'לא נמצאו סרטונים. כדאי לנסות שם אחר, או להוסיף את שם המבצע.';
    } catch (e) {
      if (turn !== this.searches) return;
      if (!(e instanceof SearchError)) console.error(e);
      this.found = [];
      note.textContent = e instanceof SearchError ? e.message : 'משהו השתבש בחיפוש. אפשר לנסות שוב.';
      if (e instanceof SearchError && e.badKey) $('video-key').hidden = false;
    }
    this.renderFound();
  }

  private clearSearch(): void {
    this.searches++;
    this.found = [];
    $('video-note').textContent = '';
    $('video-key').hidden = true;
    this.renderFound();
  }

  private renderFound(): void {
    $('video-found').hidden = !this.found.length;
    $('video-mine').hidden = !load().length;
    $('video-results').replaceChildren(...this.found.map((f) => {
      const li = document.createElement('li');
      const pick = document.createElement('button');
      pick.className = 'pick';
      const thumb = document.createElement('span');
      thumb.className = 'thumb';
      const img = document.createElement('img');
      img.alt = '';
      img.src = f.thumb;
      img.addEventListener('error', () => img.remove());
      thumb.append(img);
      if (f.length) {
        const time = document.createElement('time');
        time.textContent = f.length;
        thumb.append(time);
      }
      const text = document.createElement('span');
      const name = document.createElement('strong');
      name.dir = 'auto';
      name.textContent = f.name;
      const channel = document.createElement('span');
      channel.className = 'note';
      channel.textContent = f.channel;
      text.append(name, channel);
      pick.append(thumb, text);
      pick.addEventListener('click', () => void this.open(load().find((v) => v.id === f.id) ?? { id: f.id, name: f.name, bpm: null }));
      li.append(pick);
      return li;
    }));
  }

  private showList(): void {
    // אחרי בחירה מתוך חיפוש התוצאות נשארות, כדי שאפשר יהיה לנסות סרטון אחר בלי לחפש שוב
    if (!this.found.length) {
      $<HTMLInputElement>('video-link').value = '';
      this.clearSearch();
    } else this.renderFound();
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
      pick.addEventListener('click', () => { this.found = []; void this.open(v); });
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
        localStorage.removeItem(HEARD + v.id);
        this.renderList();
        $('video-mine').hidden = !load().length;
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
    const known = !this.active.empty;
    m.nudge = Number(localStorage.getItem(this.nudgeKey) ?? 0) / 1000;
    $('video-metronome').setAttribute('aria-pressed', String(m.on));
    $('video-metronome').textContent = m.on ? 'מטרונום: פועל' : 'מטרונום: כבוי';
    $('video-nudge').textContent = `${Math.round(m.nudge * 1000)} ms`;
    for (const id of ['video-shift', 'video-reset']) $<HTMLButtonElement>(id).disabled = !known || !!this.listener;
    $('video-octave').hidden = !this.beats;
    for (const id of ['video-half', 'video-double', 'video-tap']) $<HTMLButtonElement>(id).disabled = !!this.listener;
    $('video-listen').classList.toggle('primary', !known || !!this.listener);
    if (this.listener) return this.renderListening();
    const { text: progress, full } = this.coverage();
    const partial = this.heard.seconds > 0 && !full;
    $('video-listen').textContent = partial ? 'המשך האזנה' : known ? 'זיהוי קצב מחדש' : 'זיהוי קצב בהאזנה';
    if (partial) $('video-listen').classList.add('primary');
    $('video-help').textContent = this.unsure ? 'הזיהוי לא בטוח. אם הנקישות לא יושבות על השיר, כדאי להאזין לקטע ארוך יותר.'
      : this.beats && partial ? `נשמעו רק ${progress}. בחלק שלא נשמע הנקישה עלולה להתרחק מהשיר, ולכן כדאי להמשיך להאזין עד הסוף.`
      : this.beats ? 'הקצב זוהה. אם הנקישות נופלות בין הפעמות, לוחצים "הזזה בחצי פעמה".'
      : known ? 'הנקישות מתחילות כשמפסיקים להקיש. אם הן מתרחקות מהשיר בהמשך, מקישים שוב באותו מקום וזה מתדייק.'
      : 'מנתקים בלוטוס ואוזניות, והטלפון מאזין לסרטון מהרמקול. שום הקלטה לא נשמרת. אפשר גם להקיש את הקצב ביד.';
  }

  private async open(video: Video): Promise<void> {
    const turn = ++this.turn;
    this.current = video;
    this.taps = new TapTempo();
    this.grid = new TapGrid(video.anchors ?? []);
    this.beats = video.beats ? new BeatList(video.beats) : null;
    this.unsure = false;
    const packed = localStorage.getItem(HEARD + video.id);
    this.heard = packed ? Heard.unpack(packed) : new Heard();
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
          player.setVolume(this.sound);
        },
        playing: (on) => { if (turn === this.turn) this.onplaying(on); },
        ended: () => { if (turn === this.turn && this.listener && !this.stage) void this.stopListening(); },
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
    this.saveHeard(this.current?.id);
    this.turn++;
    void this.stopListening();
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
