// sw.js — SELF-DESTRUCTING service worker.
//
// We previously shipped a cache-first service worker. That caused a serious bug:
// the browser kept serving a STALE cached copy of js/ai.js (and the rest of the
// app shell), so fixes we deployed never reached users — most visibly, Gemini
// kept failing because the cached old code called Gemini directly (CORS-blocked)
// instead of through /api/ai-proxy.
//
// Browsers always re-fetch the service-worker script itself from the network
// (bypassing any SW cache), so shipping THIS file reaches every browser. It
// deletes all caches, unregisters itself, and reloads open tabs so they pick up
// the latest code from the network. After this, the app never uses a SW again.

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    } catch (_) { /* ignore */ }
    try { await self.clients.claim(); } catch (_) { /* ignore */ }
    try {
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) {
        try { client.navigate(client.url); } catch (_) { /* ignore */ }
      }
    } catch (_) { /* ignore */ }
    try { await self.registration.unregister(); } catch (_) { /* ignore */ }
  })());
});

// Never intercept requests — always let them hit the network directly.
self.addEventListener('fetch', () => { /* pass-through */ });
