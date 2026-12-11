/*
 * L.I.F.E. offline service worker (emergency offline mode).
 *
 * The build (vite.config.ts, offlinePlugin) puts two lines above this file:
 *   const VERSION = '<hash of the build>';
 *   const SHELL = [...];   // the page, its scripts, styles, fonts and icons
 *   const MODELS = [...];  // MediaPipe runtime and the body/hand models (about 45 MB)
 *
 * What it does:
 *  - Stores the whole app and the tracking models on this computer, so the site opens, the Live
 *    Session runs and practice works even when the internet or the server is down.
 *  - Pages: always asks the server first (so updates arrive at once) and uses the stored copy
 *    only when the server cannot be reached.
 *  - Scripts, styles, fonts, icons and models: served from the stored copy (they never change
 *    under the same name), so pages also open faster.
 *  - Stored files are matched by address only (ignoreVary): the server marks them as varying by
 *    Origin and Accept-Encoding, and a module worker asks with other headers than the page.
 *  - Files are stored from a complete copy in memory, never by streaming the download into the
 *    store: streaming a large compressed file (the 11 MB tracking runtime) into Cache Storage fails
 *    in Chromium with "Cache.put() encountered a network error". Storing is always best effort:
 *    a file that cannot be stored is still given to the page.
 *  - The data API (/api/...) is never stored here: sessions recorded offline are kept by the
 *    app's own outbox (IndexedDB) and uploaded when the connection returns.
 */
/* global VERSION, SHELL, MODELS */

const SHELL_CACHE = `life-shell-${VERSION}`;
const ASSET_CACHE = 'life-assets';
const MODEL_CACHE = 'life-models';
const NAVIGATION_TIMEOUT_MS = 4000;
const MATCH = { ignoreSearch: true, ignoreVary: true };

/** Stores a complete in-memory copy of the response (see the note at the top). */
async function store(cache, request, response) {
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  // The body is already decoded: the stored copy must not claim to be compressed.
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  await cache.put(request, new Response(body, { status: response.status, statusText: response.statusText, headers }));
}

async function download(url) {
  const response = await fetch(new Request(url, { cache: 'reload' }));
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    // The app itself must be stored completely, or this version is not installed.
    const pages = await Promise.all(SHELL.map(async url => [url, await download(url)]));
    for (const [url, response] of pages) await store(shell, url, response);
    // Models: best effort, one at a time (large files); anything missing is stored on first use.
    const models = await caches.open(MODEL_CACHE);
    for (const url of MODELS) {
      try {
        if (!(await models.match(url, MATCH))) await store(models, url, await download(url));
      } catch {
        // stored later, when the Live Session first loads it
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith('life-shell-') && name !== SHELL_CACHE)
      .map(name => caches.delete(name)));
    // Keep only the current build's files among the hashed assets.
    const keep = new Set(SHELL.map(url => new URL(url, self.location.origin).pathname));
    const assets = await caches.open(ASSET_CACHE);
    for (const request of await assets.keys()) {
      if (!keep.has(new URL(request.url).pathname)) await assets.delete(request);
    }
    await self.clients.claim();
  })());
});

function isModelFile(pathname) {
  return pathname.startsWith('/mediapipe/');
}

function isStaticFile(pathname) {
  return pathname.startsWith('/assets/') || pathname.startsWith('/brand/');
}

async function cacheFirst(event, cacheName) {
  const request = event.request;
  const cached = await caches.match(request, MATCH);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.status === 200 && response.type === 'basic') {
    // In the background: the page gets the file at once, whether or not it can be stored.
    const copy = response.clone();
    event.waitUntil(caches.open(cacheName).then(cache => store(cache, request.url, copy)).catch(() => {}));
  }
  return response;
}

async function networkFirstPage(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (response.ok) {
      const copy = response.clone();
      caches.open(SHELL_CACHE).then(shell => store(shell, '/index.html', copy)).catch(() => {});
    }
    return response;
  } catch {
    clearTimeout(timer);
    // Offline or the server is not answering: open the stored app (every page is in it).
    const cached = (await caches.match('/index.html', MATCH)) || (await caches.match('/', MATCH));
    if (cached) return cached;
    return new Response('<h1>L.I.F.E. is offline</h1><p>Open the site once while online so it can be stored for offline use.</p>', {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data: never stored here

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(request));
  } else if (isModelFile(url.pathname)) {
    event.respondWith(cacheFirst(event, MODEL_CACHE));
  } else if (isStaticFile(url.pathname)) {
    event.respondWith(cacheFirst(event, ASSET_CACHE));
  }
});

// The page asks how ready offline mode is (shown in Settings and the offline banner).
self.addEventListener('message', event => {
  if (event.data?.type !== 'offline-status') return;
  event.waitUntil((async () => {
    const models = await caches.open(MODEL_CACHE);
    let stored = 0;
    for (const url of MODELS) if (await models.match(url, MATCH)) stored += 1;
    event.source?.postMessage({ type: 'offline-status', version: VERSION, modelsStored: stored, modelsTotal: MODELS.length });
  })());
});
