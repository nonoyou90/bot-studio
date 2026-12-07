(function () {
  var root = document.getElementById('chat');
  if (!root) return;
  var slug = root.getAttribute('data-slug');
  var preset = root.getAttribute('data-session');
  var log = document.getElementById('log');
  var form = document.getElementById('form');
  var input = document.getElementById('text');
  var chips = document.getElementById('chips');
  var storeKey = 'bs_chat_' + slug;
  var sessionId = preset || null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function linkify(text) {
    return esc(text).replace(/(https?:\/\/[^\s]+|tel:[^\s]+)/g, function (url) {
      var label = url.replace(/^https?:\/\//, '').replace(/^tel:/, '');
      return '<a href="' + url + '" target="_blank" rel="noopener">' + label + '</a>';
    });
  }

  function scroll() { log.scrollTop = log.scrollHeight; }

  function bubble(role, text, who) {
    var el = document.createElement('div');
    el.className = 'msg ' + (role === 'user' ? 'msg-user' : role === 'staff' ? 'msg-staff' : 'msg-bot');
    // The visitor is the patient here, keyed by the session so their face stays
    // the same for as long as the conversation lasts.
    var av = window.BSAvatar
      ? BSAvatar.nextHtml(log, role, { name: role === 'user' ? 'أنت' : (who || ''), phone: sessionId || slug })
      : '';
    if (av) el.insertAdjacentHTML('afterbegin', av);
    if (who) {
      var label = document.createElement('span');
      label.className = 'msg-who';
      label.textContent = who;
      el.appendChild(label);
    }
    el.insertAdjacentHTML('beforeend', linkify(text));
    var time = document.createElement('span');
    time.className = 'msg-time';
    var d = new Date();
    time.textContent = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
    el.appendChild(time);
    log.appendChild(el);
    scroll();
  }

  function typing(on) {
    var existing = document.getElementById('typing');
    if (existing) existing.remove();
    if (!on) return;
    var el = document.createElement('div');
    el.className = 'msg msg-bot';
    el.id = 'typing';
    el.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    log.appendChild(el);
    scroll();
  }

  function api(path, opts) {
    return fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}))
      .then(function (r) { return r.json(); });
  }

  function renderAll(messages) {
    (messages || []).forEach(function (m) {
      if (m.role === 'system') {
        var note = document.createElement('div');
        note.className = 'msg-system';
        note.textContent = m.body;
        log.appendChild(note);
        return;
      }
      if (m.role === 'user') return bubble('user', m.body);
      if (m.role === 'staff') return bubble('staff', m.body, 'الاستقبال');
      return bubble('bot', m.body);
    });
  }

  function showStart() {
    var sys = document.createElement('div');
    sys.className = 'chat-sys';
    sys.textContent = 'بداية المحادثة — اكتب رسالتك زي العميل';
    log.appendChild(sys);
  }

  // A session is only created when the visitor actually sends something, so
  // opening the preview leaves nothing behind in the clinic's conversation list.
  function startNew() {
    return api('/api/sessions', { method: 'POST', body: JSON.stringify({ slug: slug }) }).then(function (data) {
      if (data.sessionId) {
        sessionId = data.sessionId;
        localStorage.setItem(storeKey, sessionId);
      }
    });
  }

  function start() {
    if (sessionId) {
      return api('/api/sessions/' + sessionId).then(function (data) {
        if (data.error) return startNew();
        renderAll(data.messages);
        localStorage.setItem(storeKey, sessionId);
      });
    }
    var saved = localStorage.getItem(storeKey);
    if (saved) {
      sessionId = saved;
      return api('/api/sessions/' + sessionId).then(function (data) {
        if (data.error) return startNew();
        renderAll(data.messages);
      });
    }
    showStart();
    return Promise.resolve();
  }

  function send(text) {
    text = String(text || '').trim();
    if (!text) return;
    if (!sessionId) return startNew().then(function () { send(text); });
    bubble('user', text);
    input.value = '';
    typing(true);
    api('/api/sessions/' + sessionId + '/messages', { method: 'POST', body: JSON.stringify({ text: text }) })
      .then(function (data) {
        typing(false);
        var replies = data.replies || [];
        replies.forEach(function (r, i) {
          setTimeout(function () { bubble('bot', r); }, i * 300);
        });
      })
      .catch(function () { typing(false); bubble('bot', 'صار خطأ في الاتصال، جرّب مرة ثانية.'); });
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    send(input.value);
  });

  chips.addEventListener('click', function (ev) {
    var btn = ev.target.closest('.chip');
    if (btn) send(btn.textContent);
  });

  start();
})();
