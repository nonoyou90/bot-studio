/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* Keeps the app on the newest build without ever reloading it under his hands.
   A new worker installs, waits, and the page offers «حدّث»; tapping it hands
   over and reloads once. The update check also runs whenever the app comes
   back to the front, because an installed app can sit open for days. */
(function () {
    if (!('serviceWorker' in navigator)) return;
    var controlled = !!navigator.serviceWorker.controller;
    var reloading = false;

    function showUpdate(worker) {
        var bar = document.getElementById('update-bar');
        var go = document.getElementById('update-go');
        if (!bar || !go) return;
        bar.hidden = false;
        if (go.getAttribute('data-wired') === '1') return;
        go.setAttribute('data-wired', '1');
        go.addEventListener('click', function () {
            bar.hidden = true;
            reloading = true;
            if (worker) worker.postMessage('SKIP_WAITING');
            else location.reload();
        });
    }

    /* A new worker took over: offer the reload instead of doing it under his
       hands. Tapping «حدّث» reloads once, on the build that just landed. */
    navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (!controlled || reloading) return;
        showUpdate(null);
    });

    window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js', { scope: './' }).then(function (registration) {
            if (registration.waiting && navigator.serviceWorker.controller) showUpdate(registration.waiting);
            registration.addEventListener('updatefound', function () {
                var fresh = registration.installing;
                if (!fresh) return;
                fresh.addEventListener('statechange', function () {
                    if (fresh.state === 'installed' && navigator.serviceWorker.controller) showUpdate(fresh);
                });
            });
            var lastCheck = 0;
            function check() {
                if (Date.now() - lastCheck < 60000) return;
                lastCheck = Date.now();
                if (registration.waiting && navigator.serviceWorker.controller) showUpdate(registration.waiting);
                registration.update().catch(function () {});
            }
            document.addEventListener('visibilitychange', function () {
                if (document.visibilityState === 'visible') check();
            });
            check();
        }).catch(function () {});
    });
})();
