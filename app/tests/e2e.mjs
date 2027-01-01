// בדיקה מקצה לקצה בדפדפן, על ה-build. מריצים אחרי: npm run build
// דורש ffmpeg ו-Google Chrome (ל-Chromium רגיל אין מפענח M4A). השירים נוצרים כאן ולא נשמרים ב-git.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { zipSync } from 'fflate';
import { preview } from 'vite';

const dir = mkdtempSync(join(tmpdir(), 'drum-app-'));
const shots = process.env.SHOTS;
const SECONDS = Number(process.env.SONG_SECONDS ?? 60);

function wav(path, bpm, seconds) {
  const rate = 44100;
  const n = rate * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  const beat = (60 / bpm) * rate;
  for (let i = 0; i < n; i++) {
    const t = (i % beat) / rate;
    const snare = Math.floor(i / beat) % 2;
    const drum = snare ? 0.5 * Math.exp(-t * 30) * (Math.random() * 2 - 1) : 0.7 * Math.exp(-t * 25) * Math.sin(2 * Math.PI * 55 * t);
    const s = (0.5 + 0.5 * Math.sin(i / rate / 5)) * 0.15;
    const chord = s * (Math.sin((2 * Math.PI * 220 * i) / rate) + Math.sin((2 * Math.PI * 330 * i) / rate));
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, drum + chord)) * 32000), 44 + i * 2);
  }
  writeFileSync(path, b);
}

const files = {
  wav: join(dir, 'שיר בדיקה (גרסה 2) & עוד!.wav'),
  mp3: join(dir, "אני ואתה #1 'חי' 100%.mp3"),
  m4a: join(dir, 'song.m4a'),
  bad: join(dir, 'פגום.mp3'),
  text: join(dir, 'רשימה.txt'),
};
wav(files.wav, 120, SECONDS);
wav(join(dir, 'b.wav'), 90, 20);
for (const k of ['mp3', 'm4a']) execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'b.wav'), files[k]]);
// ZIP כמו של הסקריפט במחשב. אפשר לתת קובץ אמיתי במשתנה PACKAGE
files.zip = process.env.PACKAGE ?? join(dir, 'שיר מהמחשב.zip');
if (!process.env.PACKAGE) {
  for (const [stem, volume] of [['drums', 0.7], ['rest', 0.3]]) {
    execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'b.wav'), '-af', `volume=${volume}`, '-ac', '2', '-sample_fmt', 's16', join(dir, `${stem}.flac`)]);
  }
  const beats = Array.from({ length: 30 }, (_, i) => (i * 60) / 90);
  const info = { formatVersion: 1, name: 'שיר מהמחשב', length: 20 * 44100, sampleRate: 44100, bpm: 90, confidence: 1, beats, stems: { drums: 'drums.flac', rest: 'rest.flac' } };
  writeFileSync(files.zip, zipSync({ 'song.json': Buffer.from(JSON.stringify(info)), 'drums.flac': readFileSync(join(dir, 'drums.flac')), 'rest.flac': readFileSync(join(dir, 'rest.flac')) }));
}
files.badZip = join(dir, 'חסר.zip');
writeFileSync(files.badZip, zipSync({ 'a.txt': Buffer.from('x') }));
writeFileSync(files.bad, Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) % 251)));
writeFileSync(files.text, 'לא שיר');

const server = await preview({ preview: { port: 4199 } });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', env: { ...process.env, LC_ALL: 'C.UTF-8' }, args: ['--autoplay-policy=user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 393, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'he-IL' });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (process.env.DEBUG) console.log('  [page]', m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
// מאזינים לפלט האמיתי של הנגן
await page.addInitScript(() => {
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode && !window.__out) {
      window.__out = this.context.createAnalyser();
      window.__out.fftSize = 32768;
      connect.call(this, window.__out);
    }
    return connect.call(this, to, ...rest);
  };
  window.rms = () => {
    const x = new Float32Array(32768);
    window.__out.getFloatTimeDomainData(x);
    return Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
  };
});

const text = (s) => page.locator(s).textContent();
const seconds = async () => { const [m, s] = (await text('#now')).split(':').map(Number); return m * 60 + s; };
const shot = async (name) => { if (shots) await page.waitForTimeout(300); if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const load = async (f) => { await page.setInputFiles('#empty .pick-file input', f); await page.waitForTimeout(100); await page.waitForSelector('#busy', { state: 'hidden', timeout: 60000 }); };
const separated = () => page.waitForFunction(() => !document.getElementById('drums').disabled, null, { timeout: 120000 });
const setDrums = (v) => page.locator('#drums').evaluate((e, x) => { e.value = x; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, String(v));
const step = (s) => console.log('✓', s);

try {
  await page.goto(url);
  await shot('empty');
  const opens = async (button) => {
    const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
    await page.tap(button);
    return chooser;
  };
  await opens('#empty .pick-file');
  assert.equal(await page.locator('#not-loaded').isVisible(), false);
  const local = await ctx.newPage();
  await local.goto(new URL('../dist/index.html', import.meta.url).href);
  assert.match(await local.locator('#not-loaded').innerText(), /https/);
  await local.close();
  step('נגיעה בכפתור פותחת את בורר הקבצים, ופתיחה כקובץ מקומי מציגה הסבר');

  for (const bad of ['bad', 'text']) {
    await load(files[bad]);
    assert.match(await text('#toast-text'), /אי אפשר לפתוח את הקובץ/);
  }
  step('קובץ פגום וקובץ שאינו שיר מציגים שגיאה ברורה');
  await shot('error');

  let t = Date.now();
  await load(files.wav);
  console.log(`  ייבוא ${SECONDS} שניות: ${Date.now() - t}ms`);
  assert.equal(await text('#title'), 'שיר בדיקה (גרסה 2) & עוד!');
  assert.equal(await text('#bpm'), '120');
  assert.equal(await page.locator('#toast').isVisible(), false);
  t = Date.now();
  await page.click('#play'); // הניגון זמין עוד לפני שההפרדה מסתיימת
  await shot('separating');
  await separated();
  console.log(`  הפרדה: ${Date.now() - t}ms`);
  await page.waitForTimeout(1500);
  assert.ok((await seconds()) >= 1, 'המיקום לא מתקדם');
  const box = await page.locator('#wave').boundingBox();
  // מודדים תמיד באותו מקום בשיר, כדי להשוות את אותו הקטע
  const measure = async () => {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(1200);
    return page.evaluate(() => window.rms());
  };
  const full = await measure();
  assert.ok(full > 0.01, 'אין צליל');
  step('WAV בשם עברי: BPM, ניגון, הפרדה והחלפה תוך כדי ניגון');
  await shot('playing');

  await page.click('#mute');
  const quiet = await measure();
  console.log(`  עוצמת הפלט: ${full.toFixed(3)} → ${quiet.toFixed(3)} אחרי השתקת תופים`);
  assert.ok(quiet < full * 0.9);
  await page.click('#mute');
  await setDrums(30);
  assert.equal(await text('#drums-value'), '30%');
  step('סליידר והשתקה');

  await setDrums(0);
  const without = await measure();
  await page.click('#metronome');
  const withClick = await measure();
  console.log(`  מטרונום: ${without.toFixed(3)} → ${withClick.toFixed(3)}`);
  assert.ok(withClick > without * 1.05);
  await setDrums(30);
  await shot('metronome');
  step('מטרונום');

  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await seconds()) - SECONDS / 2) <= 2);
  await page.click('#forward');
  await page.waitForTimeout(200);
  assert.ok(Math.abs((await seconds()) - SECONDS / 2 - 10) <= 2);
  await page.click('#play');
  await page.waitForTimeout(100);
  const at = await seconds();
  await page.waitForTimeout(1100);
  assert.equal(await seconds(), at);
  step('מעבר בשיר ועצירה');

  // כאן השיר עומד. כיבוי והפעלה מחדש: המטרונום מנקש לבד, ונשתק בכיבוי
  // כשהאודיו מושהה המדידה קופאת על הערך האחרון, אבל בפועל אין צליל
  const heard = async () => { await page.waitForTimeout(1300); return page.evaluate(() => (window.__out.context.state === 'running' ? window.rms() : 0)); };
  const stopped = await seconds();
  await page.tap('#metronome');
  assert.ok((await heard()) < 1e-4, 'יש צליל כשהכול כבוי');
  await page.tap('#metronome');
  assert.equal(await page.getAttribute('#metronome', 'aria-pressed'), 'true');
  assert.ok((await heard()) > 0.005, 'המטרונום לא מנקש כשהשיר עומד');
  assert.equal(await seconds(), stopped);
  await page.tap('#metronome');
  assert.ok((await heard()) < 1e-4, 'המטרונום לא נעצר');
  await page.tap('#metronome');
  await page.click('#play');
  await page.waitForTimeout(1500);
  assert.ok((await seconds()) > stopped);
  await page.click('#play');
  step('מטרונום בלי שיר מתנגן, ומעבר ממנו לניגון');

  await page.click('#open-tempo');
  await shot('tempo');
  await page.click('#double');
  assert.equal(await page.inputValue('#bpm-input'), '240');
  await page.click('#half');
  await page.click('#half');
  assert.equal(await page.inputValue('#bpm-input'), '60');
  for (let i = 0; i < 6; i++) { await page.locator('#tap').dispatchEvent('pointerdown'); await page.waitForTimeout(400); }
  const tapped = Number(await page.inputValue('#bpm-input'));
  assert.ok(tapped > 125 && tapped < 155, `tap ${tapped}`);
  await page.fill('#bpm-input', '97.5');
  await page.locator('#bpm-input').blur();
  await page.click('#tempo [data-close]');
  assert.equal(await text('#bpm'), '97.5');
  await page.click('#open-tempo');
  await page.click('#shift');
  await page.click('#count-in');
  await shot('tempo2');
  await page.click('#tempo [data-close]');
  const before = await seconds();
  await page.click('#play');
  await page.waitForTimeout(1200);
  assert.equal(await seconds(), before, 'השיר התחיל לפני סוף הספירה');
  await page.waitForTimeout(3000);
  assert.ok((await seconds()) > before);
  await page.click('#play');
  await page.click('#open-tempo');
  await page.click('#count-in');
  await page.click('#tempo [data-close]');
  step('הזזה בחצי פעמה וספירה לאחור');
  step('כפל, חצי, הקשה ותיקון ידני');

  // אימון: מהירות, לולאה ושמירה
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.click('#open-practice');
  await page.locator('#speed').evaluate((e) => { e.value = '50'; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); });
  assert.equal(await text('#speed-value'), '50%');
  await page.click('#loop-end');
  assert.match(await text('#loop-note'), /קודם מסמנים/);
  await page.click('#practice-play');
  await page.waitForTimeout(800);
  await page.click('#loop-start');
  const from = await seconds();
  await page.click('#loop-end');
  assert.match(await text('#loop-note'), /אחרי ההתחלה/);
  await page.waitForTimeout(4000);
  const slow = (await seconds()) - from;
  assert.ok(slow >= 1 && slow <= 3, `ב-50% עברו ${slow} שניות מתוך 4`);
  await page.click('#loop-end');
  assert.equal(await page.locator('#loops li.current').count(), 1);
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(900);
    const at = await seconds();
    assert.ok(at >= from - 1 && at <= from + 4, `יצא מהלולאה: ${at}, התחלה ${from}`);
  }
  assert.ok((await page.evaluate(() => window.rms())) > 0.005);
  const label = await page.locator('#loops strong').innerText();
  await page.locator('#loops .edges .btn').last().click();
  assert.notEqual(await page.locator('#loops strong').innerText(), label);
  await page.click('#faster');
  assert.equal(await text('#speed-value'), '55%');
  await shot('practice');
  await page.click('#practice-play');
  await page.click('#practice [data-close]');
  assert.match(await text('#unit'), /55%/);
  assert.equal(await text('#bpm'), '53.6'); // 97.5 במהירות 55%
  await shot('practice-main');
  await page.reload();
  await separated();
  assert.match(await text('#unit'), /55%/);
  await page.click('#open-practice');
  assert.equal(await page.locator('#loops li.current').count(), 1, 'הלולאה לא נשמרה');
  await page.click('#normal');
  await page.locator('#loops .pick').click();
  assert.equal(await page.locator('#loops li.current').count(), 0);
  await page.locator('#loops li > .btn').click();
  assert.equal(await page.locator('#loops li').count(), 0);
  await page.click('#practice [data-close]');
  assert.equal(await text('#unit'), 'BPM');
  step('אימון: האטה, לולאה, הזזת הקצה ושמירה לשיר');

  await page.waitForFunction(() => navigator.serviceWorker.controller || navigator.serviceWorker.ready);
  await page.reload();
  await ctx.setOffline(true);
  await page.reload();
  await separated();
  assert.equal(await text('#bpm'), '97.5');
  assert.equal(await text('#drums-value'), '30%');
  await page.click('#play');
  await page.waitForTimeout(1500);
  assert.ok((await page.evaluate(() => window.rms())) > 0.005);
  await page.click('#play');
  step('אחרי סגירה ובלי אינטרנט: השיר, ה-BPM והסליידר נשמרו והניגון עובד');

  for (const k of ['mp3', 'm4a']) {
    await load(files[k]);
    assert.equal(await text('#bpm'), '90');
    await separated();
  }
  step('MP3 ו-M4A');

  await load(files.badZip);
  assert.match(await text('#toast-text'), /song\.json/);
  t = Date.now();
  await load(files.zip);
  console.log(`  ייבוא ZIP: ${Date.now() - t}ms, ${await text('#title')}, ${await text('#bpm')} BPM`);
  assert.equal(await page.locator('#drums').isDisabled(), false, 'שיר מהמחשב צריך להיות מוכן מיד');
  assert.match(await text('#quality'), /במחשב/);
  await page.click('#play');
  await page.waitForTimeout(1200);
  assert.ok((await page.evaluate(() => window.rms())) > 0.005);
  await shot('package');
  await page.click('#play');
  step('ZIP מהמחשב: מוכן מיד ומתנגן, ו-ZIP שגוי מציג שגיאה');

  await page.click('#open-library');
  await page.waitForSelector('#library[open]');
  assert.equal(await page.locator('#songs li').count(), 4);
  await opens('#library .pick-file');
  assert.match(await text('#dropouts'), /לא נמדדו ניתוקי שמע/);
  await shot('library');
  await page.locator('#songs li.current .btn').click();
  await page.locator('#songs li.current .btn').click();
  await page.waitForFunction(() => document.querySelectorAll('#songs li').length === 3);
  await page.locator('#songs .pick').last().click();
  await separated();
  step('רשימת שירים ומחיקה');

  // Google מדומה: בלי חשבון אמיתי ובלי רשת. רץ רק כשה-build כולל מזהה לקוח (VITE_GOOGLE_CLIENT_ID)
  if (await page.locator('#open-library').isVisible() && (await page.locator('#library .open-drive').getAttribute('hidden')) === null) {
    const zip = readFileSync(files.zip);
    const drive = [
      { id: 'a', name: 'מ-Drive.zip', size: String(zip.length), md5Checksum: '1' },
      { id: 'b', name: 'שני.mp3', size: String(readFileSync(files.mp3).length), md5Checksum: '2' },
      { id: 'c', name: 'נקטע.zip', size: '999999', md5Checksum: '3' },
      { id: 'd', name: 'מסמך.pdf', size: '5' },
    ];
    let mode = 'ok';
    const asked = [];
    await ctx.route('https://accounts.google.com/gsi/client', (r) => r.fulfill({ contentType: 'text/javascript', body: `
      window.google = { accounts: { oauth2: { initTokenClient: (o) => ({ requestAccessToken: () => setTimeout(() => {
        window.signIns = (window.signIns ?? 0) + 1;
        window.lastClient = { client_id: o.client_id, scope: o.scope, login_hint: o.login_hint };
        if (window.denySignIn) o.error_callback({ type: 'popup_closed' });
        else o.callback({ access_token: 'T', expires_in: 3599, scope: o.scope });
      }, 20) }) } } };` }));
    await ctx.route('https://www.googleapis.com/drive/v3/**', (r) => {
      const u = new URL(r.request().url());
      asked.push(u.pathname + u.search);
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization' };
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
      assert.equal(r.request().headers().authorization, 'Bearer T');
      if (mode === 'blocked') return r.fulfill({ status: 403, headers, body: '{}' });
      if (u.pathname.endsWith('/about')) return r.fulfill({ headers, json: { user: { emailAddress: 'someone@example.com' } } });
      const q = u.searchParams.get('q');
      if (q?.includes('mimeType')) return r.fulfill({ headers, json: { files: mode === 'none' ? [] : [{ id: 'F', name: 'Drum App' }] } });
      if (q) return r.fulfill({ headers, json: u.searchParams.get('pageToken') ? { files: drive.slice(2) } : { files: drive.slice(0, 2), nextPageToken: 'p2' } });
      const id = u.pathname.split('/').pop();
      return r.fulfill({ headers, body: id === 'b' ? readFileSync(files.mp3) : zip });
    });
    const open = async () => { await page.click('#open-library'); await page.tap('#library .open-drive'); await page.waitForFunction(() => document.getElementById('drive-note').textContent !== 'קורא את התיקייה…'); };
    const note = () => text('#drive-note');
    await page.evaluate(() => { window.denySignIn = true; });
    await open();
    assert.match(await note(), /לא הושלמה/);
    await page.evaluate(() => { window.denySignIn = false; });
    for (const [m, expected] of [['blocked', /Drive API/], ['none', /Drum App/]]) {
      mode = m;
      await page.click('#drive [data-close]');
      await open();
      assert.match(await note(), expected);
    }
    mode = 'ok';
    await page.click('#drive [data-close]');
    await open();
    assert.equal(await note(), '');
    assert.equal(await page.locator('#drive-songs li').count(), 3);
    await shot('drive');
    await page.locator('#drive-songs .pick', { hasText: 'מ-Drive' }).tap();
    await page.waitForFunction(() => document.getElementById('title').textContent === 'שיר מהמחשב' && document.getElementById('busy').hidden);
    assert.match(await text('#quality'), /במחשב/);
    assert.equal(await page.locator('#drive').getAttribute('open'), null);
    await open();
    assert.match(await page.locator('#drive-songs li', { hasText: 'מ-Drive' }).innerText(), /כבר בטלפון/);
    assert.match(await text('#drive-all'), /2/);
    await page.tap('#drive-all');
    await page.waitForFunction(() => document.getElementById('drive-note').textContent && document.getElementById('drive').open, null, { timeout: 60000 });
    assert.match(await note(), /נקטע: ההורדה נקטעה/);
    assert.equal(await page.locator('#drive-songs li', { hasText: 'כבר בטלפון' }).count(), 2);
    assert.equal(await page.evaluate(() => window.signIns), 2, 'התחברות אחת אמורה להספיק לכל השימוש');
    assert.ok((await page.evaluate(() => window.lastClient.scope)).endsWith('drive.readonly'));
    await shot('drive2');
    await page.click('#drive [data-close]');
    await separated();
    step('Google Drive (מדומה): התחברות, רשימה, הורדת שיר, הורדת כולם, שגיאות');
  }

  // יוטיוב מדומה, לפי IFrame Player API: הסקריפט קורא ל-onYouTubeIframeAPIReady והנגן מחליף את האלמנט ב-iframe
  let online = false;
  await ctx.route('https://www.youtube.com/iframe_api', (r) => (online ? r.fulfill({ contentType: 'text/javascript', body: `
    window.YT = { Player: class {
      constructor(el, o) {
        window.vid = this; this.st = 5; this.v = 0; this.t = 0; window.yt = o; window.alive = (window.alive || 0) + 1;
        this.f = document.createElement('iframe'); this.f.width = o.width; this.f.height = o.height; el.replaceWith(this.f);
        setTimeout(() => o.videoId === 'blocked0000' ? o.events.onError({ data: 150 }) : o.events.onReady({ target: this }), 50);
      }
      getVideoData() { return { title: 'קליפ בדיקה ' + 'עם שם ארוך מאוד '.repeat(6) }; }
      set(st, v) { this.v = v ?? this.getCurrentTime(); this.t = performance.now(); this.st = st; }
      getCurrentTime() { return this.st === 1 ? this.v + (performance.now() - this.t) / 1000 : this.v; }
      getPlayerState() { return this.st; }
      getPlaybackRate() { return 1; }
      pauseVideo() { this.set(2); }
      playVideo() { this.set(1); }
      setVolume(v) { this.volume = v; }
      seekTo(v) { this.set(this.st, v); }
      getDuration() { return this.st === 5 ? 0 : 200; }
      destroy() { window.alive--; this.f.remove(); }
    } };
    setTimeout(() => window.onYouTubeIframeAPIReady(), 10);` }) : r.abort()));
  const watch = async (link) => {
    await page.click('#open-library');
    await page.tap('#library .open-videos');
    await page.fill('#video-link', link);
    await page.click('#video-form button');
  };
  const known = errors.length;
  await page.click('#play');
  await watch('https://youtube.com/abc');
  assert.match(await text('#video-note'), /קישור/);
  await page.fill('#video-link', 'https://youtu.be/dQw4w9WgXcQ?si=x');
  await page.click('#video-form button');
  await page.waitForFunction(() => document.getElementById('video-error').textContent);
  assert.match(await text('#video-error'), /אינטרנט/);
  assert.equal(await page.locator('#play').getAttribute('aria-label'), 'ניגון', 'השיר ממשיך לנגן מתחת לסרטון');
  await page.click('#video-close');
  assert.ok(await page.locator('#player').isVisible());
  errors.length = known; // כשל הרשת שיזמנו
  online = true;
  await watch('https://youtu.be/blocked0000');
  await page.waitForFunction(() => document.getElementById('video-error').textContent);
  assert.match(await text('#video-error'), /לא מאפשר/);
  await page.click('#video-close');
  await watch('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  await page.waitForFunction(() => document.getElementById('video-title').textContent.startsWith('קליפ בדיקה'));
  assert.equal(await page.evaluate(() => window.yt.videoId), 'dQw4w9WgXcQ');
  assert.ok(await page.locator('#video .warning').isVisible());
  for (let i = 0; i < 6; i++) { await page.locator('#video-tap').dispatchEvent('pointerdown'); await page.waitForTimeout(500); }
  const videoBpm = Number(await text('#video-bpm'));
  assert.ok(videoBpm > 100 && videoBpm < 122, `הקשה: ${videoBpm}`);
  assert.ok(await page.locator('#video-shift').isDisabled(), 'הקשה כשהסרטון עומד לא קובעת מקום');
  // סרטון מתנגן: ההקשות קובעות את הפעמות, והנקישות ממשיכות גם אחרי מעבר ונעצרות עם הסרטון
  await page.evaluate(() => {
    window.clicks = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at) { window.clicks.push(at); start.call(this, at); };
    window.vid.set(1, 10);
  });
  await page.waitForTimeout(1200);
  for (let i = 0; i < 8; i++) { await page.locator('#video-tap').dispatchEvent('pointerdown'); await page.waitForTimeout(500); }
  const clicks = () => page.evaluate(() => window.clicks.splice(0));
  assert.equal((await clicks()).length, 0, 'נקישות בזמן ההקשה');
  await page.waitForTimeout(4500);
  const steady = await clicks();
  assert.ok(steady.length >= 5 && steady.length <= 10, `נקישות: ${steady.length}`);
  const gaps = steady.slice(1).map((c, i) => c - steady[i]);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) < 0.03, `מרווחים: ${gaps}`);
  await page.evaluate(() => window.vid.set(1, 100));
  await page.waitForTimeout(3000);
  assert.ok((await clicks()).length >= 3, 'אין נקישות אחרי מעבר');
  await page.evaluate(() => window.vid.set(2));
  await page.waitForTimeout(300);
  await clicks();
  await page.waitForTimeout(1500);
  assert.equal((await clicks()).length, 0, 'נקישות כשהסרטון עצור');
  const slide = (id, v) => page.locator(id).evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input')); }, v);
  await slide('#video-sound', 35);
  await slide('#video-volume', 250);
  assert.equal(await page.evaluate(() => window.vid.volume), 35);
  assert.equal(await text('#video-volume-value'), '250%');
  await page.click('#video summary');
  await page.click('#video-later');
  assert.equal(await text('#video-nudge'), '10 ms');
  await page.click('#video-metronome');
  await page.evaluate(() => window.vid.set(1));
  await page.waitForTimeout(1800);
  assert.equal((await clicks()).length, 0, 'המטרונום כבוי ועדיין נשמע');
  await page.click('#video-metronome');
  await page.evaluate(() => window.vid.set(2));
  const kept = Number(await text('#video-bpm'));
  const view = page.viewportSize();
  for (const [name, width, height] of [['video', 393, 780], ['video-landscape', 800, 360], ['video-small', 360, 600]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    await shot(name);
    const m = await page.evaluate(() => {
      const f = document.querySelector('#video-frame iframe').getBoundingClientRect();
      const t = document.getElementById('video-listen').getBoundingClientRect();
      return { left: f.left, right: f.right, w: f.width, h: f.height, over: Math.max(document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth, t.bottom - innerHeight),
        clear: document.elementFromPoint(f.x + f.width / 2, f.bottom - 5)?.tagName };
    });
    assert.ok(m.w >= 200 && m.left >= 0 && m.right <= width && m.h >= 200 && m.over <= 0 && m.clear === 'IFRAME', `${name}: ${JSON.stringify(m)}`);
  }
  await page.setViewportSize(view);
  await page.click('#video-close');
  assert.equal(await page.evaluate(() => window.alive), 0, 'סרטון ממשיך לנגן אחרי יציאה');
  await page.reload();
  await page.click('#open-library');
  await page.tap('#library .open-videos');
  assert.equal(await page.locator('#video-list li').count(), 1);
  assert.match(await page.locator('#video-list li').innerText(), /קליפ בדיקה[^]*BPM/);
  await shot('videos');
  assert.ok(await page.evaluate(() => { const d = document.getElementById('videos'); return d.scrollWidth <= d.clientWidth; }), 'שם ארוך מרחיב את הרשימה');
  await page.click('#video-list .pick');
  await page.waitForFunction(() => window.yt?.videoId === 'dQw4w9WgXcQ');
  assert.equal(Number(await text('#video-bpm')), kept);
  await page.waitForFunction(() => window.vid.volume === 35, null, { timeout: 3000 }); // העוצמה נשמרה
  assert.ok(await page.locator('#video-shift').isEnabled(), 'הפעמות לא נשמרו');
  assert.equal(await text('#video-nudge'), '10 ms');
  await page.click('#video summary');
  await page.click('#video-reset');
  // פעמות שזוהו בהאזנה ונשמרו: המטרונום עובד בלי אף הקשה
  await page.click('#video-close');
  await page.evaluate(() => {
    const [v] = JSON.parse(localStorage.getItem('videos'));
    localStorage.setItem('videos', JSON.stringify([{ ...v, bpm: 100, beats: Array.from({ length: 40 }, (_, i) => 5 + i * 0.6) }]));
  });
  await page.click('#open-library');
  await page.tap('#library .open-videos');
  await page.click('#video-list .pick');
  await page.waitForFunction(() => window.vid?.st === 5);
  await page.evaluate(() => {
    window.clicks = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at) { window.clicks.push(at); start.call(this, at); };
    window.vid.set(1, 60);
  });
  await page.waitForTimeout(4000);
  assert.ok((await page.evaluate(() => window.clicks.length)) >= 4, 'אין נקישות לפי הפעמות שזוהו');
  assert.match(await text('#video-listen'), /מחדש/);
  // חצי מהשיר נשמע בפעם הקודמת: אפשר להמשיך מאיפה שעצרו
  await page.click('#video-close');
  await page.evaluate(() => {
    const [v] = JSON.parse(localStorage.getItem('videos'));
    localStorage.setItem('videos', JSON.stringify([{ ...v, duration: 200 }]));
    localStorage.setItem('heard-' + v.id, '5;' + btoa(String.fromCharCode(100).repeat(8640)));
  });
  await page.click('#open-library');
  await page.tap('#library .open-videos');
  await page.click('#video-list .pick');
  await page.waitForFunction(() => /המשך/.test(document.getElementById('video-listen').textContent));
  assert.match(await text('#video-help'), /1:40 מתוך 3:20/);
  await page.click('#video-double');
  assert.equal(await text('#video-bpm'), '200');
  await page.click('#video-half');
  assert.equal(await text('#video-bpm'), '100');
  // המיקרופון המדומה של Chrome לא שומע את הרמקול, כמו כשהצליל יוצא לאוזניות
  await page.click('#video-listen');
  assert.equal(await page.evaluate(() => window.vid.volume), 100, 'המיקרופון צריך לשמוע את הסרטון בעוצמה מלאה');
  await page.waitForFunction(() => document.getElementById('video-error').textContent, null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.vid.volume), 35);
  assert.match(await text('#video-error'), /לא שומע את הרמקול/);
  assert.equal(await text('#video-bpm'), '100', 'האזנה שנכשלה מחקה את הקצב');
  assert.match(await text('#video-listen'), /המשך/);
  await page.click('#video-reset');
  assert.equal(await text('#video-bpm'), '–');
  await page.click('#video-close');
  await page.click('#open-library');
  await page.tap('#library .open-videos');
  await page.click('#video-list .btn');
  await page.click('#video-list .btn');
  assert.equal(await page.locator('#video-list li').count(), 0);
  await page.click('#videos [data-close]');
  step('יוטיוב (מדומה): קישור שגוי, בלי אינטרנט, סרטון חסום, מטרונום לפי הקשה ולפי זיהוי, מיקרופון שלא שומע, שמירה ומחיקה');

  // חיפוש מדומה, לפי התשובות של YouTube Data API
  {
    const asked = [];
    await ctx.route('https://i.ytimg.com/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#7a3b2e"/><circle cx="160" cy="90" r="50" fill="#e0b354"/></svg>' }));
    await ctx.route('https://www.googleapis.com/youtube/v3/**', (r) => {
      const u = new URL(r.request().url());
      asked.push(u);
      if (u.searchParams.get('key').startsWith('AIzaBad')) return r.fulfill({ status: 400, json: { error: { code: 400, details: [{ reason: 'API_KEY_INVALID' }] } } });
      if (u.searchParams.get('q') === 'מכסה') return r.fulfill({ status: 403, json: { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } } });
      if (u.pathname.endsWith('/videos')) return r.fulfill({ json: { items: u.searchParams.get('id').split(',').map((id) => ({ id, contentDetails: { duration: 'PT3M45S' } })) } });
      const names = ['פוקר - הקליפ הרשמי', 'Rock &amp; Roll &#39;Live&#39; at the Very Long Festival Name With Many Words', 'שיר שלישי', 'שיר רביעי', 'שיר חמישי', 'שיר שישי'];
      return r.fulfill({ json: { items: names.map((title, i) => ({ id: { videoId: `result0000${i}` }, snippet: { title, channelTitle: 'ערוץ בדיקה', thumbnails: { medium: { url: `https://i.ytimg.com/vi/${i}/mqdefault.jpg` } } } })) } });
    });
    const before = errors.length;
    await watch('פוקר');
    assert.equal(asked.length, 0);
    await shot('search-key');
    await page.fill('#video-key-input', 'קצר');
    await page.click('#video-key button');
    assert.match(await text('#video-note'), /לא נראה כמו מפתח/);
    await page.fill('#video-key-input', 'AIzaBad' + 'x'.repeat(32));
    await page.click('#video-key button');
    await page.waitForFunction(() => /לא מכיר/.test(document.getElementById('video-note').textContent));
    await page.fill('#video-key-input', ' AIzaGood' + 'x'.repeat(31) + ' ');
    await page.click('#video-key button');
    await page.waitForSelector('#video-results li');
    assert.ok(await page.locator('#video-key').isHidden());
    assert.equal(await page.locator('#video-results li').count(), 6);
    assert.match(await page.locator('#video-results li').nth(1).innerText(), /Rock & Roll 'Live'/);
    assert.equal(await page.locator('#video-results time').first().innerText(), '3:45');
    const q = asked.findLast((u) => u.pathname.endsWith('/search')).searchParams;
    assert.deepEqual([q.get('q'), q.get('type'), q.get('videoEmbeddable')], ['פוקר', 'video', 'true']);
    assert.ok(await page.evaluate(() => { const d = document.getElementById('videos'); return d.scrollWidth <= d.clientWidth; }), 'התוצאות רחבות מהמסך');
    await page.waitForTimeout(300);
    await shot('search');
    const count = asked.length;
    await page.locator('#video-results .pick').nth(2).click();
    await page.waitForFunction(() => window.yt?.videoId === 'result00002');
    await page.waitForFunction(() => document.getElementById('video-title').textContent.startsWith('קליפ בדיקה'));
    await page.click('#video-close');
    await page.click('#open-library');
    await page.tap('#library .open-videos');
    assert.equal(await page.locator('#video-results li').count(), 6, 'התוצאות נשארות אחרי בחירה');
    assert.equal(asked.length, count, 'חיפוש מיותר');
    await page.fill('#video-link', '');
    assert.ok(await page.locator('#video-found').isHidden());
    await page.fill('#video-link', 'מכסה');
    await page.press('#video-link', 'Enter');
    await page.waitForFunction(() => /10:00/.test(document.getElementById('video-note').textContent));
    await page.click('#video-list .btn');
    await page.click('#video-list .btn');
    await page.click('#videos [data-close]');
    errors.length = before; // שגיאות הרשת שיזמנו
    step('חיפוש ביוטיוב (מדומה): מפתח, תוצאות, בחירה, מכסה');
  }

  // שיר שנשמר בגרסה קודמת, עם פעמות שזזו: בפתיחה הן מחושבות מחדש
  const stored = (change) => page.evaluate((change) => new Promise((done, fail) => {
    const id = localStorage.getItem('last-song');
    const open = indexedDB.open('drum-app');
    open.onerror = fail;
    open.onsuccess = () => {
      const store = open.result.transaction('songs', 'readwrite').objectStore('songs');
      store.get(id).onsuccess = (e) => {
        const s = e.target.result;
        const result = { beats: s.tempo.beats, version: s.tempo.version, source: s.tempo.source };
        if (change) { s.tempo.beats = s.tempo.beats.map((b) => b + 0.2); s.tempo.source = 'auto'; delete s.tempo.version; store.put(s); }
        open.result.close();
        done(result);
      };
    };
  }), change);
  const good = await stored(true);
  await page.reload();
  await page.waitForFunction(() => !document.getElementById('player').hidden);
  await page.waitForTimeout(1500);
  const fixed = await stored(false);
  assert.ok(fixed.version >= 2);
  const middle = fixed.beats[Math.floor(fixed.beats.length / 2)];
  const step2 = fixed.beats[1] - fixed.beats[0];
  const off = Math.min(...good.beats.map((b) => Math.abs(b - middle)));
  assert.ok(off < 0.02 || Math.abs(off - step2 / 2) < 0.02, `off ${off}`);
  step('שיר מגרסה קודמת מקבל פעמות מחושבות מחדש');

  // המקרה הרחב ביותר: שלוש ספרות ועשירית, עם אזהרת זיהוי והסבר ארוך
  await page.evaluate(() => {
    document.getElementById('bpm').innerHTML = '148<small>.5</small>';
    document.getElementById('confidence').hidden = false;
    document.getElementById('quality').textContent = 'הנמכה משמעותית, לא הסרה מושלמת. שאריות של תופים יישארו.';
  });
  for (const [name, width, height] of [['landscape', 800, 360], ['small', 360, 600], ['tall', 412, 915], ['tall-landscape', 915, 412], ['tiny', 320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    await shot(name);
    const bad = await page.evaluate(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      const out = [];
      for (const e of document.querySelectorAll('#player button, #player input, #player canvas, #player p, #bpm, header button')) {
        const b = e.getBoundingClientRect();
        if (b.width && (b.left < 0 || b.top < 0 || b.right > innerWidth + 0.5 || b.bottom > innerHeight + 0.5)) out.push(`${e.id} מחוץ למסך`);
      }
      const deck = document.querySelector('#player .deck');
      if (deck.scrollHeight > deck.clientHeight + 1) out.push('הפקדים נגללים');
      if (Math.max(box('#player .chip').bottom, box('#bpm').bottom) > box('#confidence').top + 1) out.push('האזהרה מכסה את BPM');
      if (innerHeight > innerWidth && box('#confidence').bottom > box('#player .deck').top) out.push('האזהרה מתחת לפקדים');
      if (box('#bpm').top < box('#open-library').bottom - 1) out.push('הקצב עולה על הכותרת');
      if (document.documentElement.scrollWidth > innerWidth) out.push('גלילה לרוחב');
      return out;
    });
    assert.deepEqual(bad, [], `${name}: ${bad}`);
  }
  step('פריסה לרוחב ובמסך קטן בלי גלילה');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}
