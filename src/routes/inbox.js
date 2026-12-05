'use strict';
// /inbox — the clinic's daily conversations: what needs a human, what is done,
// and every thread in between. Staff reply here as themselves; the answer lands
// in the patient's own chat thread.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, authShell, card, badge, field, input, select, table, flash, navLink, ICON } = require('../views/layout');
const crm = require('../lib/crm');
const staff = require('../lib/staff');

const router = express.Router();

function loginPage(req) {
  return authShell({
    title: 'دخول فريق العيادة',
    subtitle: 'المحادثات والمرضى — كل عيادة تشوف بياناتها بس',
    body: `${flash(req)}
    <form class="auth-form" method="post" action="/inbox/login">
      ${field('الرقم التسلسلي للعيادة', input('serial', req.query.serial || '', { placeholder: 'BS-100001', required: true }))}
      ${field('رقم جوال العيادة أو الاستقبال', input('phone', '', { placeholder: '0112345678', required: true }))}
      <button class="btn" type="submit">دخول</button>
    </form>
    <p class="muted" style="margin-top:14px">مالك المنصة يدخل من <a href="/admin/login">لوحة المالك</a> ويشوف كل العيادات.</p>`,
  });
}

router.get('/login', (req, res) => res.send(loginPage(req)));

router.post('/login', (req, res) => {
  const db = getDb();
  const result = staff.loginStaff(db, req.body.serial, req.body.phone);
  if (!result.ok) {
    return res.redirect('/inbox/login?err=' + encodeURIComponent(result.error) + '&serial=' + encodeURIComponent(req.body.serial || ''));
  }
  req.session.staffBusinessId = result.business.id;
  req.session.staffName = result.staffName;
  res.redirect('/inbox');
});

router.post('/logout', (req, res) => {
  delete req.session.staffBusinessId;
  delete req.session.staffName;
  res.redirect('/inbox/login');
});

router.use(staff.requireStaff);

/* ---------------- the list ---------------- */

function tabLink(scope, key, label, count, active, query) {
  const params = new URLSearchParams();
  params.set('tab', key);
  if (query.q) params.set('q', query.q);
  if (query.doctorId) params.set('doctor', query.doctorId);
  if (query.serviceId) params.set('service', query.serviceId);
  if (query.clinic) params.set('clinic', query.clinic);
  return `<a class="inbox-tab${active === key ? ' is-active' : ''}" href="/inbox?${params.toString()}">
    <span>${e(label)}</span><span class="count">${count}</span></a>`;
}

function channelBadge(channel) {
  const map = { chat: ['تجربة الموقع', 'badge-muted'], whatsapp: ['واتساب', 'badge-ok'] };
  const item = map[channel] || ['محادثة', 'badge-muted'];
  return badge(item[0], item[1] === 'badge-ok' ? 'ok' : 'muted');
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const tab = ['needs', 'done', 'all'].includes(String(req.query.tab)) ? String(req.query.tab) : 'needs';
  const q = String(req.query.q || '').trim();
  const doctorId = req.query.doctor ? Number(req.query.doctor) : null;
  const serviceId = req.query.service ? Number(req.query.service) : null;
  const channel = ['whatsapp', 'chat'].includes(String(req.query.channel)) ? String(req.query.channel) : '';

  const { rows, counts } = crm.listConversations(db, {
    businessId: scope.businessId, tab, q, doctorId, serviceId, channel,
  });

  const doctors = scope.businessId
    ? db.prepare('SELECT id, name FROM doctors WHERE business_id = ? ORDER BY name').all(scope.businessId)
    : [];
  const services = scope.businessId
    ? db.prepare('SELECT id, name FROM services WHERE business_id = ? ORDER BY sort, id').all(scope.businessId)
    : [];

  const body = rows.map((row) => {
    const who = row.customer_name || row.customer_phone || 'زائر';
    const phone = row.customer_phone ? `<span class="mono">${e(row.customer_phone)}</span>` : '';
    const last = String(row.last_body || '').replace(/\s+/g, ' ').slice(0, 90);
    const speaker = row.last_role === 'user' ? 'العميل' : row.last_role === 'staff' ? 'الاستقبال' : 'البوت';
    return `<tr>
      <td>
        <a class="row-link" href="/inbox/c/${e(row.session_id)}">${e(who)}</a>
        <div class="muted">${phone}</div>
      </td>
      <td>${e(last)}<div class="muted">${e(speaker)} · ${e(staff.agoLabel(row.last_at))}</div></td>
      ${scope.isAdmin ? `<td>${e(row.clinic_name)}</td>` : ''}
      <td>${channelBadge(row.channel)}</td>
      <td>${row.needs ? badge('يحتاج تدخلك', 'danger') : badge('تم', 'ok')}${row.open_handoff_id ? ' ' + badge('تحويل', 'warn') : ''}</td>
      <td><a class="btn btn-sm" href="/inbox/c/${e(row.session_id)}">فتح</a></td>
    </tr>`;
  }).join('');

  const filters = `<form class="inbox-filters" method="get" action="/inbox">
    <input type="hidden" name="tab" value="${e(tab)}">
    ${scope.isAdmin && scope.clinics.length ? `<label class="field" style="min-width:190px"><span class="field-label">العيادة</span>
      <select class="input" name="clinic" onchange="this.form.submit()">
        <option value="">كل العيادات</option>
        ${scope.clinics.map((c) => `<option value="${c.id}"${scope.businessId === c.id ? ' selected' : ''}>${e(c.name)}</option>`).join('')}
      </select></label>` : ''}
    <label class="field" style="min-width:240px"><span class="field-label">بحث بالاسم أو الجوال</span>
      <input class="input" name="q" value="${e(q)}" placeholder="اسم المريض أو 05xxxxxxxx"></label>
    ${doctors.length ? `<label class="field"><span class="field-label">الدكتور</span>
      <select class="input" name="doctor" onchange="this.form.submit()">
        <option value="">الكل</option>
        ${doctors.map((d) => `<option value="${d.id}"${doctorId === d.id ? ' selected' : ''}>${e(d.name)}</option>`).join('')}
      </select></label>` : ''}
    ${services.length ? `<label class="field"><span class="field-label">الخدمة</span>
      <select class="input" name="service" onchange="this.form.submit()">
        <option value="">الكل</option>
        ${services.map((s2) => `<option value="${s2.id}"${serviceId === s2.id ? ' selected' : ''}>${e(s2.name)}</option>`).join('')}
      </select></label>` : ''}
    <label class="field"><span class="field-label">القناة</span>
      <select class="input" name="channel" onchange="this.form.submit()">
        <option value="">كل القنوات</option>
        <option value="whatsapp"${channel === 'whatsapp' ? ' selected' : ''}>واتساب</option>
        <option value="chat"${channel === 'chat' ? ' selected' : ''}>محادثة الموقع</option>
      </select></label>
    <button class="btn btn-sm" type="submit">تطبيق</button>
    ${q || doctorId || serviceId || channel ? '<a class="btn btn-sm btn-ghost" href="/inbox?tab=' + e(tab) + '">مسح</a>' : ''}
  </form>`;

  const tabHref = (key) => {
    const params = new URLSearchParams();
    params.set('tab', key);
    if (q) params.set('q', q);
    if (doctorId) params.set('doctor', doctorId);
    if (serviceId) params.set('service', serviceId);
    if (channel) params.set('channel', channel);
    if (scope.isAdmin && req.query.clinic) params.set('clinic', req.query.clinic);
    return '/inbox?' + params.toString();
  };
  const tabItems = [
    { key: 'needs', label: 'يحتاج تدخلك', count: counts.needs },
    { key: 'done', label: 'تم', count: counts.done },
    { key: 'all', label: 'الكل', count: counts.all },
  ].map((item) => ({ label: item.label, count: item.count, active: item.key === tab, href: tabHref(item.key) }));

  res.send(shell({
    title: 'المحادثات',
    subtitle: scope.business ? scope.business.name : (scope.isAdmin ? 'كل العيادات' : ''),
    active: 'inbox',
    nav: staff.staffNav(scope, 'inbox'),
    userName: scope.name,
    tabs: tabItems,
    body: `${flash(req)}${filters}
    ${card({
      title: 'قائمة المحادثات',
      desc: 'اضغط على الاسم تفتح المحادثة كاملة وترد على المريض بنفسك',
      body: table(['المريض', 'آخر رسالة'].concat(scope.isAdmin ? ['العيادة'] : []).concat(['القناة', 'الحالة', '']), [body], 'ما فيه محادثات في هذا التاب.'),
    })}`,
  }));
});

/* ---------------- one conversation ---------------- */

function bubbleFor(message) {
  const role = message.role === 'user' ? 'user' : message.role === 'staff' ? 'staff' : message.role === 'system' ? 'system' : 'bot';
  if (role === 'system') return `<div class="msg-system">${e(message.body)}</div>`;
  const who = role === 'user' ? 'المريض' : role === 'staff' ? 'الاستقبال' : 'البوت';
  const cls = role === 'user' ? 'msg-user' : role === 'staff' ? 'msg-staff' : 'msg-bot';
  return `<div class="msg ${cls}"><span class="msg-who">${e(who)}</span>${e(message.body)}<span class="msg-time">${e(staff.agoLabel(message.created_at))}</span></div>`;
}

router.get('/c/:id', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const data = crm.getConversation(db, req.params.id, scope.businessId);
  if (!data) {
    return res.status(404).send(shell({
      title: 'المحادثة غير موجودة',
      subtitle: 'أو إنها لعيادة ثانية',
      active: 'inbox',
      nav: staff.staffNav(scope, 'inbox'),
      userName: scope.name,
      body: `<div class="notice notice-warn"><strong>ما نقدر نفتح هذي المحادثة.</strong>
        <p>إما إنها محذوفة، أو إنها لعيادة ثانية — كل عيادة تشوف محادثاتها بس.</p></div>
        <p><a class="btn" href="/inbox">رجوع للمحادثات</a></p>`,
    }));
  }

  const openHandoff = data.handoffs.find((h) => h.status === 'open') || null;
  const handoffCard = openHandoff ? `<div class="handoff-card">
      <strong>طلب تحويل من البوت</strong>
      <p>${e(openHandoff.question || 'العميل طلب موظف')}</p>
      ${data.contacts.length ? `<p>${data.contacts.map((c) => `${e(c.name)}: <a href="https://wa.me/${crm.digits(c.phone)}" target="_blank" rel="noopener">واتساب</a> · <a href="tel:${crm.digits(c.phone)}">اتصال</a>`).join(' · ')}</p>` : ''}
      <p class="muted">${e(openHandoff.context || '')}</p>
    </div>` : '';

  const patientPhone = data.session.customer_phone || '';
  const actions = `<div class="btn-row">
    ${data.customer ? `<a class="btn btn-sm btn-ghost" href="/customers/${data.customer.id}">ملف المريض</a>` : ''}
    ${patientPhone ? `<a class="btn btn-sm btn-ghost" href="https://wa.me/${crm.digits(patientPhone)}" target="_blank" rel="noopener">واتساب المريض</a>` : ''}
    <a class="btn btn-sm btn-ghost" href="/inbox">رجوع</a>
  </div>`;

  res.send(shell({
    title: data.session.customer_name || patientPhone || 'محادثة',
    subtitle: `${data.session.clinic_name} · ${data.needs ? 'يحتاج تدخلك' : 'تم'} · ${data.messages.length} رسالة`,
    active: 'inbox',
    nav: staff.staffNav(scope, 'inbox'),
    userName: scope.name,
    actions,
    body: `${flash(req)}
    ${handoffCard}
    ${card({
      title: 'المحادثة',
      desc: '',
      body: `<div class="thread">${data.messages.map(bubbleFor).join('') || '<p class="muted">ما فيه رسائل.</p>'}</div>`,
    })}
    ${card({
      title: 'ردّك على المريض',
      desc: 'الرد ينزل في نفس محادثة المريض على الموقع، ويتقفل طلب التحويل.',
      body: `<form method="post" action="/inbox/c/${e(data.session.id)}/reply">
        <textarea class="input" name="text" rows="3" placeholder="اكتب ردك للمريض..." required></textarea>
        <div class="btn-row" style="margin-top:12px">
          <button class="btn" type="submit">أرسل الرد</button>
        </div>
      </form>
      <div class="btn-row" style="margin-top:10px">
        <form method="post" action="/inbox/c/${e(data.session.id)}/done"><button class="btn btn-sm btn-ghost" type="submit">تم (بدون رد)</button></form>
        <form method="post" action="/inbox/c/${e(data.session.id)}/bot"><button class="btn btn-sm btn-ghost" type="submit">إعادة للبوت</button></form>
      </div>`,
    })}`,
  }));
});

router.post('/c/:id/reply', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(req.params.id);
  const result = crm.addStaffReply(db, req.params.id, scope.businessId, req.body.text, scope.staffName || scope.name);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!result) return res.redirect(back + '?err=' + encodeURIComponent('ما قدرنا نرسل الرد. اكتب نص أول.'));

  // On WhatsApp the reply has to leave through the Graph API, not just the thread.
  if (session && session.channel === 'whatsapp') {
    const whatsapp = require('../lib/whatsapp');
    const channels = require('../lib/channels');
    const out = await whatsapp.sendToCustomer(db, session.business_id, session.customer_phone, req.body.text);
    if (out.ok) {
      channels.logEvent(db, session.business_id, 'whatsapp', 'رد موظف انرسل لـ' + session.customer_phone);
      return res.redirect(back + '?ok=' + encodeURIComponent('وصل ردك على واتساب.'));
    }
    channels.logEvent(db, session.business_id, 'whatsapp', 'رد موظف ما انرسل: ' + (out.error || ''));
    return res.redirect(back + '?err=' + encodeURIComponent('انحفظ الرد في المحادثة، بس ما انرسل على واتساب: ' + (out.error === 'not_connected' ? 'القناة مو مربوطة' : out.error)));
  }
  res.redirect(back + '?ok=' + encodeURIComponent('وصل ردك للمريض.'));
});

router.post('/c/:id/done', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const result = crm.markDone(db, req.params.id, scope.businessId);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!result) return res.redirect('/inbox?err=' + encodeURIComponent('ما قدرنا نحدّث المحادثة.'));
  res.redirect(back + '?ok=' + encodeURIComponent('تم تعليم المحادثة كمنتهية.'));
});

router.post('/c/:id/bot', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const result = crm.backToBot(db, req.params.id, scope.businessId);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!result) return res.redirect('/inbox?err=' + encodeURIComponent('ما قدرنا نرجّع المحادثة للبوت.'));
  res.redirect(back + '?ok=' + encodeURIComponent('رجعت المحادثة للبوت.'));
});

module.exports = router;
