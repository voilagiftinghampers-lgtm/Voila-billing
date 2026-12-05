/* Keeps the app working without internet. Change VERSION whenever you upload new files. */
const VERSION = 'voila-billing-1.0.0';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'qrcode.js', 'manifest.json',
  'logo-print.png', 'logo-color.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// Try the internet first (so updates arrive), but never wait more than 3 seconds – then use the saved copy.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const fromNet = fetch(req).then((res) => {
      if (res && res.ok) cache.put(req, res.clone());
      return res;
    });
    fromNet.catch(() => {});   // avoid "unhandled" warnings when the saved copy is used
    const fallback = async () => (await cache.match(req, { ignoreSearch: true })) ||
      (req.mode === 'navigate' ? cache.match('index.html') : undefined);
    try {
      const winner = await Promise.race([fromNet, new Promise((r) => setTimeout(() => r('timeout'), 3000))]);
      if (winner !== 'timeout') return winner;
      return (await fallback()) || (await fromNet);
    } catch (err) {
      const f = await fallback();
      if (f) return f;
      throw err;
    }
  })());
});
