// 離線支援：有網路就用最新檔案，連不上才用快取。
const CACHE = 'endgame-v13';
const FILES = [
  './', 'style.css', 'manifest.webmanifest', 'icons/192.png', 'icons/512.png',
  'js/app.js', 'js/engine.js', 'js/evaluate.js', 'js/generator.js', 'js/progress.js', 'js/position.js', 'js/sync.js', 'js/classics.js', 'js/openers.js', 'js/trade-pool.js',
  'vendor/chess.js', 'vendor/stockfish-19-lite-single.js', 'vendor/stockfish-19-lite-single.wasm',
  ...['w', 'b'].flatMap((c) => [...'KQRBNP'].map((p) => `vendor/pieces/${c}${p}.svg`)),
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('endgame-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)));
    }
    return res;
  }).catch(async () => (await caches.match(request, { ignoreSearch: true })) ?? Response.error()));
});
