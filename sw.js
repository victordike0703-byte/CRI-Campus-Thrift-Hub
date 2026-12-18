const CACHE = 'cri-shell-v22';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css?v=26',
  '/nationwide-v2.css?v=5',
  '/typography.css?v=2',
  '/app.js?v=40',
  '/fonts/inter-latin.woff2',
  '/fonts/inter-latin-ext.woff2',
  '/fonts/sora-latin.woff2',
  '/fonts/sora-latin-ext.woff2',
  '/fonts/jakarta-latin.woff2',
  '/fonts/jakarta-latin-ext.woff2',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/offline.html'
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

/* Phone lock-screen notifications. The server sends only a small, already
   sanitized payload; the service worker displays it even when the PWA/page is
   closed. */
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (e) {
    try { payload = { body: event.data ? event.data.text() : '' }; } catch (ignore) {}
  }
  const title = String(payload.title || 'CRI Campus Thrift Hub').slice(0, 120);
  const body = String(payload.body || 'You have a new CRI update.').slice(0, 500);
  const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const requestedUrl = typeof data.url === 'string' && data.url.startsWith('/#/') ? data.url : '/#/';
  const options = {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: String(payload.tag || `cri-${Date.now()}`).slice(0, 100),
    renotify: true,
    data: { ...data, url: requestedUrl }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const raw = event.notification && event.notification.data && event.notification.data.url;
  const target = typeof raw === 'string' && raw.startsWith('/#/') ? raw : '/#/';
  event.waitUntil((async () => {
    const absolute = new URL(target, self.location.origin).href;
    const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(absolute);
        return;
      }
    }
    if (clients.openWindow) await clients.openWindow(absolute);
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // never cache sessions, payments or private data
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }
  event.respondWith(caches.match(req).then(cached => cached || fetch(req).then(res => {
    if (res.ok && (url.pathname.startsWith('/public/') || url.pathname === '/' || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icons/'))) {
      const copy = res.clone(); caches.open(CACHE).then(cache => cache.put(req, copy));
    }
    return res;
  }).catch(() => caches.match('/offline.html'))));
});
