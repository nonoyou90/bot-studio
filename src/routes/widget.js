'use strict';
// The clinic's own website: a chat window a patient can open from the clinic's
// page, answering from the same brain as WhatsApp.
//
// One line to paste:
//   <script src="https://<platform>/widget.js" data-clinic="<slug>" defer></script>
//
// The page and its endpoint are public by design, so they are keyed by the
// clinic's slug, rate-limited, and the visitor's session id travels in an
// encrypted cookie: a hand-edited cookie cannot open someone else's chat.
const express = require('express');
const { getDb } = require('../store');
const ai = require('../lib/ai');
const bot = require('../lib/bot');
const security = require('../lib/security');
const plans = require('../lib/plans');

const router = express.Router();

function e(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clinic(db, slug) {
  const biz = db.prepare('SELECT * FROM businesses WHERE slug = ?').get(String(slug || ''));
  return biz || null;
}

const sayLimit = security.limiter({ windowMs: 10 * 60 * 1000, max: 60 });

// The visitor's thread for this clinic, kept in the session the app already
// signs: no new cookie, and nothing the browser can edit into another visitor's
// conversation.
function visitorSession(db, req, res, biz) {
  const bag = (req.session && req.session.widgetSessions) || {};
  const known = bag[biz.id];
  if (known) {
    const row = db.prepare('SELECT id FROM chat_sessions WHERE id = ? AND business_id = ?').get(known, biz.id);
    if (row) return row.id;
  }
  const made = bot.createSession(db, biz.id);
  db.prepare("UPDATE chat_sessions SET channel = 'web' WHERE id = ?").run(made);
  if (req.session) req.session.widgetSessions = Object.assign({}, bag, { [biz.id]: made });
  return made;
}

function page(db, biz) {
  const name = biz.name || 'العيادة';
  // Absolute, not relative: the page lives at /w/<slug> with no trailing slash,
  // so a bare 'say' would resolve to /w/say and 404.
  const sayPath = '/w/' + biz.slug + '/say';
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${e(name)}</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;height:100%;background:#f4f6f7;color:#111827;
    font-family:"Noto Kufi Arabic",system-ui,-apple-system,"Segoe UI",sans-serif}
  .wrap{display:flex;flex-direction:column;height:100%;max-width:520px;margin:0 auto;background:#fff}
  .head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid #eef1f4;background:#0f3d3e;color:#fff}
  .mark{width:34px;height:34px;border-radius:10px;background:rgba(255,255,255,.16);display:flex;
    align-items:center;justify-content:center;font-weight:700}
  .head b{display:block;font-size:14px}
  .head span{display:block;font-size:11px;opacity:.8}
  .log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px;background:#f7f9fa}
  .msg{max-width:82%;padding:10px 12px;border-radius:14px;font-size:14px;line-height:1.8;white-space:pre-wrap;word-wrap:break-word}
  .msg.bot{background:#fff;border:1px solid #e5e9ee;align-self:flex-start;border-bottom-right-radius:4px}
  .msg.me{background:#0f3d3e;color:#fff;align-self:flex-end;border-bottom-left-radius:4px}
  form{display:flex;gap:8px;padding:10px;border-top:1px solid #eef1f4;background:#fff}
  input{flex:1;border:1px solid #e5e9ee;border-radius:12px;padding:12px;font:inherit;font-size:14px}
  button{border:0;border-radius:12px;background:#0f3d3e;color:#fff;padding:0 18px;font:inherit;font-weight:600;cursor:pointer}
  .foot{padding:6px 12px 10px;text-align:center;color:#9aa3ad;font-size:11px;background:#fff}
</style></head>
<body><div class="wrap">
  <div class="head"><div class="mark">${e(String(name).slice(0, 1))}</div>
    <div><b>${e(name)}</b><span>${e(biz.city || '')}</span></div></div>
  <div class="log" id="log"></div>
  <form id="f"><input id="q" placeholder="اكتب سؤالك…" autocomplete="off" maxlength="500"><button type="submit">إرسال</button></form>
  <div class="foot">المحادثة محفوظة عند ${e(name)} لأغراض الاستفسار والمتابعة.</div>
</div>
<script>
(function () {
  var log = document.getElementById('log');
  var form = document.getElementById('f');
  var input = document.getElementById('q');
  var busy = false;
  function add(text, mine) {
    var d = document.createElement('div');
    d.className = 'msg ' + (mine ? 'me' : 'bot');
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  }
  function send(text) {
    if (!text || busy) return;
    busy = true;
    add(text, true);
    input.value = '';
    fetch(${JSON.stringify(sayPath)}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text })
    }).then(function (r) { return r.json(); }).then(function (data) {
      var replies = (data && data.replies) || [];
      if (!replies.length) add('ما وصلني رد. جرّب مرة ثانية أو اتصل بالعيادة.', false);
      replies.forEach(function (line) { add(line, false); });
    }).catch(function () {
      add('تعذر الاتصال. جرّب مرة ثانية.', false);
    }).then(function () {
      busy = false;
      input.focus();
    });
  }
  form.addEventListener('submit', function (ev) { ev.preventDefault(); send(input.value.trim()); });
  add(${JSON.stringify(biz.greeting || 'وعليكم السلام، حياك الله في ' + name + '. كيف أقدر أساعدك؟')}, false);
})();
</script>
</body></html>`;
}

router.get('/:slug', (req, res) => {
  const db = getDb();
  const biz = clinic(db, req.params.slug);
  if (!biz) return res.status(404).send('ما فيه عيادة بهذا العنوان.');
  visitorSession(db, req, res, biz);
  res.type('html').send(page(db, biz));
});

router.post('/:slug/say', sayLimit, express.json({ limit: '8kb' }), async (req, res) => {
  const db = getDb();
  const biz = clinic(db, req.params.slug);
  if (!biz) return res.status(404).json({ error: 'not_found' });
  const text = String((req.body && req.body.text) || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'empty_message' });
  // The plan's channel count is the clinic's own limit: a clinic that is over it
  // does not get a new public door.
  const state = plans.state(db, biz.id);
  if (state && state.over && state.over.includes('channels')) {
    return res.status(402).json({ error: 'plan_limit', replies: ['المحادثة موقوفة مؤقتًا. كلّم العيادة على الهاتف.'] });
  }
  const sessionId = visitorSession(db, req, res, biz);
  try {
    const result = await ai.handleMessageWithAI(db, sessionId, text, { provider: null });
    res.json({ replies: result.replies || result.messages || [], engine: result.engine || 'rules' });
  } catch (err) {
    console.error('[widget] chat failed:', err && err.message);
    res.status(500).json({ error: 'chat_failed', replies: ['صار خطأ مؤقت. جرّب مرة ثانية.'] });
  }
});


// The one line a clinic pastes into its own site:
//   <script src="https://<platform>/widget.js" data-clinic="<slug>" defer></script>
// It draws a button in the corner and opens the clinic's chat page inside a
// panel. Nothing about the page changes until the patient taps the button.
function embedScript() {
  return `(function () {
  var tag = document.currentScript || (function () {
    var all = document.getElementsByTagName('script');
    return all[all.length - 1];
  })();
  var slug = tag && tag.getAttribute('data-clinic');
  if (!slug) return;
  var base = String(tag.src || '').replace(/\/widget\.js.*$/, '');
  var panel = null;
  var frame = null;

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'افتح المحادثة');
  btn.textContent = '💬';
  btn.style.cssText = 'position:fixed;inset-inline-start:18px;bottom:18px;z-index:2147483000;' +
    'width:56px;height:56px;border-radius:50%;border:0;background:#0f3d3e;color:#fff;' +
    'font-size:24px;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.22);line-height:1';

  function close() {
    if (panel) panel.style.display = 'none';
  }
  function open() {
    if (!panel) {
      panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;inset-inline-start:18px;bottom:84px;z-index:2147483000;' +
        'width:min(360px,calc(100vw - 36px));height:min(560px,calc(100vh - 120px));' +
        'background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.26)';
      frame = document.createElement('iframe');
      frame.src = base + '/w/' + encodeURIComponent(slug);
      frame.title = 'محادثة';
      frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
      panel.appendChild(frame);
      document.body.appendChild(panel);
    }
    panel.style.display = 'block';
  }
  btn.addEventListener('click', function () {
    if (panel && panel.style.display !== 'none') close(); else open();
  });
  function mount() { document.body.appendChild(btn); }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();`;
}

router.get('/widget.js', (req, res) => {
  res.type('application/javascript').set('Cache-Control', 'public, max-age=300').send(embedScript());
});

module.exports = { router, page, embedScript };
