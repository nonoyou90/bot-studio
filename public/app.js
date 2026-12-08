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

/* A table wider than a phone screen scrolls inside its card instead of pushing
   the whole page sideways. Wrapping it here keeps ten route files from having
   to remember, and costs nothing on a wide screen where it never overflows. */
(function () {
  function wrapTables() {
    var tables = document.querySelectorAll('table');
    for (var i = 0; i < tables.length; i += 1) {
      var table = tables[i];
      if (table.closest('.tbl-scroll')) continue;
      var box = document.createElement('div');
      box.className = 'tbl-scroll';
      table.parentNode.insertBefore(box, table);
      box.appendChild(table);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wrapTables);
  else wrapTables();
})();

/* The file picker is ours, not the browser's: the chosen file's name goes into
   the Arabic label beside the button instead of the browser's own wording. */
(function () {
  function wire() {
    var picks = document.querySelectorAll('.file-pick');
    for (var i = 0; i < picks.length; i += 1) {
      (function (pick) {
        var input = pick.querySelector('input[type=file]');
        var name = pick.querySelector('[data-file-name]');
        if (!input || !name) return;
        input.addEventListener('change', function () {
          var file = input.files && input.files[0];
          name.textContent = file ? file.name : 'ما اخترت ملف بعد';
          name.setAttribute('dir', file ? 'ltr' : 'rtl');
        });
      })(picks[i]);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();

/* On a phone the rail is a bar along the bottom that scrolls sideways: open it
   on the screen the person is actually looking at, not at its first item. */
(function () {
  function showActive() {
    if (!window.matchMedia || !window.matchMedia('(max-width: 760px)').matches) return;
    var bar = document.querySelector('.rail');
    var active = document.querySelector('.rail-nav .rail-item.is-active');
    if (!bar || !active) return;
    // Measured against the bar's own box, so it lands the same in RTL and LTR.
    var r = active.getBoundingClientRect();
    var b = bar.getBoundingClientRect();
    bar.scrollLeft += (r.left + r.width / 2) - (b.left + b.width / 2);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showActive);
  else showActive();
})();


/* A tab strip on a phone is one line that scrolls sideways: open it on the tab
   the person is actually reading. */
(function () {
  function showTab() {
    if (!window.matchMedia || !window.matchMedia('(max-width: 760px)').matches) return;
    var strips = document.querySelectorAll('.tabs, .inbox-tabs');
    for (var i = 0; i < strips.length; i += 1) {
      var strip = strips[i];
      var active = strip.querySelector('.is-active');
      if (!active) continue;
      var r = active.getBoundingClientRect();
      var b = strip.getBoundingClientRect();
      strip.scrollLeft += (r.left + r.width / 2) - (b.left + b.width / 2);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showTab);
  else showTab();
})();

// ---------------------------------------------------------------------------
// The shell's two controls: the rail folds to an icon strip and back, and the
// palette finds any door by name. Both remember nothing they should not: the
// rail keeps its width in localStorage, the palette forgets on close.
// ---------------------------------------------------------------------------
(function () {
  var root = document.documentElement;
  var toggle = document.querySelector('[data-rail-toggle]');
  var brand = document.querySelector('.rail-brand');

  function setRail(mode) {
    if (mode === 'collapsed') root.setAttribute('data-rail', 'collapsed');
    else root.removeAttribute('data-rail');
    if (toggle) toggle.setAttribute('aria-pressed', mode === 'collapsed' ? 'true' : 'false');
    try { localStorage.setItem('bs-rail', mode); } catch (e) {}
  }
  if (toggle) {
    toggle.addEventListener('click', function () {
      setRail(root.getAttribute('data-rail') === 'collapsed' ? 'expanded' : 'collapsed');
    });
  }
  if (brand) {
    brand.addEventListener('click', function (ev) {
      if (root.getAttribute('data-rail') !== 'collapsed') return;
      ev.preventDefault();
      setRail('expanded');
    });
  }

  var box = document.getElementById('palette');
  if (!box) return;
  var input = box.querySelector('[data-palette-input]');
  var empty = box.querySelector('[data-palette-empty]');
  var items = Array.prototype.slice.call(box.querySelectorAll('[data-palette-item]'));
  var pick = -1;

  function visible() {
    return items.filter(function (item) { return !item.hidden; });
  }
  function mark(index) {
    items.forEach(function (item) { item.removeAttribute('data-pick'); });
    var shown = visible();
    if (!shown.length) { pick = -1; return; }
    pick = Math.max(0, Math.min(shown.length - 1, index));
    shown[pick].setAttribute('data-pick', '1');
    shown[pick].scrollIntoView({ block: 'nearest' });
  }
  function filter() {
    var term = String(input.value || '').trim().toLowerCase();
    var shown = 0;
    items.forEach(function (item) {
      var label = String(item.getAttribute('data-label') || '').toLowerCase();
      var hit = !term || label.indexOf(term) !== -1;
      item.hidden = !hit;
      if (hit) shown += 1;
    });
    if (empty) empty.hidden = shown > 0;
    mark(0);
  }
  function open() {
    box.hidden = false;
    if (input) { input.value = ''; filter(); input.focus(); }
  }
  function close() {
    box.hidden = true;
  }
  function isOpen() { return !box.hidden; }

  Array.prototype.forEach.call(document.querySelectorAll('[data-palette-open]'), function (el) {
    el.addEventListener('click', open);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-palette-close]'), function (el) {
    el.addEventListener('click', close);
  });
  if (input) input.addEventListener('input', filter);
  box.addEventListener('click', function (ev) {
    var hit = ev.target.closest('[data-palette-item]');
    if (hit) close();
  });
  document.addEventListener('keydown', function (ev) {
    var key = ev.key || '';
    if ((ev.metaKey || ev.ctrlKey) && (key === 'k' || key === 'K')) {
      ev.preventDefault();
      if (isOpen()) close(); else open();
      return;
    }
    if (!isOpen()) return;
    if (key === 'Escape') { close(); return; }
    if (key === 'ArrowDown') { ev.preventDefault(); mark(pick + 1); return; }
    if (key === 'ArrowUp') { ev.preventDefault(); mark(pick - 1); return; }
    if (key === 'Enter') {
      var shown = visible();
      if (shown[pick]) { ev.preventDefault(); window.location.href = shown[pick].getAttribute('href'); }
    }
  });
})();
