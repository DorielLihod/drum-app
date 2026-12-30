// אורז את כל האפליקציה לקובץ HTML אחד (dist-single/drum-app.html), להעלאה זמנית לאירוח שמקבל קובץ יחיד.
// אין בו service worker, ולכן הוא לא עובד אופליין ולא מתאים להתקנה.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const out = fileURLToPath(new URL('../dist-single/', import.meta.url));
await build({ mode: 'single', build: { outDir: out, emptyOutDir: true }, logLevel: 'warn' });
const read = (test) => {
  const name = readdirSync(`${out}assets`).find((f) => test.test(f));
  return [name, readFileSync(`${out}assets/${name}`, 'utf8')];
};
const [jsName, jsSource] = read(/^index.*\.js$/);
const [cssName, css] = read(/\.css$/);
let js = jsSource;
for (const re of [/^processing.*\.js$/, /^player-worklet.*\.js$/]) {
  const [name, code] = read(re);
  const ref = `new URL(\`${name}\`,import.meta.url).href`;
  if (js.split(ref).length !== 2) throw new Error(`reference to ${name} not found`);
  js = js.replace(ref, () => `URL.createObjectURL(new Blob([${JSON.stringify(code)}],{type:'text/javascript'}))`);
}
// בסיס ה-URL של ה-Worker הוא כתובת הדף, וכתובת blob מלאה מתעלמת ממנו
js = js.replaceAll('</script', '<\\/script');
const icon = `data:image/svg+xml;base64,${readFileSync(`${out}icon.svg`).toString('base64')}`;
const swap = (html, tag, by) => {
  if (!html.includes(tag)) throw new Error(`missing ${tag}`);
  return html.replace(tag, () => by);
};
let html = readFileSync(`${out}index.html`, 'utf8');
html = swap(html, `<script type="module" crossorigin src="./assets/${jsName}"></script>`, '');
html = swap(html, `<link rel="stylesheet" crossorigin href="./assets/${cssName}">`, `<style>${css}</style>`);
html = swap(html, '</body>', `<script type="module">${js}</script>\n</body>`);
html = html.replace(/\s*<link rel="apple-touch-icon"[^>]*>/, '').replaceAll('./icon.svg', icon);
rmSync(out, { recursive: true });
mkdirSync(out);
writeFileSync(`${out}drum-app.html`, html);
console.log(`dist-single/drum-app.html, ${Math.round(html.length / 1024)} KB`);
