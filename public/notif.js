(function () {
  // The bell: an unread count in the header and the tab title, and a slide-over
  // feed. Same 15 second rhythm as the numbers, so nothing needs a reload.
  var sheet = document.getElementById('notif-sheet');
  if (!sheet) return;
  var bell = document.querySelector('[data-bell]');
  var countEl = document.querySelector('[data-bell-count]');
  var body = sheet.querySelector('[data-notif-body]');
  var headline = sheet.querySelector('[data-notif-headline]');
  var readAll = sheet.querySelector('[data-notif-readall]');
  var baseTitle = document.title;
  var lastCount = -1;

  function paint(n) {
    lastCount = n;
    if (countEl) {
      countEl.textContent = n > 99 ? '99+' : String(n);
      countEl.hidden = n <= 0;
    }
    if (bell) bell.classList.toggle('has-unread', n > 0);
    document.title = n > 0 ? '(' + n + ') ' + baseTitle : baseTitle;
    if (headline) headline.textContent = n > 0 ? n + ' غير مقروء' : 'كل شي مقروء';
  }

  // One icon per kind, so the shape says what happened before the words do.
  var ICONS = {
    handoff: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.4"/><path d="M5.5 20c0-3.3 2.9-5.6 6.5-5.6s6.5 2.3 6.5 5.6"/></svg>',
    booking: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M9 15l2.2 2.2L15.5 13"/></svg>',
    cancellation: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M9.5 13.5l5 4M14.5 13.5l-5 4"/></svg>',
    waitlist: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>',
    unanswered: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.6-2.3 1.9-2.3 3.4"/><path d="M12 17.2h.01"/></svg>',
    limit: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/><path d="M4 17h16"/></svg>'
  };
  var ACTION = {
    handoff: 'ردّ الآن',
    booking: 'افتح الحجز',
    cancellation: 'راجع القائمة',
    waitlist: 'راجع العرض',
    unanswered: 'أضف الجواب',
    limit: 'راجع الخطة'
  };

  function esc(text) {
    return String(text == null ? '' : text).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function row(item) {
    var href = item.href || '/notifications';
    var meta = [item.at, item.patient, item.service].filter(Boolean).join(' · ');
    var kind = esc(item.kind);
    return '<a class="notif-row' + (item.unread ? ' is-unread' : '') + '" href="' + esc(href) + '" data-id="' + item.id + '">' +
      '<span class="notif-ico k-' + kind + '">' + (ICONS[item.kind] || ICONS.handoff) + '</span>' +
      '<span class="notif-main"><strong>' + esc(item.title) + '</strong>' +
      (item.body ? '<span class="muted">' + esc(item.body) + '</span>' : '') +
      '<span class="notif-meta">' + esc(meta) + '</span></span>' +
      '<span class="notif-go">' + esc(ACTION[item.kind] || 'افتح') + '</span></a>';
  }

  function paintFeed(payload) {
    var groups = payload.groups || {};
    var order = [['today', 'اليوم'], ['yesterday', 'أمس'], ['older', 'أقدم']];
    var html = '';
    order.forEach(function (pair) {
      var items = groups[pair[0]] || [];
      if (!items.length) return;
      html += '<div class="notif-group">' + pair[1] + '</div>' + items.map(row).join('');
    });
    body.innerHTML = html || '<div class="notif-empty">ما فيه إشعارات بعد.</div>';
  }

  function loadFeed() {
    body.innerHTML = '<p class="muted" style="padding:12px">جاري التحميل…</p>';
    fetch('/api/notifications', { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (payload) {
        if (!payload) { body.innerHTML = '<div class="notif-empty">ما قدرنا نجيب الإشعارات.</div>'; return; }
        paint(payload.count || 0);
        paintFeed(payload);
      })
      .catch(function () { body.innerHTML = '<div class="notif-empty">ما قدرنا نجيب الإشعارات.</div>'; });
  }

  function loadCount() {
    fetch('/api/notifications?count=1', { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (payload) {
        if (!payload) return;
        if (payload.count !== lastCount) paint(payload.count || 0);
      })
      .catch(function () {});
  }

  function open() {
    sheet.hidden = false;
    document.body.style.overflow = 'hidden';
    loadFeed();
  }
  function close() {
    sheet.hidden = true;
    document.body.style.overflow = '';
  }

  if (bell) bell.addEventListener('click', open);
  Array.prototype.forEach.call(sheet.querySelectorAll('[data-notif-close]'), function (el) {
    el.addEventListener('click', close);
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && !sheet.hidden) close();
  });

  // A row marks itself read and then follows its deep link.
  body.addEventListener('click', function (ev) {
    var link = ev.target.closest('.notif-row');
    if (!link) return;
    var id = link.getAttribute('data-id');
    link.classList.remove('is-unread');
    if (id && !link.getAttribute('data-seen')) {
      link.setAttribute('data-seen', '1');
      try {
        var data = new URLSearchParams();
        data.set('id', id);
        fetch('/notifications/read', {
          method: 'POST', body: data, credentials: 'same-origin',
          headers: { Accept: 'application/json' }, keepalive: true,
        }).then(function (r) { return r.ok ? r.json() : null; }).then(function (out) {
          if (out && typeof out.count === 'number') paint(out.count);
        }).catch(function () {});
      } catch (err) { /* the link still works */ }
    }
  });

  if (readAll) {
    readAll.addEventListener('click', function () {
      var data = new URLSearchParams();
      data.set('all', '1');
      fetch('/notifications/read', { method: 'POST', body: data, credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (out) {
          if (out && typeof out.count === 'number') paint(out.count);
          Array.prototype.forEach.call(body.querySelectorAll('.notif-row'), function (el) { el.classList.remove('is-unread'); });
        })
        .catch(function () {});
    });
  }

  paint(Number(countEl ? countEl.textContent : 0) || 0);
  loadCount();
  setInterval(function () {
    if (document.visibilityState === 'hidden') return;
    loadCount();
    if (!sheet.hidden) loadFeed();
  }, 15000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') loadCount();
  });
})();
