(function () {
  // modal: open from any [data-modal-open="id"], close on the overlay, the X or Esc
  document.addEventListener('click', function (ev) {
    var opener = ev.target.closest('[data-modal-open]');
    if (opener) {
      var box = document.getElementById(opener.getAttribute('data-modal-open'));
      if (box) {
        box.hidden = false;
        var focusable = box.querySelector('input, textarea, select, button');
        if (focusable) setTimeout(function () { focusable.focus(); }, 60);
      }
      return;
    }
    if (ev.target.closest('[data-modal-close]') || ev.target.classList.contains('modal-overlay')) {
      var overlay = ev.target.closest('.modal-overlay');
      if (overlay) overlay.hidden = true;
    }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    Array.prototype.forEach.call(document.querySelectorAll('.modal-overlay:not([hidden])'), function (el) { el.hidden = true; });
  });

  // toasts leave on their own after a few seconds
  Array.prototype.forEach.call(document.querySelectorAll('.toasts .toast'), function (toast, i) {
    setTimeout(function () {
      toast.classList.add('is-out');
      setTimeout(function () { toast.remove(); }, 260);
    }, 4200 + i * 200);
  });

  // Theme: two explicit choices rather than a toggle, so the control always
  // shows which mode is on.
  function paintTheme(mode) {
    document.documentElement.setAttribute('data-theme', mode);
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-set]'), function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-theme-set') === mode ? 'true' : 'false');
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-theme-set]'), function (b) {
    b.addEventListener('click', function () {
      var mode = b.getAttribute('data-theme-set') === 'dark' ? 'dark' : 'light';
      paintTheme(mode);
      try { localStorage.setItem('bs-theme', mode); } catch (e) {}
    });
  });
  paintTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');

  // Secondary blocks stay the way this user left them, per page and per block.
  var who = document.body.getAttribute('data-user') || '';
  Array.prototype.forEach.call(document.querySelectorAll('details[data-panel]'), function (el) {
    var key = 'bs-panel:' + who + ':' + location.pathname + ':' + el.getAttribute('data-panel');
    try { if (localStorage.getItem(key) === '1') el.open = true; } catch (e) {}
    el.addEventListener('toggle', function () {
      try { localStorage.setItem(key, el.open ? '1' : '0'); } catch (e) {}
    });
  });
})();

// The Arabic time control keeps a hidden 24-hour "HH:MM" in step with its three
// selects, so the route that reads the field never sees a different shape.
document.addEventListener('change', function (ev) {
  var box = ev.target && ev.target.closest ? ev.target.closest('[data-tin]') : null;
  if (!box) return;
  var hv = box.querySelector('.tin-h').value;
  var mv = box.querySelector('.tin-m').value;
  var pv = box.querySelector('.tin-p').value;
  var pad = function (n) { return n < 10 ? '0' + n : String(n); };
  var hidden = box.querySelector('input[type="hidden"]');
  if (!hidden) return;
  if (hv === '' || mv === '' || pv === '') { hidden.value = ''; return; }
  var h = Number(hv) % 12;
  if (pv === 'pm') h += 12;
  hidden.value = pad(h) + ':' + pad(Number(mv));
});

// The Arabic date control composes the same ISO date the route already reads.
document.addEventListener('change', function (ev) {
  var box = ev.target && ev.target.closest ? ev.target.closest('[data-din]') : null;
  if (!box) return;
  var d = box.querySelector('.din-d').value;
  var m = box.querySelector('.din-m').value;
  var y = box.querySelector('.din-y').value;
  var pad = function (n) { return Number(n) < 10 ? '0' + Number(n) : String(Number(n)); };
  var hidden = box.querySelector('input[type="hidden"]');
  if (!hidden) return;
  hidden.value = (d && m && y) ? y + '-' + pad(m) + '-' + pad(d) : '';
});
