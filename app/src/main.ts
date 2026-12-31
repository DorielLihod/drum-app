import { registerSW } from 'virtual:pwa-register';
import { SAMPLE_RATE } from './audio/format';
import { importSong } from './audio/import';
import { ImportError } from './audio/package';
import { Player } from './audio/player';
import { downloadDrive, DRIVE_FOLDER, driveEnabled, DriveError, listDrive, type DriveFile } from './drive';
import { LOW_CONFIDENCE, MAX_BPM, MIN_BPM, shiftHalf, TapTempo, TEMPO_VERSION, trackBeats } from './dsp/tempo';
import { cleanOrphans, deleteSong, getSetting, getSong, listSongs, readChunk, setSetting, updateSong, type Song } from './storage/db';
import { ScreenLock } from './ui/wake-lock';
import { Waveform } from './ui/waveform';
import { ProcessingError, redetect, separateSong } from './workers/client';

declare global {
  interface Window { appStarted?: boolean; appProblem(text: string): void }
}
window.appStarted = true;
if (!window.isSecureContext || !('AudioWorkletNode' in window)) {
  window.appProblem('הדפדפן הזה לא תומך בניגון שהאפליקציה צריכה. כדאי לפתוח אותה ב-Chrome מעודכן, בכתובת שמתחילה ב-https.');
}
registerSW({ immediate: true });

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const input = (id: string): HTMLInputElement => $<HTMLInputElement>(id);

const player = new Player();
const wave = new Waveform($<HTMLCanvasElement>('wave'));
const screenLock = new ScreenLock();
const taps = new TapTempo();
let song: Song | null = null;
let muted = false;
let latencyMs = 0;
let metronome = false;
let countIn = false;

// ---------- הודעות ----------

function toast(text: string): void {
  $('toast-text').textContent = text;
  $('toast').hidden = false;
}
$('toast-close').addEventListener('click', () => { $('toast').hidden = true; });

function busy(text: string | null): void {
  $('busy').hidden = text === null;
  $('busy-text').textContent = text ?? '';
}

let warnedScreen = false;
screenLock.onunavailable = () => {
  if (warnedScreen) return;
  warnedScreen = true;
  toast('הדפדפן לא מאפשר להשאיר את המסך דלוק. אפשר להאריך את זמן כיבוי המסך בהגדרות הטלפון.');
};

// ---------- הפרדה ברקע, שיר אחד בכל פעם ----------

const queue: { id: string; length: number }[] = [];
let job: { id: string; cancel: () => void } | null = null;
const progress = new Map<string, number>();
const failed = new Map<string, string>();

function enqueue(s: Song): void {
  if (s.status === 'ready' || job?.id === s.id || queue.some((q) => q.id === s.id)) return;
  failed.delete(s.id);
  progress.set(s.id, 0);
  queue.push({ id: s.id, length: s.length });
  void pump();
}

async function pump(): Promise<void> {
  if (job) return;
  const next = queue.shift();
  if (!next) return;
  const { id } = next;
  const run = separateSong(id, next.length, (v) => {
    progress.set(id, v);
    renderSeparation();
  });
  job = { id, cancel: run.cancel };
  try {
    await run.done;
    if (song?.id === id) {
      song.status = 'ready';
      await player.load(trackSource(song), true);
    }
  } catch (e) {
    console.error(e);
    failed.set(id, e instanceof ProcessingError && e.quota ? 'אין מספיק מקום להפרדה' : 'ההפרדה נכשלה');
  } finally {
    if (job?.id === id) job = null;
    progress.delete(id);
    renderSeparation();
    void pump();
  }
}

// ---------- שיר ----------

const trackSource = (s: Song) => ({
  length: s.length,
  stems: s.status === 'ready',
  read: (part: 'base' | 'drums', i: number) =>
    readChunk(s.id, part === 'drums' ? 'drums' : s.status === 'ready' ? 'rest' : 'mix', i),
});

/** שיר שנשמר לפני שיפור בזיהוי: הפעמות מחושבות מחדש. BPM שתוקן ביד נשאר. */
async function upgradeTempo(s: Song): Promise<void> {
  try {
    if (s.tempo.source === 'manual') s.tempo = { ...s.tempo, beats: trackBeats(s.envelope, s.tempo.bpm), version: TEMPO_VERSION };
    else {
      const t = await redetect(s.envelope);
      if (!t.beats.length) return;
      s.tempo = { bpm: t.bpm, beats: t.beats, source: 'auto', autoBpm: t.bpm, confidence: t.confidence, version: TEMPO_VERSION };
    }
    await updateSong(s.id, { tempo: s.tempo });
  } catch (e) {
    console.error(e); // נשארים עם הזיהוי הקודם
  }
}

async function openSong(id: string): Promise<void> {
  const s = await getSong(id);
  if (!s) return;
  if (s.tempo.version !== TEMPO_VERSION) await upgradeTempo(s);
  song = s;
  muted = false;
  localStorage.setItem('last-song', id);
  $('title').textContent = s.name;
  $('empty').hidden = true;
  $('player').hidden = false;
  $('open-library').hidden = false;
  $('quality').textContent = s.separation === 'computer'
    ? 'הופרד במחשב באיכות גבוהה.'
    : 'הנמכה משמעותית, לא הסרה מושלמת. שאריות של תופים יישארו.';
  $('total').textContent = clock(s.length / SAMPLE_RATE);
  wave.setPeaks(s.peaks);
  input('drums').value = String(Math.round(s.drumGain * 100));
  applyDrums();
  renderTempo();
  renderSeparation();
  try {
    await player.load(trackSource(s));
    enqueue(s);
  } catch (e) {
    console.error(e);
    toast('לא הצלחתי לפתוח את השיר מהזיכרון של הטלפון. כדאי למחוק אותו ולטעון מחדש.');
  }
}

function closeSong(): void {
  player.unload();
  song = null;
  localStorage.removeItem('last-song');
  $('title').textContent = 'מתופפים';
  $('player').hidden = true;
  $('empty').hidden = false;
}

for (const picker of document.querySelectorAll<HTMLInputElement>('.pick-file input')) {
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (file) void loadFile(file);
  });
}

async function loadFile(file: File): Promise<void> {
  $('toast').hidden = true;
  $<HTMLDialogElement>('library').close();
  player.pause();
  busy('קורא את הקובץ…');
  void navigator.storage?.persist?.();
  try {
    const s = await importSong(file, busy);
    await openSong(s.id);
  } catch (e) {
    console.error(e);
    toast(e instanceof ImportError ? e.message : 'משהו השתבש בטעינת השיר. אפשר לנסות שוב.');
  } finally {
    busy(null);
  }
}

// ---------- תופים ----------

function applyDrums(): void {
  const v = Number(input('drums').value);
  player.setGain('drums', muted ? 0 : v / 100);
  input('drums').style.setProperty('--v', `${v}%`);
  input('drums').classList.toggle('muted', muted);
  $('drums-value').textContent = muted ? '0%' : `${v}%`;
  $('mute').setAttribute('aria-pressed', String(muted));
  $('mute').textContent = muted ? 'החזרת התופים' : 'השתקת תופים';
}
input('drums').addEventListener('input', () => { muted = false; applyDrums(); });
input('drums').addEventListener('change', () => {
  if (!song) return;
  song.drumGain = Number(input('drums').value) / 100;
  void updateSong(song.id, { drumGain: song.drumGain });
});
$('mute').addEventListener('click', () => { muted = !muted; applyDrums(); });

function renderSeparation(): void {
  const ready = song?.status === 'ready';
  $('separating').hidden = ready;
  input('drums').disabled = !ready;
  $<HTMLButtonElement>('mute').disabled = !ready;
  if (!song || ready) return;
  const error = failed.get(song.id);
  const pct = Math.round((progress.get(song.id) ?? 0) * 100);
  $('separating').style.setProperty('--p', error ? '0%' : `${pct}%`);
  $('separating-text').textContent = error ?? (job && job.id !== song.id ? 'ממתין להפרדה של שיר אחר' : `מפריד את התופים… ${pct}%`);
  $('retry').hidden = !error;
}
$('retry').addEventListener('click', () => { if (song) { enqueue(song); renderSeparation(); } });

// ---------- נגן ----------

const PLAY = 'M7 4v16l13-8z';
const PAUSE = 'M6 4h4.5v16H6zM13.5 4H18v16h-4.5z';
player.onchange = () => {
  $('play-icon').setAttribute('d', player.playing ? PAUSE : PLAY);
  $('play').setAttribute('aria-label', player.playing ? 'עצירה' : 'ניגון');
  screenLock.set(player.playing || player.ticking);
};
$('play').addEventListener('click', () => {
  if (player.playing) player.pause();
  else void player.play(countIn);
});
const skip = (s: number): void => player.seek(player.position + s * SAMPLE_RATE);
$('back').addEventListener('click', () => skip(-10));
$('forward').addEventListener('click', () => skip(10));
wave.onseek = (f) => player.seek(f * player.length);

input('master').addEventListener('input', () => player.setGain('master', Number(input('master').value) / 100));
input('master').addEventListener('change', () => void setSetting('master', Number(input('master').value)));

const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function frame(): void {
  requestAnimationFrame(frame);
  if (!song || !player.length) return;
  const at = player.position / SAMPLE_RATE;
  wave.setPosition(player.position / player.length);
  const text = clock(wave.shown * (player.length / SAMPLE_RATE));
  if ($('now').textContent !== text) {
    $('now').textContent = text;
    $('wave').setAttribute('aria-valuenow', String(Math.round(wave.shown * 100)));
    $('wave').setAttribute('aria-valuetext', text);
  }
  $('bpm').classList.toggle('beat', player.playing && onBeat(at - player.outputLatency - latencyMs / 1000));
}

/** האם עברו פחות מ-100ms מאז הפעמה האחרונה */
function onBeat(at: number): boolean {
  const beats = song!.tempo.beats;
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && at - beats[lo - 1] < 0.1;
}

// ---------- קצב ----------

const showBpm = (v: number): string => String(Math.round(v * 10) / 10);

function renderTempo(): void {
  if (!song) return;
  const { bpm, source, confidence, autoBpm } = song.tempo;
  const [whole, tenth] = showBpm(bpm).split('.');
  $('bpm').textContent = whole;
  if (tenth) {
    const small = document.createElement('small');
    small.textContent = `.${tenth}`;
    $('bpm').append(small);
  }
  player.setBeats(song.tempo.beats, bpm);
  $('confidence').hidden = source === 'manual' || confidence >= LOW_CONFIDENCE;
  input('bpm-input').value = showBpm(bpm);
  $('auto').textContent = `חזרה לזיהוי האוטומטי (${showBpm(autoBpm)})`;
  $('auto').hidden = source === 'auto';
}

function setBpm(value: number, source: 'auto' | 'manual' = 'manual'): void {
  if (!song || !Number.isFinite(value)) return renderTempo();
  const bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(value * 10) / 10));
  song.tempo = { ...song.tempo, bpm, source, beats: trackBeats(song.envelope, bpm) };
  renderTempo();
  void updateSong(song.id, { tempo: song.tempo });
}
$('open-tempo').addEventListener('click', () => { renderTempo(); $<HTMLDialogElement>('tempo').showModal(); $('tap').focus(); });
$('bpm-down').addEventListener('click', () => setBpm(song!.tempo.bpm - 1));
$('bpm-up').addEventListener('click', () => setBpm(song!.tempo.bpm + 1));
$('half').addEventListener('click', () => { if (song!.tempo.bpm / 2 >= MIN_BPM) setBpm(song!.tempo.bpm / 2); });
$('double').addEventListener('click', () => { if (song!.tempo.bpm * 2 <= MAX_BPM) setBpm(song!.tempo.bpm * 2); });
$('auto').addEventListener('click', () => setBpm(song!.tempo.autoBpm, 'auto'));
input('bpm-input').addEventListener('change', () => setBpm(input('bpm-input').value ? Number(input('bpm-input').value) : NaN));

$('shift').addEventListener('click', () => {
  if (!song) return;
  song.tempo = { ...song.tempo, beats: shiftHalf(song.tempo.beats) };
  renderTempo();
  void updateSong(song.id, { tempo: song.tempo });
});

// ---------- מטרונום ----------

function renderMetronome(): void {
  const volume = Number(input('metro-volume').value) / 100;
  player.setGain('metronome', metronome ? volume : 0);
  $('metronome').setAttribute('aria-pressed', String(metronome));
  $('metronome').toggleAttribute('data-on', metronome);
  $('count-in').setAttribute('aria-pressed', String(countIn));
  $('count-in').textContent = countIn ? 'ספירה של 4 לפני השיר: פועלת' : 'ספירה של 4 לפני השיר: כבויה';
}
function toggleMetronome(): void {
  metronome = !metronome;
  renderMetronome();
  void setSetting('metronome', Number(metronome));
  if (metronome) void player.startTicking();
  else player.stopTicking();
}
// ברגע הנגיעה ולא בהרמת האצבע. click נשאר למקלדת ולקורא מסך.
let pressed = false;
$('metronome').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  pressed = true;
  toggleMetronome();
});
$('metronome').addEventListener('click', (e) => {
  if (e.detail === 0 || !pressed) toggleMetronome();
  pressed = false;
});
$('count-in').addEventListener('click', () => {
  countIn = !countIn;
  renderMetronome();
  void setSetting('count-in', Number(countIn));
});
input('metro-volume').addEventListener('input', renderMetronome);
input('metro-volume').addEventListener('change', () => void setSetting('metro-volume', Number(input('metro-volume').value)));

let tapReset = 0;
$('tap').addEventListener('pointerdown', (e) => {
  const bpm = taps.tap(e.timeStamp);
  if (bpm) setBpm(bpm);
  $('tap').textContent = bpm ? `${showBpm(bpm)} BPM` : `עוד ${4 - taps.count}…`;
  clearTimeout(tapReset);
  tapReset = window.setTimeout(() => { $('tap').textContent = 'הקישו כאן בקצב'; }, 2500);
});

function renderLatency(): void {
  $('latency-value').textContent = `${latencyMs} ms`;
  input('latency').value = String(latencyMs);
}
input('latency').addEventListener('input', () => { latencyMs = Number(input('latency').value); renderLatency(); });
input('latency').addEventListener('change', () => void setSetting('latency-extra', latencyMs));

// ---------- רשימת שירים ----------

async function renderLibrary(): Promise<void> {
  const items = (await listSongs()).map((s) => {
    const li = document.createElement('li');
    li.classList.toggle('current', s.id === song?.id);
    const pick = document.createElement('button');
    pick.className = 'pick';
    const name = document.createElement('strong');
    name.textContent = s.name;
    const info = document.createElement('span');
    info.className = 'note';
    info.textContent = `${clock(s.length / SAMPLE_RATE)} · ${showBpm(s.tempo.bpm)} BPM${s.separation === 'computer' ? ' · הופרד במחשב' : s.status === 'ready' ? '' : ' · עוד לא הופרד'}`;
    pick.append(name, info);
    pick.addEventListener('click', () => { $<HTMLDialogElement>('library').close(); void openSong(s.id); });
    const del = document.createElement('button');
    del.className = 'btn';
    del.textContent = 'מחיקה';
    del.addEventListener('click', async () => {
      if (!del.classList.contains('danger')) {
        del.classList.add('danger');
        del.textContent = 'למחוק?';
        return;
      }
      await removeSong(s.id);
      await renderLibrary();
    });
    li.append(pick, del);
    return li;
  });
  $('songs').replaceChildren(...items);
}

// ---------- Google Drive ----------

let driveFiles: DriveFile[] = [];

const baseName = (f: DriveFile): string => f.name.replace(/\.[^.]+$/, '');

async function renderDrive(): Promise<void> {
  const have = new Map((await listSongs()).map((s) => [s.driveKey, s.id]));
  const fresh = driveFiles.filter((f) => !have.has(f.key));
  $('drive-all').hidden = fresh.length < 2;
  $('drive-all').textContent = `הורדת כל ${fresh.length} השירים החדשים`;
  $('drive-songs').replaceChildren(...driveFiles.map((f) => {
    const li = document.createElement('li');
    const id = have.get(f.key);
    const pick = document.createElement('button');
    pick.className = 'pick';
    const name = document.createElement('strong');
    name.textContent = baseName(f);
    const info = document.createElement('span');
    info.className = 'note';
    info.textContent = id ? 'כבר בטלפון. לחיצה פותחת' : `${Math.max(1, Math.round(f.size / 1e6))}MB · לחיצה מורידה לטלפון${/\.zip$/i.test(f.name) ? '' : ' · לא הופרד במחשב'}`;
    pick.append(name, info);
    pick.addEventListener('click', () => {
      if (!id) return void fetchFromDrive([f]);
      closeDialogs();
      void openSong(id);
    });
    li.append(pick);
    return li;
  }));
}

const closeDialogs = (): void => { for (const d of document.querySelectorAll('dialog')) d.close(); };

async function openDrive(): Promise<void> {
  const dialog = $<HTMLDialogElement>('drive');
  driveFiles = [];
  $('drive-songs').replaceChildren();
  $('drive-all').hidden = true;
  $('drive-note').textContent = 'קורא את התיקייה…';
  $<HTMLDialogElement>('library').close();
  dialog.showModal();
  try {
    driveFiles = await listDrive();
    $('drive-note').textContent = driveFiles.length ? '' : `התיקייה ${DRIVE_FOLDER} ריקה. אחרי ההפרדה במחשב לוקח ל-Drive זמן להעלות את השיר.`;
    await renderDrive();
  } catch (e) {
    console.error(e);
    $('drive-note').textContent = e instanceof DriveError ? e.message : 'משהו השתבש בקריאה מ-Drive. אפשר לנסות שוב.';
  }
}

/** מוריד ושומר בזה אחר זה. שיר שנכשל לא עוצר את האחרים. */
async function fetchFromDrive(files: DriveFile[]): Promise<void> {
  void navigator.storage?.persist?.();
  closeDialogs(); // חלון פתוח היה מסתיר את ההתקדמות
  const problems: string[] = [];
  let last: Song | null = null;
  for (const [i, f] of files.entries()) {
    const which = files.length > 1 ? `שיר ${i + 1} מתוך ${files.length}: ` : '';
    try {
      busy(`${which}מוריד…`);
      const file = await downloadDrive(f, (p) => busy(`${which}מוריד… ${Math.round(p * 100)}%`));
      last = await importSong(file, (t) => busy(which + t));
      await updateSong(last.id, { driveKey: f.key });
    } catch (e) {
      console.error(e);
      problems.push(`${baseName(f)}: ${e instanceof DriveError || e instanceof ImportError ? e.message : 'משהו השתבש.'}`);
    }
  }
  busy(null);
  $('open-library').hidden = (await listSongs()).length === 0;
  if (last && (files.length === 1 || !song)) await openSong(last.id);
  if (last && files.length === 1) return;
  await renderDrive();
  $('drive-note').textContent = problems.join(' ');
  $<HTMLDialogElement>('drive').showModal();
}

for (const b of document.querySelectorAll<HTMLElement>('.open-drive')) {
  b.hidden = !driveEnabled;
  b.addEventListener('click', () => void openDrive());
}
$('drive-all').addEventListener('click', async () => {
  const have = new Set((await listSongs()).map((s) => s.driveKey));
  void fetchFromDrive(driveFiles.filter((f) => !have.has(f.key)));
});

async function removeSong(id: string): Promise<void> {
  const q = queue.findIndex((x) => x.id === id);
  if (q >= 0) queue.splice(q, 1);
  if (job?.id === id) {
    job.cancel();
    job = null;
  }
  progress.delete(id);
  failed.delete(id);
  if (song?.id === id) closeSong();
  await deleteSong(id);
  void pump();
}

// ---------- ניתוקי שמע ----------

let dropouts = 0;
let lastDropout = '';
let counted: number | null = null;
let steadySince = 0;
/** סופר רק ניתוקים באמצע ניגון רציף. בהפעלה ובעצירה הדפדפן מדווח עליהם גם כשהכול תקין. */
setInterval(() => {
  const now = player.dropouts;
  if (!player.playing) steadySince = 0;
  else {
    steadySince ||= performance.now();
    if (now !== null && counted !== null && now > counted && performance.now() - steadySince > 2500) {
      dropouts += now - counted;
      lastDropout = `${song?.name ?? ''}, ${clock(player.position / SAMPLE_RATE)}`;
    }
  }
  counted = now;
}, 1000);

function renderDropouts(): void {
  $('dropouts').hidden = player.dropouts === null;
  $('dropouts').textContent = dropouts ? `ניתוקי שמע מאז הפתיחה: ${dropouts}. האחרון: ${lastDropout}` : 'לא נמדדו ניתוקי שמע מאז הפתיחה.';
}

$('open-library').addEventListener('click', async () => { renderDropouts(); await renderLibrary(); $<HTMLDialogElement>('library').showModal(); });
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog')!.close());

// ---------- הפעלה ----------

async function start(): Promise<void> {
  latencyMs = await getSetting('latency-extra', 0);
  renderLatency();
  const master = await getSetting('master', 100);
  input('master').value = String(master);
  player.setGain('master', master / 100);
  metronome = (await getSetting('metronome', 0)) === 1;
  countIn = (await getSetting('count-in', 0)) === 1;
  input('metro-volume').value = String(await getSetting('metro-volume', 70));
  renderMetronome();
  await cleanOrphans();
  const songs = await listSongs();
  $('open-library').hidden = songs.length === 0;
  const last = songs.find((s) => s.id === localStorage.getItem('last-song'));
  if (last) await openSong(last.id);
}
requestAnimationFrame(frame);
start().catch((e) => {
  console.error(e);
  toast('הדפדפן חוסם שמירה בטלפון, למשל במצב גלישה בסתר. בלי זה אי אפשר לטעון שירים.');
});
