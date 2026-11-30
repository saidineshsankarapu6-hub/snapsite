// sw.js — service worker for offline support.
// Strategy:
//  - App shell (our own files): cache-first, updated in the background.
//  - CDN modules (esm.sh): stale-while-revalidate so the app works offline
//    after the first visit.
//  - API calls (GitHub, AI providers): NEVER cached — always go to the network.

const VERSION = 'ps-v6';
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;

const SHELL_FILES = [
  './',
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/db.js',
  './js/store.js',
  './js/ui.js',
  './js/ai.js',
  './js/editor.js',
  './js/preview.js',
  './js/zipio.js',
  './js/deploy.js',
  './manifest.webmanifest',
  './icons/icon.svg',
];

// Hosts whose responses we never cache (live data / secrets).
const NO_CACHE_HOSTS = [
  'api.github.com',
  'api.groq.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never touch API/secret traffic.
  if (NO_CACHE_HOSTS.some(h => url.hostname.endsWith(h))) return;

  // CDN modules + fonts → stale-while-revalidate (so they work offline too).
  if (url.hostname.endsWith('esm.sh') || url.hostname.endsWith('jsdelivr.net')
      || url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com')) {
    e.respondWith(staleWhileRevalidate(req));
    return;
  }

  // Same-origin app shell → cache-first with network update.
  if (url.origin === self.location.origin) {
    e.respondWith(cacheFirst(req));
    return;
  }
});

async function cacheFirst(req) {
  const cached = await caches.match(req);
  if (cached) {
    // refresh in background
    fetch(req).then(res => { if (res.ok) caches.open(SHELL).then(c => c.put(req, res.clone())); }).catch(() => {});
    return cached;
  }
  try {
    const res = await fetch(req);
    if (res.ok) (await caches.open(SHELL)).put(req, res.clone());
    return res;
  } catch {
    // SPA fallback
    return (await caches.match('./index.html')) || Response.error();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(RUNTIME);
  const cached = await cache.match(req);
  const network = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
  return cached || (await network) || Response.error();
}
