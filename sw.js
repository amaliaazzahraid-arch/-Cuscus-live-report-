const CACHE_NAME = 'cuscus-report-center-v9';
const APP_SHELL = ['./', './index.html', './cloud.js', './mascot.png', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))));
  self.clients.claim();
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request).then(response => {
    const copy = response.clone();
    caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
    return response;
  }).catch(() => caches.match(event.request).then(cached => cached || caches.match('./index.html'))));
});
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) { data = { body: event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'CUSCUS REPORT CENTER 🔔', {
    body: data.body || 'Ada pengingat tugas creator untuk kamu.',
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: data.tag || 'cuscus-reminder',
    renotify: true,
    vibrate: [250, 150, 250, 150, 500],
    data: { url: data.url || './index.html' }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const target = new URL(event.notification.data?.url || './index.html', self.location.origin).href;
    const existing = list.find(client => client.url === target);
    return existing ? existing.focus() : clients.openWindow(target);
  }));
});
