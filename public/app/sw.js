// Service worker van de app (scope /app/): bewaart de app zelf, zodat hij snel opent en installeerbaar is.
// Spelgegevens (/api) en kaarttegels gaan altijd via het netwerk.
const CACHE = 'jachtseizoen-app-v5';
const SHELL = ['/app/', '/app/style.css', '/app/app.js', '/app/sounds.js', '/app/manifest.webmanifest', '/icon.svg', '/icon-192.png',
  '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css',
  '/fonts/montserrat-latin-500-normal.woff2', '/fonts/montserrat-latin-700-normal.woff2',
  '/fonts/montserrat-latin-800-normal.woff2', '/fonts/montserrat-latin-900-normal.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Eerst netwerk (altijd de nieuwste versie), anders uit de cache. Een app-pagina valt terug op de app zelf.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || (e.request.mode === 'navigate' ? caches.match('/app/') : undefined)))
  );
});
