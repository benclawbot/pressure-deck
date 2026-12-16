// Only public studio files are eligible. Nothing recorded, imported, or held in
// IndexedDB/localStorage passes through this cache. No forced reload or takeover.
const prefix = 'pressure-deck-shell-';
const cacheName = prefix + '10';
const base = self.registration.scope;
const files = [
  './', 'manifest.webmanifest', 'deck.svg', 'icon-180.png', 'icon-192.png',
  'icon-512.png', 'icon-maskable.png', 'style.css', 'hardware.css', 'landscape.css',
  'modules.css', 'studio.css', 'install.css', 'install.js', 'main.js', 'engine.js',
  'fx.js', 'looper.js', 'midi.js', 'sampler.js', 'transport-guard.js',
  'session-recorder.js', 'session-encoder.js', 'session-tap.js', 'vendor/lamejs.js',
  'vendor/NOTICE.txt'
];
const shell = new Set(files.map(file => new URL(file, base).href));
const home = new URL('./', base).href;
const index = new URL('index.html', base).href;

function isStudioFile(url, response) {
  if (!response.ok || response.redirected || response.status !== 200) return false;
  const type = response.headers.get('Content-Type') || '';
  // Hosts sometimes respond with an HTML login or fallback for missing assets.
  if (url === home) return type.includes('text/html');
  if (url.endsWith('.js')) return /javascript|ecmascript/i.test(type);
  if (url.endsWith('.css')) return type.includes('text/css');
  return !type.includes('text/html');
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const assets = await Promise.all([...shell].map(async url => {
      const response = await fetch(url, {credentials: 'omit', cache: 'no-cache', priority: 'low'});
      if (!isStudioFile(url, response)) throw Error('Incomplete studio shell');
      return [url, response];
    }));
    await Promise.all(assets.map(([url, response]) => cache.put(url, response)));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key))
  )));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = request.url === index ? home : request.url;
  if (request.method !== 'GET' || !shell.has(url) ||
      request.headers.has('Range') || request.headers.has('Authorization')) return;

  // Always prefer the current build. Offline fallback is strictly for a
  // failed network connection, never for a denied or removed resource.
  const online = fetch(request, {cache: 'no-cache'});
  event.waitUntil(online.then(response => {
    if (!isStudioFile(url, response)) return;
    const copy = response.clone();
    return caches.open(cacheName).then(cache => cache.put(url, copy));
  }).catch(() => {}));
  event.respondWith(online.catch(async error => {
    const cached = await (await caches.open(cacheName)).match(url);
    if (!cached) throw error;
    return cached;
  }));
});
