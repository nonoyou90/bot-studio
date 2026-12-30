/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* Version this cache on every publish: bump CACHE_VERSION so a new build
   replaces the old one instead of being served from the stale cache.
   The version is filled in by build.mjs. */
var CACHE_VERSION = '__VERSION__';
var CACHE_NAME = CACHE_VERSION;
var PAGE = './composer.html';
var ASSETS = [
    './composer.html',
    './composer-app.js',
    './composer-screens.js',
    './xlsx.js',
    './sw-register.js',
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

    var path = '';
    try { path = new URL(request.url).pathname; } catch (error) { path = ''; }
    var isAppPage = /\/composer\.html$/.test(path);

    if (request.mode === 'navigate') {
        // Only the app page is served from the cache. Any other page in this
        // folder goes to the network, so opening one can never be stored as
        // the app and take its place on the next open.
        if (!isAppPage) return;
        // Open from the cache straight away and refresh it in the background,
        // so a warm start costs nothing on the network.
        event.respondWith(
            caches.match(PAGE, { ignoreSearch: true }).then(function (hit) {
                var fresh = fetch(request).then(function (response) {
                    if (!response || !response.ok) return response;
                    /* Only a page of this same version may replace the cached
                       one. A newer page is left to the new worker and its own
                       cache, so a page and the scripts it asks for are always
                       the same build. */
                    return response.clone().text().then(function (body) {
                        if (body.indexOf('content="' + CACHE_VERSION + '"') === -1) return response;
                        return caches.open(CACHE_NAME).then(function (cache) {
                            return cache.put(PAGE, new Response(body, { headers: response.headers }));
                        }).then(function () { return response; });
                    }).catch(function () { return response; });
                }).catch(function () { return null; });
                if (hit) return hit;
                return fresh.then(function (response) { return response || Response.error(); });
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
