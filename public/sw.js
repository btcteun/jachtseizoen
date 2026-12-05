// Oude service worker (scope /), uit de tijd dat de app op / draaide. De app staat nu op /app/ met een eigen
// service worker. Deze versie ruimt de oude cache op en meldt zich af, zodat de website op / niet uit een cache komt.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => !k.startsWith('jachtseizoen-app-')).map((k) => caches.delete(k)));
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
  })());
});
