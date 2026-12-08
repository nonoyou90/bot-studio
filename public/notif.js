'use strict';
(function () {
  // The bell: an unread count in the header and the tab title, a slide-over
  // feed, the device channel, and a fallback in-tab alert when push is not
  // granted. Same 15 second rhythm as the numbers, so nothing needs a reload.
  var sheet = document.getElementById('notif-sheet');
  var bell = document.querySelector('[data-bell]');
  var countEl = document.querySelector('[data-bell-count]');
  var body = sheet ? sheet.querySelector('[data-notif-body]') : null;
  var headline = sheet ? sheet.querySelector('[data-notif-headline]') : null;
  var readAll = sheet ? sheet.querySelector('[data-notif-readall]') : null;
  var baseTitle = document.title;
  var lastCount = -1;
  var lastSeenId = 0;
  var pushActive = false;
  // The bell speaks the language the page is drawn in, not the language the
  // alert was stored in.
  var EN = String(document.documentElement.lang || 'ar').toLowerCase().indexOf('en') === 0;
  function T(ar, en) { return EN ? en : ar; }

  var ICONS = {
    handoff: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.4"/><path d="M5.5 20c0-3.3 2.9-5.6 6.5-5.6s6.5 2.3 6.5 5.6"/></svg>',
    booking: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M9 15l2.2 2.2L15.5 13"/></svg>',
    cancellation: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M9.5 13.5l5 4M14.5 13.5l-5 4"/></svg>',
    waitlist: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>',
    unanswered: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.6-2.3 1.9-2.3 3.4"/><path d="M12 17.2h.01"/></svg>',
    limit: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/><path d="M4 17h16"/></svg>',
  };
  var ACTION = {
    handoff: T('ردّ الآن', 'Reply now'),
    booking: T('افتح الحجز', 'Open the booking'),
    cancellation: T('راجع القائمة', 'Review the list'),
    waitlist: T('راجع العرض', 'Review the offer'),
    unanswered: T('أضف الجواب', 'Add the answer'),
    limit: T('راجع الخطة', 'Review the plan'),
  };

  function esc(text) {
    return String(text == null ? '' : text).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function paint(n) {
    lastCount = n;
    if (countEl) {
      countEl.textContent = n > 99 ? '99+' : String(n);
      countEl.hidden = n <= 0;
    }
    if (bell) bell.classList.toggle('has-unread', n > 0);
    document.title = n > 0 ? '(' + n + ') ' + baseTitle : baseTitle;
    if (headline) headline.textContent = n > 0 ? n + T(' غير مقروء', ' unread') : T('كل شي مقروء', 'Everything is read');
  }

  function row(item) {
    var href = item.href || '/notifications';
    var meta = [item.at, item.patient, item.service].filter(Boolean).join(' · ');
    var flags = '';
    if (item.muted) flags += '<span class="notif-flag">' + T('مكتوم', 'Muted') + '</span>';
    if (item.escalated) flags += '<span class="notif-flag is-alert">' + T('صُعّد إلى ', 'Escalated to ') + esc(item.escalatedTo || T('المالك', 'the owner')) + '</span>';
    if (item.assignee) flags += '<span class="notif-flag is-soft">' + esc(item.assignee) + '</span>';
    var kind = esc(item.kind);
    return '<div class="notif-item' + (item.muted ? ' is-muted' : '') + '" data-session="' + (item.sessionId || '') + '">' +
      '<a class="notif-row' + (item.unread ? ' is-unread' : '') + '" href="' + esc(href) + '" data-id="' + item.id + '">' +
      '<span class="notif-ico k-' + kind + '">' + (ICONS[item.kind] || ICONS.handoff) + '</span>' +
      '<span class="notif-main"><strong>' + esc(item.title) + '</strong>' +
      (item.body ? '<span class="muted">' + esc(item.body) + '</span>' : '') +
      '<span class="notif-meta">' + esc(meta) + flags + '</span></span>' +
      '<span class="notif-go">' + esc(ACTION[item.kind] || T('افتح', 'Open')) + '</span></a>' +
      (item.sessionId ? '<details class="mute-menu"><summary aria-label="' + T('كتم المحادثة', 'Mute the conversation') + '">⋯</summary><div class="mute-opts">' +
        '<button type="button" data-mute="hour">' + T('كتم ساعة', 'Mute for an hour') + '</button>' +
        '<button type="button" data-mute="tomorrow">' + T('كتم لبكرة', 'Mute until tomorrow') + '</button>' +
        '<button type="button" data-mute="off">' + T('إلغاء الكتم', 'Unmute') + '</button></div></details>' : '') +
      '</div>';
  }

  function paintFeed(payload) {
    var groups = payload.groups || {};
    var order = [['today', T('اليوم', 'Today')], ['yesterday', T('أمس', 'Yesterday')], ['older', T('أقدم', 'Older')]];
    var html = '';
    order.forEach(function (pair) {
      var items = groups[pair[0]] || [];
      if (!items.length) return;
      html += '<div class="notif-group">' + pair[1] + '</div>' + items.map(row).join('');
    });
    var empty = !html;
    body.innerHTML = html || '<div class="notif-empty">' + T('لا إشعارات', 'No notifications') + '</div>';
    // With nothing in the panel there is nothing to mark, and a headline about
    // read state would be arguing with the empty line under it.
    if (headline) headline.textContent = empty ? '' : headline.textContent;
    if (readAll) readAll.hidden = empty;
    if (sheet) sheet.classList.toggle('is-empty', empty);
  }

  function loadFeed() {
    body.innerHTML = '<p class="muted" style="padding:12px">' + T('جاري التحميل…', 'Loading…') + '</p>';
    fetch('/api/notifications', { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (payload) {
        if (!payload) { body.innerHTML = '<div class="notif-empty">' + T('ما قدرنا نجيب الإشعارات.', 'We could not load the notifications.') + '</div>'; return; }
        paint(payload.count || 0);
        paintFeed(payload);
      })
      .catch(function () { body.innerHTML = '<div class="notif-empty">' + T('ما قدرنا نجيب الإشعارات.', 'We could not load the notifications.') + '</div>'; });
  }

  // The fallback: when push is not granted, the tab itself speaks up as soon as
  // a new notification lands in the poll.
  function alertLatest(latest) {
    if (!latest || !latest.id || latest.id <= lastSeenId) { if (latest && latest.id) lastSeenId = latest.id; return; }
    lastSeenId = latest.id;
    if (pushActive) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      var note = new Notification(latest.title || T('منصة العيادة', 'The clinic platform'), { body: latest.body || '', dir: EN ? 'ltr' : 'rtl', lang: EN ? 'en' : 'ar', tag: 'notif-' + latest.id });
      note.onclick = function () {
        window.focus();
        if (latest.href) window.location.href = latest.href;
        note.close();
      };
    } catch (err) { /* the count is still right */ }
  }

  function loadCount() {
    fetch('/api/notifications?count=1', { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (payload) {
        if (!payload) return;
        var grew = payload.count > lastCount && lastCount >= 0;
        if (payload.count !== lastCount) paint(payload.count || 0);
        if (grew) alertLatest(payload.latest);
        else if (payload.latest && payload.latest.id) lastSeenId = Math.max(lastSeenId, payload.latest.id);
        if (grew && sheet && !sheet.hidden) loadFeed();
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
  if (sheet) {
    Array.prototype.forEach.call(sheet.querySelectorAll('[data-notif-close]'), function (el) {
      el.addEventListener('click', close);
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !sheet.hidden) close();
    });
  }

  if (body) {
    // A row marks itself read and then follows its deep link.
    body.addEventListener('click', function (ev) {
      var mute = ev.target.closest('[data-mute]');
      if (mute) {
        ev.preventDefault();
        var item = mute.closest('.notif-item');
        var sessionId = item ? item.getAttribute('data-session') : '';
        if (!sessionId) return;
        var data = new URLSearchParams();
        data.set('session_id', sessionId);
        data.set('until', mute.getAttribute('data-mute'));
        data.set('back', '/notifications');
        mute.closest('details').open = false;
        fetch('/notifications/mute', {
          method: 'POST', body: data, credentials: 'same-origin', headers: { Accept: 'application/json' },
        }).then(function (r) { return r.ok ? r.json() : null; }).then(function (out) {
          if (out && out.note) {
            var line = document.createElement('div');
            line.className = 'notif-flash';
            line.textContent = out.note;
            body.insertBefore(line, body.firstChild);
            setTimeout(function () { line.remove(); }, 4000);
          }
          loadFeed();
        }).catch(function () {});
        return;
      }
      var link = ev.target.closest('.notif-row');
      if (!link) return;
      var id = link.getAttribute('data-id');
      link.classList.remove('is-unread');
      if (id && !link.getAttribute('data-seen')) {
        link.setAttribute('data-seen', '1');
        try {
          var read = new URLSearchParams();
          read.set('id', id);
          fetch('/notifications/read', {
            method: 'POST', body: read, credentials: 'same-origin',
            headers: { Accept: 'application/json' }, keepalive: true,
          }).then(function (r) { return r.ok ? r.json() : null; }).then(function (out) {
            if (out && typeof out.count === 'number') paint(out.count);
          }).catch(function () {});
        } catch (err) { /* the link still works */ }
      }
    });
  }

  if (readAll) {
    readAll.addEventListener('click', function () {
      var data = new URLSearchParams();
      data.set('all', '1');
      fetch('/notifications/read', { method: 'POST', body: data, credentials: 'same-origin', headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (out) {
          if (out && typeof out.count === 'number') paint(out.count);
          if (body) Array.prototype.forEach.call(body.querySelectorAll('.notif-row'), function (el) { el.classList.remove('is-unread'); });
        })
        .catch(function () {});
    });
  }

  /* ---------------- the device channel ---------------- */

  var pushBox = document.querySelector('[data-push-box]');
  var pushState = pushBox ? pushBox.querySelector('[data-push-state]') : null;

  function say(text, tone) {
    if (!pushState) return;
    pushState.textContent = text;
    pushState.className = 'push-state' + (tone ? ' is-' + tone : '');
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = window.atob(base64);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }

  function registerWorker() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    return navigator.serviceWorker.register('/sw.js').then(function (reg) { return reg; }).catch(function () { return null; });
  }

  function currentSubscription() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      return reg ? reg.pushManager.getSubscription() : null;
    }).catch(function () { return null; });
  }

  function reportDevice() {
    if (!pushBox) return;
    var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supported) { say(T('هذا المتصفح ما يدعم إشعارات الموبايل. بنستخدم تنبيه داخل التاب.', 'This browser does not support mobile notifications, so an alert inside the tab is used instead.'), 'warn'); return; }
    currentSubscription().then(function (sub) {
      pushActive = Boolean(sub);
      if (sub) say(T('الإشعارات مفعّلة على هذا الجهاز.', 'Notifications are on for this device.'), 'ok');
      else if (Notification.permission === 'denied') say(T('الإذن مرفوض من المتصفح. فعّله من إعدادات الموقع.', 'The browser has refused the permission. Turn it on in the site settings.'), 'warn');
      else say(T('الإشعارات مو مفعّلة على هذا الجهاز بعد.', 'Notifications are not on for this device yet.'));
    });
  }

  if (pushBox) {
    registerWorker().then(reportDevice);
    var enable = pushBox.querySelector('[data-push-enable]');
    var test = pushBox.querySelector('[data-push-test]');
    var off = pushBox.querySelector('[data-push-off]');

    if (enable) {
      enable.addEventListener('click', function () {
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) { say(T('هذا المتصفح ما يدعم إشعارات الموبايل.', 'This browser does not support mobile notifications.'), 'warn'); return; }
        say(T('نطلب الإذن من المتصفح…', 'Asking the browser for permission…'));
        Notification.requestPermission().then(function (permission) {
          if (permission !== 'granted') { say(T('ما انعطى الإذن. تقدر تسمح من إعدادات الموقع.', 'The permission was not given. You can allow it in the site settings.'), 'warn'); return null; }
          return registerWorker().then(function (reg) {
            if (!reg) { say(T('ما قدرنا نسجل خدمة الإشعارات.', 'We could not register the notification service.'), 'warn'); return null; }
            return fetch('/api/push/key', { headers: { Accept: 'application/json' } })
              .then(function (r) { return r.json(); })
              .then(function (out) {
                return reg.pushManager.subscribe({
                  userVisibleOnly: true,
                  applicationServerKey: urlBase64ToUint8Array(out.key),
                });
              })
              .then(function (sub) {
                return fetch('/api/push/subscribe', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                  credentials: 'same-origin',
                  body: JSON.stringify({ subscription: sub.toJSON() }),
                });
              })
              .then(function (r) { return r.ok ? r.json() : null; })
              .then(function (out) {
                if (!out || !out.ok) { say(T('المتصفح رفض الاشتراك. جرّب متصفح ثاني.', 'The browser refused the subscription. Try another browser.'), 'warn'); return; }
                pushActive = true;
                say(T('تم. الإشعارات مفعّلة على هذا الجهاز (', 'Done. Notifications are on for this device (') + out.devices + T(' جهاز مسجل).', ' devices registered).'), 'ok');
              });
          });
        }).catch(function () { say(T('صار خطأ في تفعيل الإشعارات.', 'Something went wrong turning the notifications on.'), 'warn'); });
      });
    }

    if (test) {
      test.addEventListener('click', function () {
        say(T('جاري إرسال إشعار تجريبي…', 'Sending a test notification…'));
        fetch('/notifications/push-test', { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } })
          .then(function (r) { return r.json(); })
          .then(function (out) { say(out.note || T('تم.', 'Done.'), out.ok ? 'ok' : 'warn'); })
          .catch(function () { say(T('ما قدرنا نرسل الإشعار التجريبي.', 'We could not send the test notification.'), 'warn'); });
      });
    }

    if (off) {
      off.addEventListener('click', function () {
        currentSubscription().then(function (sub) {
          if (!sub) { say(T('ما فيه اشتراك على هذا الجهاز أصلًا.', 'There is no subscription on this device.')); return; }
          var endpoint = sub.endpoint;
          sub.unsubscribe().then(function () {
            return fetch('/api/push/unsubscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              credentials: 'same-origin',
              body: JSON.stringify({ endpoint: endpoint }),
            });
          }).then(function () {
            pushActive = false;
            say(T('تم إيقاف الإشعارات على هذا الجهاز.', 'Notifications are off for this device.'));
          });
        }).catch(function () { say(T('ما قدرنا نوقف الاشتراك.', 'We could not stop the subscription.'), 'warn'); });
      });
    }
  }

  paint(Number(countEl ? countEl.textContent : 0) || 0);
  loadCount();
  setInterval(function () {
    if (document.visibilityState === 'hidden') return;
    loadCount();
    if (sheet && !sheet.hidden) loadFeed();
  }, 15000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') loadCount();
  });
})();
