const CACHE_NAME = 'liars-deck-v3';
const ASSETS = [
  '/',
  '/styles.css',
  '/manifest.json',
  '/js/audio.js',
  '/js/ai.js',
  '/js/multiplayer.js',
  '/js/game.js',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Let browser handle audio Range requests directly for reliable MP3 streaming/looping
  if (event.request.headers.has('range') || url.pathname.startsWith('/audio/')) {
    return;
  }

  // Navigation requests: Network-First, never cache or return redirected responses (fixes Cloudflare Pages 308 ERR_FAILED)
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response && response.ok && !response.redirected) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', copy));
            return response;
          }
          if (response && response.redirected) {
            return fetch('/').then((cleanResponse) => {
              if (cleanResponse && cleanResponse.ok && !cleanResponse.redirected) {
                const copy = cleanResponse.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put('/', copy));
              }
              return cleanResponse;
            });
          }
          return response;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // Static assets: Cache-first with background refresh, skipping redirected responses
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const fetchPromise = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200 && !response.redirected) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
