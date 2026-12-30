/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* Version this cache on every publish: bump CACHE_VERSION so a new build
   replaces the old one instead of being served from the stale cache.
   The version is filled in by build.mjs, and it also lands in the asset URLs
   so a page of one build can only ever load the scripts of that same build. */
var CACHE_VERSION = '__VERSION__';
var CACHE_NAME = CACHE_VERSION;
var PAGE = './composer.html';
var ASSETS = [
    './composer.html',
    './composer-app.js?v=__VERSION__',
    './composer-screens.js?v=__VERSION__',
    './xlsx.js',
    './sw-register.js?v=__VERSION__',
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
            /* Take over at once. A worker left waiting behind a page that has
               no «حدّث» bar would never activate, and the phone would stay on
               the old build for good. */
            return self.skipWaiting();
        })
    );
});

self.addEventListener('message', function (event) {
    if (event.data === 'SKIP_WAITING') self.skipWaiting();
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
        // Only the app page is handled here. Any other page in this folder goes
        // to the network, so opening one can never be stored as the app.
        if (!isAppPage) return;
        /* The page comes from the network first, so opening the app online
           always shows the newest build, and the cache answers when there is
           no network. Only a page of this same version is stored: the page and
           the scripts it asks for stay one build, and offline keeps working. */
        event.respondWith(
            Promise.race([
                fetch(request).then(function (response) {
                    if (!response || !response.ok) return response;
                    return response.clone().text().then(function (body) {
                        if (body.indexOf('content="' + CACHE_VERSION + '"') === -1) return response;
                        return caches.open(CACHE_NAME).then(function (cache) {
                            return cache.put(PAGE, new Response(body, { headers: response.headers }));
                        }).then(function () { return response; });
                    }).catch(function () { return response; });
                }),
                new Promise(function (_, reject) {
                    setTimeout(function () { reject(new Error('slow')); }, 3500);
                })
            ]).catch(function () {
                return caches.match(PAGE, { ignoreSearch: true }).then(function (hit) {
                    return hit || Response.error();
                });
            })
        );
        return;
    }

    /* Assets match their exact URL, version query included: a page of one
       build can never pick up a script of another build from the cache. */
    event.respondWith(
        caches.match(request).then(function (hit) {
            if (hit) return hit;
            return fetch(request).then(function (response) {
                if (response && response.ok && request.url.indexOf(self.location.origin) === 0) {
                    var copy = response.clone();
                    caches.open(CACHE_NAME).then(function (cache) {
                        cache.put(request, copy);
                    });
                }
                return response;
            });
        })
    );
});
