const CACHE = 'tiger2af-static-v6';
const ASSETS = [
  '/', '/styles.css', '/app.js', '/vault.js', '/qr.js', '/google-transfer.js', '/recovery.js', '/quick-totp.js',
  '/manifest.json', '/icon.svg', '/vault-hero.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const obsolete = keys.filter((key) => key !== CACHE && /^(tiger2af-static-|2fa-static-|2fa-runtime-)/.test(key));
    await Promise.all(obsolete.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (!ASSETS.includes(url.pathname) && request.mode !== 'navigate') return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const key = request.mode === 'navigate' && url.pathname === '/' ? '/' : request;
    try {
      const response = await fetch(request);
      if (response.ok) await cache.put(key, response.clone()).catch(() => {});
      return response;
    } catch {
      return await cache.match(key) || new Response('Offline', { status: 503 });
    }
  })());
});
