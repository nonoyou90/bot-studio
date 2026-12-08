'use strict';
(function () {
  // The install door: the browser says the app can be installed, so we show the
  // button. Tapping it asks the browser to install. On a phone whose browser
  // does not offer that, the button opens the page that explains it.
  var doors = Array.prototype.slice.call(document.querySelectorAll('[data-install], [data-install-big]'));
  var prompt = null;
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    (window.navigator && window.navigator.standalone === true);

  function show(on) {
    doors.forEach(function (b) {
      if (on) b.removeAttribute('hidden');
      else b.setAttribute('hidden', '');
    });
  }

  if (standalone) {
    document.documentElement.setAttribute('data-standalone', 'on');
    show(false);
  }

  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    prompt = ev;
    show(true);
  });

  window.addEventListener('appinstalled', function () {
    prompt = null;
    show(false);
  });

  document.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-install], [data-install-big]') : null;
    if (!btn) return;
    if (!prompt) {
      // No install event from this browser: the page explains the two paths.
      if (window.location.pathname !== '/app') { window.location.href = '/app'; return; }
      var steps = document.getElementById('app-steps');
      if (steps && steps.scrollIntoView) steps.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var note = document.querySelector('[data-install-note]');
      if (note) note.textContent = 'المتصفح ده ما بيعرضش نافذة تثبيت. اتبع الخطوات اللي تحت حسب نوع جوالك.';
      return;
    }
    prompt.prompt();
    var done = prompt.userChoice;
    prompt = null;
    if (done && done.then) done.then(function () { show(false); });
    else show(false);
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }
})();
