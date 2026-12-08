'use strict';
// The service worker: it is what makes a notification arrive when the tab is
// closed. It does one job - show what the server pushed, and open the right
// page when the person taps it.

const OFFLINE_URL = '/assets/offline.html';
const OFFLINE_CACHE = 'bs-offline-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(OFFLINE_CACHE).then((cache) => cache.addAll([OFFLINE_URL])).catch(() => {})
  );
  self.skipWaiting();
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// A phone that opens the app with no network gets the offline page, not the
// browser's dinosaur. Everything else goes to the network untouched: this app
// shows live numbers, and a stale page is worse than an honest one.
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(OFFLINE_URL).then((hit) => hit || Response.error()))
  );
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = { title: 'منصة العيادة', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'منصة العيادة';
  const options = {
    body: data.body || '',
    dir: 'rtl',
    lang: 'ar',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    data: { url: data.url || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.indexOf(self.location.origin) === 0 && 'focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(url);
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url);
  })());
});
