import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';

const buildDir = process.argv[2] ?? 'dist';
const root = new URL(`../${buildDir}/`, import.meta.url);
const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(file => file.isFile() && file.name !== 'sw.js')
  .map(file => (file.parentPath + '/' + file.name).slice(root.pathname.length).replace(/^\//, ''))
  .sort();
const hash = createHash('sha256');
for (const path of paths) hash.update(path).update(await readFile(new URL(path, root)));
hash.update(await readFile(new URL(import.meta.url)));
const version = hash.digest('hex').slice(0, 12);
await writeFile(new URL('sw.js', root), `
// Keep the cache namespace so an upgrade cleans up pre-rename caches.
const prefix = 'sofrim-' + self.registration.scope + '-';
const cacheName = prefix + '${version}';
const assets = ${JSON.stringify(paths)};
const appPage = new URL('./index.html', self.registration.scope).href;
const staticUrls = new Set(assets.map(asset => new URL(asset, self.registration.scope).href));
self.addEventListener('install', event => event.waitUntil(
  caches.open(cacheName).then(cache => cache.addAll(assets.map(asset => new Request(new URL(asset, self.registration.scope), { cache: 'reload' }))))
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key))))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.registration.scope)) return;
  const url = new URL(event.request.url);
  const appRoot = new URL(self.registration.scope);
  if (event.request.mode === 'navigate' && (url.pathname === appRoot.pathname || url.pathname === new URL(appPage).pathname)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(appPage)).then(response => response || fetch(event.request)));
  } else if (staticUrls.has(url.href)) {
    // Cache only known, public build assets. Dev preview may send Vary: Origin,
    // even though these files never vary with the requesting origin.
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.href, { ignoreVary: true })).then(response => response || fetch(event.request)));
  }
});
`);
console.log(`Precached ${paths.length} files for Supreme ${version}`);
