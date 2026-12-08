'use strict';
// /tickets — the support inbox: one list of what clinics wrote, one thread to
// answer in, and the clinic's facts beside it so the answer does not need a
// second screen.
//
// A reply is stored and shown as sent by the platform. Nothing here claims a
// message reached anyone outside the app: the thread is the platform's own
// record, and the sidebar says how the clinic can actually be reached.

const express = require('express');
const i18n = require('../lib/i18n');
const { getDb } = require('../store');
const { e, shell, flash } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const { formatDateAr } = require('../lib/time');

const router = express.Router();
router.use(staff.requireStaff);

const STATUS = {
  open: { label: 'مفتوحة', chip: 'warn' },
  review: { label: 'قيد المراجعة', chip: 'acc' },
  closed: { label: 'مغلقة', chip: 'ok' },
};

function requireOwner(req, res, next) {
  const scope = staff.effectiveScope(getDb(), req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.isAdmin) return res.redirect('/dashboard');
  next();
}
router.use(requireOwner);

function listTickets(db, { status, q }) {
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('t.status = ?'); params.push(status); }
  if (q) { where.push('(t.subject LIKE ? OR t.code LIKE ? OR b.name LIKE ?)'); params.push('%' + q + '%', '%' + q + '%', '%' + q + '%'); }
  return db.prepare(
    `SELECT t.*, b.name AS business_name, b.serial AS business_serial,
            (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages,
            (SELECT body FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY id DESC LIMIT 1) AS last_body
       FROM tickets t JOIN businesses b ON b.id = t.business_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'review' THEN 1 ELSE 2 END, t.id DESC`
  ).all(...params);
}

router.get('/', (req, res) => {
  const db = getDb();
  const status = String(req.query.status || 'all');
  const q = String(req.query.q || '').trim();
  const rows = listTickets(db, { status, q });
  const openId = req.query.open ? Number(req.query.open) : (rows[0] && rows[0].id);
  const current = rows.find((row) => row.id === openId) || rows[0] || null;

  const counts = db.prepare('SELECT status, COUNT(*) c FROM tickets GROUP BY status').all()
    .reduce((acc, row) => Object.assign(acc, { [row.status]: row.c }), {});
  const total = db.prepare('SELECT COUNT(*) c FROM tickets').get().c;

  const list = rows.map((row) => `<a class="tkt${current && current.id === row.id ? ' on' : ''}" href="/tickets?status=${e(status)}&open=${row.id}">
    <div class="prio" style="background:${row.priority === 'high' ? 'var(--danger)' : row.status === 'closed' ? 'var(--ok)' : 'var(--muted-2)'}"></div>
    <div style="min-width:0;flex:1">
      <b>${e(row.subject)}</b>
      <span>${e(row.business_name)} · ${e(row.opened_by || '')}</span>
      <span style="margin-top:2px">${e(staff.agoLabel(row.updated_at))} · ${e(String(row.messages))} ${e(i18n.arNoun(row.messages, 'message'))}</span>
    </div>
    <span class="chip ${STATUS[row.status] ? STATUS[row.status].chip : 'neu'}">${e(STATUS[row.status] ? STATUS[row.status].label : row.status)}</span>
  </a>`).join('');

  let detail = '<div class="empty fill"><b>لا تذاكر في هذا التبويب</b><p>كل رسالة من منشأة تفتح تذكرة هنا، مع ملف المنشأة بجانبها.</p></div>';

  if (current) {
    const messages = db.prepare('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id').all(current.id);
    const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(current.business_id);
    const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(current.business_id);
    const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(current.business_id);

    const thread = messages.map((m) => `<div class="msg ${m.role === 'out' ? 'out' : 'in'}">
      <span class="who">${e(m.role === 'out' ? 'أنت (الدعم)' : (m.author || 'المنشأة'))}</span>
      <span>${e(m.body)}</span>
      <span class="msg-time">${e(staff.agoLabel(m.created_at))}</span>
    </div>`).join('');

    detail = `<section class="card fill">
      <div class="card-h">
        <h3>${e(current.subject)}</h3>
        <span class="chip ${STATUS[current.status].chip}">${e(STATUS[current.status].label)}</span>
        <span class="code">${e(current.code)}</span>
        <div class="r">
          ${current.status === 'closed' ? '' : `<form method="post" action="/tickets/${current.id}/close"><button class="btn btn-sm btn-ghost" type="submit">إغلاق التذكرة</button></form>`}
          <a class="btn btn-sm btn-ghost" href="/businesses/${current.business_id}">فتح المنشأة</a>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) 250px;flex:1;min-height:0">
        <div style="display:flex;flex-direction:column;min-height:0">
          <div class="thread-box">${thread || '<div class="empty"><b>لا رسائل بعد</b><p>اكتب أول رد ليبدأ السجل.</p></div>'}</div>
          ${current.status === 'closed' ? '<div class="composer"><span class="muted">التذكرة مغلقة. أعد فتحها للرد.</span></div>' : `
          <form class="composer" method="post" action="/tickets/${current.id}/reply">
            <div class="in"><input name="body" placeholder="اكتب رداً…" autocomplete="off" required></div>
            <button class="btn btn-primary" type="submit">إرسال</button>
          </form>`}
        </div>
        <div style="border-inline-start:var(--hair) solid var(--line);padding:12px 14px;display:flex;flex-direction:column;gap:8px;overflow:auto">
          <div class="sec-k">المنشأة</div>
          <div class="kvl"><span>الاسم</span><b>${e(biz.name)}</b></div>
          <div class="kvl"><span>المدينة</span><b>${e(biz.city || '—')}</b></div>
          <div class="kvl"><span>السيريال</span><b class="code">${e(biz.serial)}</b></div>
          <div class="kvl"><span>الخطة</span><b>${e(sub ? sub.plan_key : 'بلا خطة')}</b></div>
          <div class="sec-k" style="margin-top:6px">الواتساب</div>
          <div class="kvl"><span>الرقم</span><b class="num" dir="ltr">${e(biz.whatsapp || '—')}</b></div>
          <div class="kvl"><span>الحالة</span><b style="color:${channel && channel.status === 'connected' ? 'var(--ok)' : 'var(--danger)'}">${channel && channel.status === 'connected' ? 'متصلة' : 'غير متصلة'}</b></div>
          <div class="kvl"><span>فتحت</span><b>${e(staff.agoLabel(current.created_at))}</b></div>
          <div class="kvl"><span>آخر تحديث</span><b>${e(staff.agoLabel(current.updated_at))}</b></div>
        </div>
      </div>
      <script>var tb=document.querySelector('.thread-box');if(tb)tb.scrollTop=tb.scrollHeight;</script>
    </section>`;
  }

  const tabs = `<div class="tabs inset">
    <a class="tab${status === 'all' ? ' is-active' : ''}" href="/tickets?status=all">الكل<span class="tab-count">${e(String(total))}</span></a>
    <a class="tab${status === 'open' ? ' is-active' : ''}" href="/tickets?status=open">مفتوحة<span class="tab-count">${e(String(counts.open || 0))}</span></a>
    <a class="tab${status === 'review' ? ' is-active' : ''}" href="/tickets?status=review">قيد المراجعة<span class="tab-count">${e(String(counts.review || 0))}</span></a>
    <a class="tab${status === 'closed' ? ' is-active' : ''}" href="/tickets?status=closed">مغلقة<span class="tab-count">${e(String(counts.closed || 0))}</span></a>
  </div>`;

  const body = `<div class="row2 side-360" style="flex:1;min-height:0">
    <section class="card fill">
      ${tabs}
      <form class="toolbar" method="get" action="/tickets">
        <input type="hidden" name="status" value="${e(status)}">
        <div class="tsearch"><span class="muted">⌕</span><input name="q" value="${e(q)}" placeholder="ابحث في التذاكر…"></div>
        <button class="btn btn-sm" type="submit">بحث</button>
      </form>
      <div class="fill-body">${list || '<div class="empty fill"><b>لا تذاكر</b><p>لا شيء يطابق هذا البحث.</p></div>'}</div>
    </section>
    ${detail}
  </div>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'تذاكر الدعم',
    subtitle: `${total} تذكرة · ${counts.open || 0} مفتوحة · ${counts.review || 0} قيد المراجعة`,
    active: 'tickets',
    nav: ownerNav('tickets'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body: flash(req) + body,
  }));
});

router.post('/:id/reply', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const body = String(req.body.body || '').trim();
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
  if (!ticket) return res.redirect('/tickets?err=' + encodeURIComponent('ما فيه تذكرة بهذا الرقم.'));
  if (ticket.status === 'closed') return res.redirect('/tickets?open=' + id + '&err=' + encodeURIComponent('التذكرة مغلقة.'));
  if (!body) return res.redirect('/tickets?open=' + id + '&err=' + encodeURIComponent('الرد فارغ.'));
  db.prepare("INSERT INTO ticket_messages (ticket_id, role, author, body) VALUES (?, 'out', 'أنت (الدعم)', ?)").run(id, body);
  db.prepare("UPDATE tickets SET updated_at = datetime('now'), status = CASE WHEN status = 'open' THEN 'review' ELSE status END WHERE id = ?").run(id);
  res.redirect('/tickets?open=' + id + '&ok=' + encodeURIComponent('تم تسجيل الرد.'));
});

router.post('/:id/close', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  db.prepare("UPDATE tickets SET status = 'closed', closed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(id);
  res.redirect('/tickets?open=' + id + '&ok=' + encodeURIComponent('تم إغلاق التذكرة.'));
});

module.exports = router;
