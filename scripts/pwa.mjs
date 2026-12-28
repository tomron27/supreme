import { createHash } from 'node:crypto';
import { spec } from '../docs/agent/openapi.mjs';
import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';

const buildDir = process.argv[2] ?? 'dist';
const root = new URL(`../${buildDir}/`, import.meta.url);
if (buildDir === 'dist-staging' && process.env.VITE_SUPREME_AGENT_API === 'enabled') {
  await copyFile(new URL('../docs/agent-api.md', import.meta.url), new URL('agent-api.md', root));
  await copyFile(new URL('../docs/mcp.md', import.meta.url), new URL('mcp.md', root));
  for (const file of ['agent.html','agent-setup.css','oauth.html','oauth.css','oauth.js']) await copyFile(new URL(`../docs/agent/${file}`,import.meta.url),new URL(file,root));
  await writeFile(new URL('agent-api.json',root),JSON.stringify(spec,null,2)+'\n');
  const app=new URL('index.html',root);
  const source=await readFile(app,'utf8');
  if (!source.includes('</head>')) throw Error('Missing discovery link target');
  await writeFile(app,source.replace('</head>','<link rel="service-desc" href="/agent-api.json" type="application/json"><link rel="service-doc" href="/agent.html"></head>'));
}
const paths = (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(file => file.isFile() && file.name !== 'sw.js' && !['agent.html','agent-setup.css','oauth.html','oauth.css','oauth.js','agent-api.json','agent-api.md','mcp.md'].includes(file.name))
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
    .then(() => self.skipWaiting())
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
    // Prefer the latest app shell online. A timeout, error, or offline visit uses the installed shell.
    event.respondWith((async () => {
      try {
        const live = await fetch(event.request, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        if (live.ok) return live;
      } catch { /* fall back to the offline shell */ }
      const cached = await (await caches.open(cacheName)).match(appPage);
      return cached || Response.error();
    })());
  } else if (staticUrls.has(url.href)) {
    // Cache only known, public build assets. Dev preview may send Vary: Origin,
    // even though these files never vary with the requesting origin.
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.href, { ignoreVary: true })).then(response => response || fetch(event.request)));
  }
});
`);
console.log(`Precached ${paths.length} files for Supreme ${version}`);
