// Generate a dependency-free, double-clickable desktop demo from the production build.
// Keep it separate from dist: it intentionally has no manifest or service worker.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const root = new URL('../dist/', import.meta.url);
const output = resolve(process.argv[2] ?? 'test-results/supreme-demo.html');
const fromBuild = value => new URL(value, root);
const text = value => readFile(fromBuild(value), 'utf8');
const dataUri = async (type, url) => `data:${type};base64,${(await readFile(url)).toString('base64')}`;
let html = await text('index.html');
const jsTag = html.match(/<script\b[^>]*src="([^\"]+)"[^>]*><\/script>/);
const cssTag = html.match(/<link rel="stylesheet"[^>]*href="([^\"]+)"[^>]*>/);
if (!jsTag || !cssTag) throw new Error('Build first with npm run build');
let css = await text(cssTag[1]);
for (const match of Array.from(css.matchAll(/url\(([^)]+\.woff2)\)/g))) {
  const data = await dataUri('font/woff2', new URL(match[1], fromBuild(cssTag[1])));
  css = css.replace(match[0], `url(${data})`);
}
const js = (await text(jsTag[1])).replace(/<\/script/gi, '<\\/script');
const icon = await dataUri('image/svg+xml', fromBuild('icon.svg'));
const touchIcon = await dataUri('image/png', fromBuild('apple-touch-icon.png'));
const fontLicense = (await text('heebo-OFL.txt')).replace(/--/g, '- -');
html = html.replace(jsTag[0], () => `<script type="module">${js}</script>`)
  .replace(cssTag[0], () => `<style>${css}</style>`)
  .replace('./icon.svg', () => icon)
  .replace('./apple-touch-icon.png', () => touchIcon)
  .replace(/<link rel="manifest"[^>]*>/, () => `<!--\n${fontLicense}\n-->`);
await mkdir(dirname(output), { recursive: true });
await writeFile(output, html);
console.log(`Offline browser demo: ${output}`);
