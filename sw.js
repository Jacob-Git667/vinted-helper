/**
 * Service worker: caches the app shell so it opens offline and installs as an app.
 * Strategy: network-first for app files (updates arrive immediately when online),
 * cache fallback when offline. AI calls and the background-removal CDN are never cached here.
 * Every network fetch uses cache: 'no-cache' (revalidate with the server, cheap 304 when
 * unchanged). Without it the browser HTTP cache (GitHub Pages: max-age=600) can serve an old
 * module next to a new one after a release, which broke v8's first test (old photos.js).
 * Bump VERSION on each release.
 */
const VERSION = 'vh-v9';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/store.js', 'js/ai.js', 'js/photos.js', 'js/replies.js', 'js/report.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))),
  );
});
