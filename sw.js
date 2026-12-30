const CACHE = 'kosku-cache-v13';

// Relative paths so the app works under a subpath (e.g. GitHub Pages /repo/).
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './js/app.js',
  './js/db.js',
  './js/utils.js',
  './js/seed.js',
  './js/actions.js',
  './js/media.js',
  './js/room-model.js',
  './js/render.js',
  './js/render-setup.js',
  './js/shell.js',
  './js/tailwind-config.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  'https://cdn.tailwindcss.com?plugins=forms,container-queries',
  'https://fonts.googleapis.com/css2?family=Sora:wght@600;700&display=swap',
  'https://fonts.googleapis.com/css2?family=Noto+Sans:wght@400;600&display=swap',
  'https://fonts.googleapis.com/css2?family=Fira+Code:wght@500&display=swap',
  'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=block',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE).catch(() => {}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok && (request.url.startsWith(self.location.origin) || request.url.includes('cdn.tailwindcss') || request.url.includes('fonts.googleapis') || request.url.includes('fonts.gstatic'))) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
