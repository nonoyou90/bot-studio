'use strict';
// /search — one box over everything on this clinic: patients, conversations
// (including message bodies), services and knowledge entries. Read-only.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, input, flash, table } = require('../views/layout');
const staff = require('../lib/staff');
const { formatDateAr, formatTimeAr } = require('../lib/time');
const pages = require('../lib/botpages');
const permissions = require('../lib/permissions');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

function like(q) {
  return '%' + q.replace(/[%_]/g, (m) => '\\' + m) + '%';
}

// The owner's own search: not one clinic, every clinic at once. This is the one
// place he finds a clinic, a conversation, a booking or a delivery problem
// without first choosing which clinic he is looking at.
function ownerSearch(db, req, res, scope) {
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const day = (iso) => (lang === 'en' ? i18n.dateEn(String(iso || '').slice(0, 10)) : formatDateAr(String(iso || '').slice(0, 10)));
  const clock = (iso) => (lang === 'en' ? i18n.timeEn(String(iso || '').slice(11, 16)) : formatTimeAr(String(iso || '').slice(11, 16)));
  const hits = (n) => (n ? String(n) + ' ' + T('نتيجة', n === 1 ? 'result' : 'results') : T('ما فيه نتائج', 'No results'));
  const q = String(req.query.q || '').trim();
  const term = like(q);
  let clinics = [];
  let sessions = [];
  let bookings = [];
  let issues = [];
  if (q) {
    clinics = db.prepare(
      `SELECT b.id, b.name, b.serial, b.phone, b.whatsapp, b.bot_enabled,
              (SELECT COUNT(*) FROM chat_sessions s WHERE s.business_id = b.id) AS conversations
         FROM businesses b
        WHERE b.name LIKE ? ESCAPE '\\' OR b.serial LIKE ? ESCAPE '\\'
           OR b.phone LIKE ? ESCAPE '\\' OR b.whatsapp LIKE ? ESCAPE '\\'
        ORDER BY b.id LIMIT 12`
    ).all(term, term, term, term);

    sessions = db.prepare(
      `SELECT s.id, s.business_id, b.name AS clinic, s.customer_name, s.customer_phone, s.status, s.updated_at,
              (SELECT body FROM chat_messages m WHERE m.session_id = s.id ORDER BY m.id DESC LIMIT 1) AS last_body
         FROM chat_sessions s JOIN businesses b ON b.id = s.business_id
        WHERE s.customer_name LIKE ? ESCAPE '\\' OR s.customer_phone LIKE ? ESCAPE '\\'
           OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = s.id AND m.body LIKE ? ESCAPE '\\')
        ORDER BY s.updated_at DESC LIMIT 12`
    ).all(term, term, term);

    bookings = db.prepare(
      `SELECT bk.id, bk.business_id, b.name AS clinic, bk.patient_name, bk.patient_phone, bk.start_at, bk.status
         FROM bookings bk JOIN businesses b ON b.id = bk.business_id
        WHERE bk.patient_name LIKE ? ESCAPE '\\' OR bk.patient_phone LIKE ? ESCAPE '\\'
        ORDER BY bk.start_at DESC LIMIT 12`
    ).all(term, term);

    // Delivery and connection trouble: the events table is where a failed send
    // or a refused webhook is written down.
    issues = db.prepare(
      `SELECT ce.id, ce.business_id, b.name AS clinic, ce.kind, ce.detail, ce.created_at
         FROM channel_events ce JOIN businesses b ON b.id = ce.business_id
        WHERE ce.detail LIKE ? ESCAPE '\\'
        ORDER BY ce.id DESC LIMIT 12`
    ).all(term);
  }

  const link = (path, clinicId) => path + '?clinic=' + encodeURIComponent(String(clinicId));
  const clinicCard = card({
    title: T('العيادات', 'Clinics'),
    desc: hits(clinics.length),
    body: clinics.length
      ? table([T('العيادة', 'Clinic'), T('الرقم التسلسلي', 'Serial'), T('المحادثات', 'Conversations'), ''], clinics.map((c) => `<tr>
          <td><strong>${e(c.name)}</strong><div class="muted mono">${e(c.phone || '')}</div></td>
          <td class="mono">${e(c.serial)}</td>
          <td class="mono">${e(String(c.conversations))}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(link('/dashboard', c.id))}">${T('افتح', 'Open')}</a></td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه عيادة بهذا الاسم أو الرقم.', 'No clinic with that name or number.')}</p>`,
  });

  const sessionCard = card({
    title: T('المحادثات', 'Conversations'),
    desc: hits(sessions.length),
    body: sessions.length
      ? table([T('العميل', 'Customer'), T('العيادة', 'Clinic'), T('الحالة', 'Status'), ''], sessions.map((s) => `<tr>
          <td>${e(s.customer_name || T('بدون اسم', 'No name'))}<div class="muted">${e(String(s.last_body || '').slice(0, 70))}</div></td>
          <td>${e(s.clinic)}</td>
          <td>${s.status === 'needs' ? badge(T('يحتاج تدخلك', 'Needs you'), 'warn') : s.status === 'done' ? badge(T('تم', 'Done'), 'ok') : badge(T('مفتوحة', 'Open'), 'muted')}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(link('/inbox/c/' + s.id, s.business_id))}">${T('افتح', 'Open')}</a></td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه محادثة فيها هذي الكلمة.', 'No conversation contains that word.')}</p>`,
  });

  const bookingCard = card({
    title: T('المواعيد', 'Appointments'),
    desc: hits(bookings.length),
    body: bookings.length
      ? table([T('المريض', 'Patient'), T('العيادة', 'Clinic'), T('الموعد', 'Appointment'), T('الحالة', 'Status')], bookings.map((b) => `<tr>
          <td>${e(b.patient_name)}<div class="muted mono">${e(b.patient_phone)}</div></td>
          <td>${e(b.clinic)}</td>
          <td>${e(day(b.start_at))}<div class="muted" dir="ltr">${e(clock(b.start_at))}</div></td>
          <td>${badge(b.status === 'canceled' ? T('ملغي', 'Cancelled') : b.status === 'no_show' ? T('ما حضر', 'No-show') : T('مؤكد', 'Confirmed'), b.status === 'confirmed' ? 'ok' : 'muted')}</td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه موعد بهذا الاسم أو الرقم.', 'No appointment with that name or number.')}</p>`,
  });

  const issueCard = card({
    title: T('أحداث القنوات والمشاكل', 'Channel events and problems'),
    desc: hits(issues.length),
    body: issues.length
      ? table([T('الوقت', 'Time'), T('العيادة', 'Clinic'), T('الحدث', 'Event')], issues.map((i) => `<tr>
          <td>${e(day(i.created_at))}<div class="muted" dir="ltr">${e(clock(i.created_at))}</div></td>
          <td>${e(i.clinic)}</td>
          <td>${e(String(i.detail || '').slice(0, 140))}</td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه حدث فيه هذي الكلمة.', 'No channel event contains that word.')}</p>`,
  });

  const total = clinics.length + sessions.length + bookings.length + issues.length;
  const body = `${flash(req)}
    <form class="search-bar" method="get" action="/search" role="search">
      <span class="search-ico">${require('../views/layout').ICON.search}</span>
      <input class="input" type="search" name="q" value="${e(q)}" placeholder="${T('عيادة، رقم تسلسلي، مريض، جوال، كلمة في محادثة، أو نص في سجل القنوات', 'A clinic, a serial, a patient, a mobile, a word in a conversation, or text in the channel log')}" autofocus>
      <button class="btn btn-sm" type="submit">${T('بحث', 'Search')}</button>
    </form>
    ${q
      ? (total
        ? `<div class="flash flash-info">${e(String(total))} ${T('نتيجة عن', total === 1 ? 'result for' : 'results for')} «${e(lang === 'en' ? i18n.isolateArabic(q) : q)}» ${T('في كل العيادات.', 'across every clinic.')}</div>${clinicCard}${sessionCard}${bookingCard}${issueCard}`
        : `<div class="empty"><h3>${T('ما لقينا شي عن', 'We found nothing for')} «${e(lang === 'en' ? i18n.isolateArabic(q) : q)}»</h3><p>${T('جرّب الرقم التسلسلي للعيادة، أو رقم جوال بدون مسافات.', "Try the clinic's serial, or a mobile number without spaces.")}</p></div>`)
      : `<div class="empty"><h3>${T('ابحث في كل المنصة', 'Search the whole platform')}</h3><p>${T('العيادات، المحادثات، المواعيد، وأحداث القنوات — من مربع واحد، بدون ما تختار عيادة أول.', 'Clinics, conversations, appointments and channel events, from one box, without picking a clinic first.')}</p></div>`}`;

  res.send(shell({
    lang,
    title: T('بحث شامل', 'Search everything'),
    subtitle: T('كل العيادات، كل المحادثات، كل المواعيد، وكل مشكلة قناة', 'Every clinic, every conversation, every appointment and every channel problem'),
    active: 'search',
    nav: '',
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    roleLabel: T('مالك المنصة', 'Platform owner'),
    body,
  }));
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (scope.isAdmin && !req.query.clinic) return ownerSearch(db, req, res, scope);
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const hits = (n) => (n ? String(n) + ' ' + T('نتيجة', n === 1 ? 'result' : 'results') : T('ما فيه نتائج', 'No results'));

  const q = String(req.query.q || '').trim();
  const term = like(q);

  // Search answers from the areas the person may read: a staff login finds
  // conversations, and the patient record stays closed to it.
  const may = (area) => permissions.can(scope, 'read', area);
  let customers = [];
  let sessions = [];
  let services = [];
  let knowledge = [];
  if (q) {
    if (may('patients')) customers = db.prepare(
      `SELECT id, name, phone, tags FROM customers
        WHERE business_id = ? AND (name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')
        ORDER BY updated_at DESC LIMIT 12`
    ).all(scope.businessId, term, term);

    sessions = db.prepare(
      `SELECT s.id, s.customer_name, s.customer_phone, s.status, s.updated_at,
              (SELECT body FROM chat_messages m WHERE m.session_id = s.id ORDER BY m.id DESC LIMIT 1) AS last_body
         FROM chat_sessions s
        WHERE s.business_id = ? AND (
              s.customer_name LIKE ? ESCAPE '\\' OR s.customer_phone LIKE ? ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = s.id AND m.body LIKE ? ESCAPE '\\'))
        ORDER BY s.updated_at DESC LIMIT 12`
    ).all(scope.businessId, term, term, term);

    if (may('settings')) services = db.prepare(
      `SELECT id, name, price, duration_minutes, active FROM services
        WHERE business_id = ? AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
        ORDER BY sort, id LIMIT 12`
    ).all(scope.businessId, term, term);

    if (may('bot')) knowledge = db.prepare(
      `SELECT k.id, k.kind, k.title, k.question, b.name AS base_name
         FROM knowledge_entries k JOIN knowledge_bases b ON b.id = k.knowledge_base_id
        WHERE b.business_id = ? AND (
              k.title LIKE ? ESCAPE '\\' OR k.body LIKE ? ESCAPE '\\'
              OR k.question LIKE ? ESCAPE '\\' OR k.answer LIKE ? ESCAPE '\\')
        ORDER BY k.id DESC LIMIT 12`
    ).all(scope.businessId, term, term, term, term);
  }

  const total = customers.length + sessions.length + services.length + knowledge.length;

  const customerCard = card({
    title: T('المرضى', 'Patients'),
    desc: hits(customers.length),
    body: customers.length
      ? table([T('الاسم', 'Name'), T('الجوال', 'Mobile'), ''], customers.map((c) => `<tr>
          <td><a class="row-link" href="${e(pages.link('/customers/' + c.id, scope))}">${e(c.name || T('بدون اسم', 'No name'))}</a>
            ${c.tags ? `<div class="muted">${e(c.tags)}</div>` : ''}</td>
          <td class="mono">${e(c.phone)}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/customers/' + c.id, scope))}">${T('فتح', 'Open')}</a></td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه مريض بهذا الاسم أو الرقم.', 'No patient with that name or number.')}</p>`,
  });

  const sessionCard = card({
    title: T('المحادثات', 'Conversations'),
    desc: hits(sessions.length),
    body: sessions.length
      ? table([T('العميل', 'Customer'), T('الجوال', 'Mobile'), T('الحالة', 'Status'), ''], sessions.map((s) => `<tr>
          <td>${e(s.customer_name || T('بدون اسم', 'No name'))}<div class="muted">${e(String(s.last_body || '').slice(0, 70))}</div></td>
          <td class="mono">${e(s.customer_phone || '')}</td>
          <td>${s.status === 'needs' ? badge(T('يحتاج تدخلك', 'Needs you'), 'warn') : s.status === 'done' ? badge(T('تم', 'Done'), 'ok') : badge(T('مفتوحة', 'Open'), 'muted')}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox/c/' + s.id, scope))}">${T('افتح', 'Open')}</a></td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه محادثة فيها هذي الكلمة.', 'No conversation contains that word.')}</p>`,
  });

  const serviceCard = card({
    title: T('الخدمات', 'Services'),
    desc: hits(services.length),
    body: services.length
      ? table([T('الخدمة', 'Service'), T('السعر', 'Price'), T('المدة', 'Duration'), ''], services.map((s) => `<tr>
          <td>${e(s.name)}</td>
          <td class="mono">${e(String(s.price))}</td>
          <td class="mono">${e(String(s.duration_minutes))} ${T('د', 'min')}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/portal', scope))}">${T('تعديل', 'Edit')}</a></td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه خدمة بهذا الاسم.', 'No service with that name.')}</p>`,
  });

  const knowledgeCard = card({
    title: T('قاعدة المعرفة', 'Knowledge base'),
    desc: hits(knowledge.length),
    body: knowledge.length
      ? table([T('المدخل', 'Entry'), T('القاعدة', 'Base'), ''], knowledge.map((k) => `<tr>
          <td>${e(k.title || k.question || T('بدون عنوان', 'No title'))}<div class="muted">${e(k.kind === 'faq' ? T('سؤال وجواب', 'Question and answer') : T('ملاحظة', 'Note'))}</div></td>
          <td>${e(k.base_name)}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">${T('افتح', 'Open')}</a></td>
        </tr>`).join(''))
      : `<p class="muted">${T('ما فيه مدخل فيه هذي الكلمة.', 'No knowledge entry contains that word.')}</p>`,
  });

  const body = `${flash(req)}
    ${pages.switcher(scope, '/search')}
    <form class="search-bar" method="get" action="/search" role="search">
      ${scope.isAdmin ? `<input type="hidden" name="clinic" value="${e(String(scope.businessId))}">` : ''}
      <span class="search-ico">${require('../views/layout').ICON.search}</span>
      <input class="input" type="search" name="q" value="${e(q)}" placeholder="${T('ابحث باسم المريض، رقم الجوال، كلمة في محادثة، خدمة، أو مدخل معرفة', 'Search a patient name, a mobile number, a word in a conversation, a service, or a knowledge entry')}" autofocus>
      <button class="btn btn-sm" type="submit">${T('بحث', 'Search')}</button>
    </form>
    ${q
      ? (total
        ? `<div class="flash flash-info">${e(String(total))} ${T('نتيجة عن', total === 1 ? 'result for' : 'results for')} «${e(lang === 'en' ? i18n.isolateArabic(q) : q)}».</div>${customers.length ? customerCard : ''}${sessionCard}${services.length ? serviceCard : ''}${knowledge.length ? knowledgeCard : ''}`
        : `<div class="empty"><h3>${T('ما لقينا شي عن', 'We found nothing for')} «${e(lang === 'en' ? i18n.isolateArabic(q) : q)}»</h3><p>${T('جرّب رقم جوال بدون مسافات، أو كلمة أقصر.', 'Try a mobile number without spaces, or a shorter word.')}</p></div>`)
      : `<div class="empty"><h3>${T('ابحث في كل شي', 'Search everything')}</h3><p>${T('المرضى، المحادثات، الخدمات، وقاعدة المعرفة — كله من مكان واحد.', 'Patients, conversations, services and the knowledge base, all from one place.')}</p></div>`}`;

  res.send(shell({
    lang,
    title: T('بحث', 'Search'),
    subtitle: T('كل شي على هذي العيادة من مربع واحد', 'Everything on this clinic from one box'),
    active: 'search',
    nav: pages.nav(scope, 'search'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body,
  }));
});

module.exports = router;
