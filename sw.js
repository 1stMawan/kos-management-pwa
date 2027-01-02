// Bump CACHE in any PR that adds/removes a precached file (docs/CONVENTIONS.md).
// v32: add js/general-settings.js (general settings data core) to the precache.
const CACHE = 'kosku-cache-v32';
// Never deleted by activate: holds the outcome of the last precache run so the UI can show it.
const STATUS_CACHE = 'kosku-sw-status';
const STATUS_KEY = './sw-status.json';

// Relative paths so the app works under a subpath (e.g. GitHub Pages /repo/).
// Everything is same-origin: the shell has no third-party render dependency.
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/arrears.js',
  './js/advance.js',
  './js/advance-ui.js',
  './js/backup.js',
  './js/backfill.js',
  './js/bill-sync.js',
  './js/billing-view.js',
  './js/import-flow.js',
  './js/export-flow.js',
  './js/expenses.js',
  './js/general-settings.js',
  './js/db.js',
  './js/utils.js',
  './js/seed.js',
  './js/storage-info.js',
  './js/actions.js',
  './js/media.js',
  './js/reminders.js',
  './js/room-model.js',
  './js/render.js',
  './js/render-setup.js',
  './js/room-save.js',
  './js/shell.js',
  './js/sw-status.js',
  './js/update-flow.js',
  './js/write-guard.js',
  './fonts/fira-code-500.woff2',
  './fonts/noto-sans-400-600.woff2',
  './fonts/sora-600-700.woff2',
  './fonts/material-symbols-outlined.woff2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

async function writeStatus(status) {
  // Cache API writes survive a failed install, so the page can still read the reason.
  const cache = await caches.open(STATUS_CACHE);
  await cache.put(
    STATUS_KEY,
    new Response(JSON.stringify(status), { headers: { 'content-type': 'application/json' } }),
  );
  return status;
}

/**
 * Cache every shell entry independently and report the outcome.
 * A partial cache is never activated: the caller only calls skipWaiting() when ok is true.
 */
async function precacheShell() {
  const cache = await caches.open(CACHE);
  const results = await Promise.allSettled(PRECACHE.map((url) => cache.add(url)));
  const failed = [];
  results.forEach((result, index) => {
    if (result.status === 'rejected') failed.push(PRECACHE[index]);
  });
  const status = {
    ok: failed.length === 0,
    cache: CACHE,
    total: PRECACHE.length,
    cached: PRECACHE.length - failed.length,
    failed,
    at: new Date().toISOString(),
  };
  await writeStatus(status);
  return status;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheShell().then(async (status) => {
      if (status.ok) {
        await self.skipWaiting();
        return;
      }
      // Drop the half-filled cache and fail the install: the browser keeps the previous
      // worker (old shell keeps working offline) and retries on the next update check.
      await caches.delete(CACHE);
      throw new Error(`precache failed: ${status.failed.join(', ')}`);
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE && key !== STATUS_CACHE)
          .map((key) => caches.delete(key)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin) {
    // Network-first: code updates land on the next open; cache is the offline fallback.
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request)),
    );
    return;
  }

  // No cross-origin render assets remain; keep a cache-first path for anything external.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
    }),
  );
});
