/* Version this cache on every publish: bump CACHE_VERSION so a new build
   replaces the old one instead of being served from the stale cache. */
var CACHE_VERSION = 'rep-composer-2026-12-11-1110';
var CACHE_NAME = CACHE_VERSION;
var PAGE = './composer.html';
var ASSETS = [
    './composer.html',
    './manifest.webmanifest',
    './icon-192.png',
    './icon-512.png',
    './icon-180.png'
];

self.addEventListener('install', function (event) {
    event.waitUntil(
        caches.open(CACHE_NAME).then(function (cache) {
            return cache.addAll(ASSETS.map(function (url) {
                return new Request(url, { cache: 'reload' });
            }));
        }).then(function () {
            return self.skipWaiting();
        })
    );
});

self.addEventListener('activate', function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (key) {
                return key === CACHE_NAME ? null : caches.delete(key);
            }));
        }).then(function () {
            return self.clients.claim();
        })
    );
});

self.addEventListener('fetch', function (event) {
    var request = event.request;
    if (request.method !== 'GET') return;

    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request).then(function (response) {
                var copy = response.clone();
                caches.open(CACHE_NAME).then(function (cache) {
                    cache.put(PAGE, copy);
                });
                return response;
            }).catch(function () {
                return caches.match(PAGE, { ignoreSearch: true }).then(function (hit) {
                    return hit || caches.match(PAGE);
                });
            })
        );
        return;
    }

    event.respondWith(
        caches.match(request, { ignoreSearch: true }).then(function (hit) {
            if (hit) return hit;
            return fetch(request).then(function (response) {
                var copy = response.clone();
                caches.open(CACHE_NAME).then(function (cache) {
                    cache.put(request, copy);
                });
                return response;
            });
        })
    );
});
