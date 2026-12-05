(function () {
  // The server renders every number once; this only swaps the text when the
  // same numbers come back changed. Formatting stays on the server.
  var body = document.body;
  var from = body.getAttribute('data-live-from');
  var to = body.getAttribute('data-live-to');
  if (!from || !to) return;

  function stampNow() {
    var stamp = document.querySelector('[data-live-stamp]');
    if (!stamp) return;
    var d = new Date();
    stamp.textContent = 'آخر تحديث ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function paint(payload) {
    var nodes = document.querySelectorAll('[data-live]');
    for (var i = 0; i < nodes.length; i++) {
      (function (node) {
        var value = payload.display[node.getAttribute('data-live')];
        if (value == null || node.textContent === value) return;
        node.textContent = value;
        node.classList.remove('is-changed');
        void node.offsetWidth;
        node.classList.add('is-changed');
        setTimeout(function () { node.classList.remove('is-changed'); }, 1400);
      })(nodes[i]);
    }
    stampNow();
  }

  var busy = false;
  function tick() {
    if (busy || document.visibilityState === 'hidden') return;
    busy = true;
    fetch('/api/metrics?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to), {
      headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin',
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (payload) { if (payload && payload.display) paint(payload); })
      .catch(function () {})
      .then(function () { busy = false; });
  }

  setInterval(tick, 15000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') tick();
  });
})();
