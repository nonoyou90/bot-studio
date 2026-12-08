'use strict';
// /demo — the public demo clinic. One tenant, clearly marked as demo, seeded
// with realistic Arabic activity. Every write here goes through the demo
// business id and nowhere else: the chat endpoints resolve the demo tenant
// themselves and refuse anything else.

const express = require('express');
const { getDb } = require('../store');
const { e } = require('../views/layout');
const demo = require('../lib/demo');
const ai = require('../lib/ai');
const bot = require('../lib/bot');
const { nowParts, addDays, formatDateAr, formatTimeAr } = require('../lib/time');
const avatar = require('../lib/avatar');

const router = express.Router();

function n(value) {
  return Number(value || 0).toLocaleString('en-US');
}

const CURRENCY_LABEL = { SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال' };

function money(value, currency) {
  const label = CURRENCY_LABEL[currency] || currency || 'ريال';
  return n(Math.round(Number(value || 0))) + ' ' + label;
}

function sessionCookie(req) {
  return req.session && req.session.demoSid ? String(req.session.demoSid) : '';
}

function demoSession(db, req) {
  const biz = demo.demoBusiness(db);
  if (!biz) return { biz: null, sessionId: '' };
  const existing = sessionCookie(req);
  if (existing) {
    const row = bot.getSession(db, existing);
    if (row && row.business_id === biz.id) return { biz, sessionId: existing };
  }
  const sessionId = bot.createSession(db, biz.id);
  // The visitor should land on a real conversation, not an empty box.
  const greeting = biz.greeting ||
    `وعليكم السلام ورحمة الله، حياك الله في ${biz.name}. أنا ${biz.bot_name}، كيف أقدر أساعدك؟`;
  bot.addMessage(db, sessionId, 'bot', greeting + '\nتقدر تسألني عن الأسعار، أوقات الدوام، أو تحجز موعد.');
  if (req.session) req.session.demoSid = sessionId;
  return { biz, sessionId };
}

function stats(db, biz, skipSessionId) {
  const today = nowParts(biz.timezone).date;
  const monthStart = today.slice(0, 8) + '01';
  const bookings = db.prepare(
    "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at >= ?"
  ).get(biz.id, monthStart).c;
  const revenue = db.prepare(
    `SELECT COALESCE(SUM(s.price), 0) total
       FROM bookings bk JOIN services s ON s.id = bk.service_id
      WHERE bk.business_id = ? AND bk.start_at >= ? AND bk.status = 'completed'`
  ).get(biz.id, monthStart).total;
  const sessions = db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?').get(biz.id).c;
  const openHandoffs = db.prepare("SELECT COUNT(*) c FROM handoffs WHERE business_id = ? AND status = 'open'").get(biz.id).c;
  const services = db.prepare('SELECT COUNT(*) c FROM services WHERE business_id = ? AND active = 1').get(biz.id).c;
  const doctors = db.prepare('SELECT COUNT(*) c FROM doctors WHERE business_id = ? AND active = 1').get(biz.id).c;
  const upcoming = db.prepare(
    `SELECT bk.start_at, bk.patient_name, s.name AS service_name, d.name AS doctor_name
       FROM bookings bk JOIN services s ON s.id = bk.service_id JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.business_id = ? AND bk.status = 'confirmed' AND bk.start_at >= ?
      ORDER BY bk.start_at LIMIT 5`
  ).all(biz.id, `${today} ${nowParts(biz.timezone).time}`);
  const conversations = db.prepare(
    `SELECT cs.id, cs.customer_name, cs.status, cs.created_at,
            (SELECT body FROM chat_messages m
              WHERE m.session_id = cs.id AND m.body NOT LIKE '%wa.me%' AND m.body NOT LIKE '%tel:%'
                AND m.body NOT LIKE '%تواصل معهم مباشرة%'
              ORDER BY m.id DESC LIMIT 1) AS last
       FROM chat_sessions cs
      WHERE cs.business_id = ? AND cs.id != ?
        AND (SELECT COUNT(*) FROM chat_messages m2 WHERE m2.session_id = cs.id) > 1
      ORDER BY cs.created_at DESC LIMIT 5`
  ).all(biz.id, String(skipSessionId || ''));
  return { bookings, revenue, sessions, openHandoffs, services, doctors, upcoming, conversations, today };
}

function statusChip(status) {
  if (status === 'needs') return '<span class="badge badge-warn">يحتاج تدخل</span>';
  if (status === 'closed') return '<span class="badge badge-muted">مقفول</span>';
  return '<span class="badge badge-ok">مفتوح</span>';
}

// One bubble, built exactly like the inbox thread's: who said it, the message,
// and when. The demo chat and the real inbox should read the same.
function bubbleHtml(message, avatarHtml) {
  if (message.role === 'system') return `<div class="msg-system">${e(message.body)}</div>`;
  const who = message.role === 'user' ? 'المريض' : message.role === 'staff' ? 'الاستقبال' : 'البوت';
  const cls = message.role === 'user' ? 'msg-user' : message.role === 'staff' ? 'msg-staff' : 'msg-bot';
  const when = formatTimeAr(String(message.created_at || '').slice(11, 16));
  return `<div class="msg ${cls}">${avatarHtml || ''}<span class="msg-who">${e(who)}</span>${e(message.body)}<span class="msg-time">${e(when)}</span></div>`;
}

function page(db, req, message) {
  const biz = demo.ensure(db);
  // Create the demo session first: the page and the chat share one, and the
  // visitor's own live thread stays out of the list below.
  const sessionId = demoSession(db, req).sessionId;
  const s = stats(db, biz, sessionId);
  const current = sessionId ? bot.getSession(db, sessionId) : null;
  const history = current ? bot.messagesOf(db, current.id) : [];

  // The same avatars the clinic sees in the inbox: the demo has to show the
  // real thread, not a look-alike of it.
  const avatars = avatar.threadAvatars(history, (message) => {
    if (message.role === 'user') {
      return { name: (current && current.customer_name) || 'المريض', phone: (current && current.customer_phone) || sessionId };
    }
    if (message.role === 'staff') return { name: message.author || '' };
    return {};
  });
  const bubbles = history.map((message, i) => bubbleHtml(message, avatars[i])).join('');
  const kpis = [
    ['حجوزات هذا الشهر', n(s.bookings)],
    ['إيراد محقق', money(s.revenue, biz.currency)],
    ['محادثات', n(s.sessions)],
    ['تحويلات مفتوحة', n(s.openHandoffs)],
    ['خدمات', n(s.services)],
    ['دكاترة', n(s.doctors)],
  ].map((row) => `<div class="kpi"><span class="kpi-label">${e(row[0])}</span><strong class="kpi-value">${e(row[1])}</strong></div>`).join('');

  const upcoming = s.upcoming.length
    ? s.upcoming.map((row) => `<tr>
        <td>${e(row.patient_name)}</td>
        <td>${e(row.service_name)}</td>
        <td>${e(row.doctor_name)}</td>
        <td class="mono">${e(formatDateAr(row.start_at.slice(0, 10)))} · ${e(formatTimeAr(row.start_at.slice(11, 16)))}</td>
      </tr>`).join('')
    : '<tr><td colspan="4" class="muted">ما فيه مواعيد قادمة.</td></tr>';

  const convos = s.conversations.length
    ? s.conversations.map((row) => `<tr>
        <td>${e(row.customer_name || 'زائر')}</td>
        <td class="muted">${e(String(row.last || '').slice(0, 60))}</td>
        <td>${statusChip(row.status)}</td>
      </tr>`).join('')
    : '<tr><td colspan="3" class="muted">ما فيه محادثات.</td></tr>';

  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>العرض التجريبي · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
<script>try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>
</head>
<body class="chat-body" style="display:block">
<div class="demo-wrap">
  ${require('../lib/demoStrip').strip('ar')}

  <header class="demo-head">
    <div>
      <span class="badge badge-warn">بيانات تجريبية</span>
      <h1>عيادة الابتسامة التخصصية</h1>
      <p class="muted">هذي عيادة تجريبية كاملة داخل المنصة: خدمات بأسعارها، دكاترة بدوامهم، حجوزات، ومحادثات.
      كل شي تشوفه هنا تجريبي، وما فيه أي بيانات مريض حقيقي. البوت اللي تكلّمه هو نفس محرك البوت اللي يشتغل على الواتساب.</p>
    </div>
    <div class="demo-head-actions">
      <a class="btn btn-sm" href="/start">أبغى بوت لعيادتي</a>
      <a class="btn btn-sm btn-ghost" href="/">الرئيسية</a>
      <form method="post" action="/demo/reset" onsubmit="return confirm('نصفّر البيانات التجريبية ونرجعها من جديد؟');">
        <button class="btn btn-sm btn-danger-ghost" type="submit">تصفير البيانات التجريبية</button>
      </form>
    </div>
  </header>
  ${message ? `<div class="notice">${e(message)}</div>` : ''}

  <div class="demo-grid">
    <section class="chat-shell" id="chat" data-session="${e(sessionId)}">
      <header class="chat-head">
        <span class="chat-avatar">${e('ع')}</span>
        <div class="chat-head-info">
          <strong>${e(biz.name)}</strong>
          <span>${e(biz.bot_name)} · جرّبها كأنك المريض</span>
          <span class="chat-badge">تجريبي</span>
        </div>
      </header>
      <div class="chat-log has-av" id="log">${bubbles}${history.length <= 1 ? '<div class="chat-hint">هذه محادثة تجريبية: اكتب سؤالك أو اختر واحداً من الأسفل، والبوت يرد بنفس منطق العيادة الحقيقي.</div>' : ''}</div>
      <div class="chips">
        <button class="chip" type="button" data-try="كم سعر التبييض؟">كم سعر التبييض؟</button>
        <button class="chip" type="button" data-try="أبغى أحجز تنظيف بكرة الصبح">أبغى أحجز</button>
        <button class="chip" type="button" data-try="مع د. سارة">مع د. سارة</button>
        <button class="chip" type="button" data-try="هل تقبلون تأمين بوبا؟">تأمين بوبا</button>
        <button class="chip" type="button" data-try="كم سعر الزراعة؟">خدمة مو موجودة</button>
        <button class="chip" type="button" data-try="أبغى أكلم موظف">أبغى موظف</button>
      </div>
      <form class="chat-input" id="form">
        <input id="text" type="text" autocomplete="off" placeholder="اكتب رسالتك هنا…">
        <button class="chat-send" type="submit" aria-label="إرسال"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M4 12l16-7-6.2 16-2.3-6.3z"/><path d="M11.5 14.7L20 5"/></svg></button>
      </form>
      <div class="chat-note">محادثة تجريبية — البوت يقرأ من بيانات العيادة التجريبية في قاعدة البيانات، وأي حجز ينسجله هنا تجريبي.</div>
    </section>

    <aside class="demo-side">
      <section class="card">
        <div class="card-head"><h2>داخل العيادة التجريبية</h2></div>
        <div class="kpi-grid">${kpis}</div>
      </section>
      <section class="card">
        <div class="card-head"><h2>أقرب المواعيد</h2></div>
        <table class="table"><thead><tr><th>المريض</th><th>الخدمة</th><th>الدكتور</th><th>الموعد</th></tr></thead>
        <tbody>${upcoming}</tbody></table>
      </section>
      <section class="card">
        <div class="card-head"><h2>آخر المحادثات</h2></div>
        <table class="table"><thead><tr><th>المريض</th><th>آخر رسالة</th><th>الحالة</th></tr></thead>
        <tbody>${convos}</tbody></table>
      </section>
    </aside>
  </div>
</div>
<script src="/assets/js/avatar.js"></script>
<script>
(function () {
  var shell = document.getElementById('chat');
  var log = document.getElementById('log');
  var form = document.getElementById('form');
  var input = document.getElementById('text');
  var busy = false;

  function nowLabel() {
    var d = new Date();
    var h = d.getHours();
    var suffix = h < 12 ? 'ص' : 'م';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ':' + String(d.getMinutes()).padStart(2, '0') + ' ' + suffix;
  }

  function bubble(text, mine) {
    var el = document.createElement('div');
    el.className = 'msg ' + (mine ? 'msg-user' : 'msg-bot');
    // Read the log before the bubble lands in it: the avatar opens a run.
    var av = window.BSAvatar
      ? BSAvatar.nextHtml(log, mine ? 'user' : 'bot', mine ? { name: 'المريض', phone: shell.getAttribute('data-session') } : {})
      : '';
    if (av) el.insertAdjacentHTML('afterbegin', av);
    var who = document.createElement('span');
    who.className = 'msg-who';
    who.textContent = mine ? 'المريض' : 'البوت';
    el.appendChild(who);
    el.appendChild(document.createTextNode(text));
    var time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = nowLabel();
    el.appendChild(time);
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  function send(text) {
    if (!text || busy) return;
    busy = true;
    bubble(text, true);
    input.value = '';
    fetch('/demo/message', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: text })
    }).then(function (r) { return r.json(); }).then(function (data) {
      if (data.error) { bubble('تعذر الرد. جرب مرة ثانية.', false); return; }
      (data.replies || []).forEach(function (reply) { bubble(reply, false); });
    }).catch(function () {
      bubble('تعذر الاتصال.', false);
    }).then(function () {
      busy = false;
      input.focus();
    });
  }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    send(input.value.trim());
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-try]'), function (btn) {
    btn.addEventListener('click', function () { send(btn.getAttribute('data-try')); });
  });
  if (log) log.scrollTop = log.scrollHeight;
})();
</script>
</body>
</html>`;
}

router.get('/', (req, res) => {
  const db = getDb();
  const ok = String(req.query.ok || '');
  res.send(page(db, req, ok ? 'تم تصفير البيانات التجريبية ورجعناها من جديد.' : ''));
});

// The demo answers from the demo tenant only. Nothing here can name another
// clinic: the business id comes from the seeded demo row, never the request.
router.post('/message', async (req, res) => {
  const db = getDb();
  const { biz, sessionId } = demoSession(db, req);
  if (!biz || !demo.isDemo(biz)) return res.status(404).json({ error: 'demo_not_found' });
  const text = String((req.body && req.body.text) || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'empty_message' });
  try {
    const result = await ai.handleMessageWithAI(db, sessionId, text, { provider: null });
    res.json({ replies: result.replies || result.messages || [], engine: result.engine || 'rules' });
  } catch (err) {
    console.error('[demo] chat failed:', err && err.message);
    res.status(500).json({ error: 'demo_chat_failed' });
  }
});

router.post('/reset', (req, res) => {
  const db = getDb();
  demo.reset(db);
  if (req.session) req.session.demoSid = null;
  res.redirect('/demo?ok=1');
});

module.exports = router;
