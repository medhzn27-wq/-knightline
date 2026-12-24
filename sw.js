'use strict';

// Bump for every deployment, including changes to HTML, icons and CSS.
// GitHub Pages repositories under a username can share the same origin.
const VERSION = '5.0.0';
const ROOT = self.registration.scope;
const PREFIX = 'knightline-shell::' + ROOT + '::';
const NAME = PREFIX + VERSION;
const ASSETS = [
  'index.html', 'styles.css', 'app.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'viewfinder.svg', 'board.js', 'vision-worker.js', 'opencv.js',
  'scan.js', 'scan-worker.js', 'ort.wasm.min.js', 'ort-wasm-simd.wasm', 'ort-wasm.wasm',
  'board_photo_occupancy.onnx', 'board_photo_pieces.onnx', 'analysis.js', 'tracking.js', 'chess.js', 'stockfish-18-lite-single.js', 'stockfish-18-lite-single.wasm'
].map(name => new URL(name, ROOT).href);

async function download(url) {
  const response = await fetch(url, {cache:'reload', credentials:'same-origin'});
  const type = response.headers.get('Content-Type') || '';
  const name = url.slice(ROOT.length);
  if (!response.ok || response.redirected ||
      (name !== 'index.html' && /text\/html/i.test(type))) {
    throw new Error(name + ' returned ' + response.status + ' or the wrong file.');
  }
  return response;
}

async function populate(cache, urls) {
  // Stage responses before writes. An incomplete new worker cannot activate.
  const files = await Promise.all(urls.map(download));
  await Promise.all(urls.map((url, i) => cache.put(url, files[i])));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      await populate(await caches.open(NAME), ASSETS);
      await self.skipWaiting();
    } catch (error) {
      const pages = await self.clients.matchAll({type:'window', includeUncontrolled:true});
      for (const page of pages) {
        if (page.url.startsWith(ROOT)) page.postMessage({type:'cache-error', text:error.message});
      }
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await self.clients.claim();
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== NAME)
      .map(key => caches.delete(key)));
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'verify' || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(NAME);
      const missing = async () => {
        const results = await Promise.all(ASSETS.map(url => cache.match(url)));
        return ASSETS.filter((_, i) => !results[i]?.ok);
      };
      const absent = await missing();
      if (absent.length) {
        await populate(cache, absent);
        if ((await missing()).length) throw new Error('Some files could not be saved.');
      }
      port.postMessage({ok:true, version:VERSION, count:ASSETS.length, restored:absent.length});
    } catch (error) {
      port.postMessage({ok:false, text:error.message});
    }
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.hash = '';
  url.search = '';
  const key = url.href === ROOT ? ASSETS[0] : url.href;
  if (!ASSETS.includes(key)) return;
  event.respondWith((async () => {
    try {
      const cache = await caches.open(NAME);
      const hit = await cache.match(key);
      if (hit) return hit;
      const fresh = await download(key);
      try { await cache.put(key, fresh.clone()); } catch { /* Verification reports full storage. */ }
      return fresh;
    } catch {
      try { return await fetch(event.request); }
      catch {
        return new Response('Offline file missing. Reconnect and reopen Knightline to restore it.', {
          status:503, headers:{'Content-Type':'text/plain; charset=utf-8'}
        });
      }
    }
  })());
});
