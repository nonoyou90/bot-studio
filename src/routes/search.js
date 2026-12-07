'use strict';
// /search — one box over everything on this clinic: patients, conversations
// (including message bodies), services and knowledge entries. Read-only.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, input, flash, table } = require('../views/layout');
const staff = require('../lib/staff');
const { formatDateAr, formatTimeAr } = require('../lib/time');
const pages = require('../lib/botpages');

const router = express.Router();
router.use(staff.requireStaff);

function like(q) {
  return '%' + q.replace(/[%_]/g, (m) => '\\' + m) + '%';
}

// The owner's own search: not one clinic, every clinic at once. This is the one
// place he finds a clinic, a conversation, a booking or a delivery problem
// without first choosing which clinic he is looking at.
function ownerSearch(db, req, res, scope) {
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
    title: 'العيادات',
    desc: clinics.length ? clinics.length + ' نتيجة' : 'ما فيه نتائج',
    body: clinics.length
      ? table(['العيادة', 'الرقم التسلسلي', 'المحادثات', ''], clinics.map((c) => `<tr>
          <td><strong>${e(c.name)}</strong><div class="muted mono">${e(c.phone || '')}</div></td>
          <td class="mono">${e(c.serial)}</td>
          <td class="mono">${e(String(c.conversations))}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(link('/dashboard', c.id))}">افتح</a></td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه عيادة بهذا الاسم أو الرقم.</p>',
  });

  const sessionCard = card({
    title: 'المحادثات',
    desc: sessions.length ? sessions.length + ' نتيجة' : 'ما فيه نتائج',
    body: sessions.length
      ? table(['العميل', 'العيادة', 'الحالة', ''], sessions.map((s) => `<tr>
          <td>${e(s.customer_name || 'بدون اسم')}<div class="muted">${e(String(s.last_body || '').slice(0, 70))}</div></td>
          <td>${e(s.clinic)}</td>
          <td>${s.status === 'needs' ? badge('يحتاج تدخلك', 'warn') : s.status === 'done' ? badge('تم', 'ok') : badge('مفتوحة', 'muted')}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(link('/inbox/c/' + s.id, s.business_id))}">افتح</a></td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه محادثة فيها هذي الكلمة.</p>',
  });

  const bookingCard = card({
    title: 'المواعيد',
    desc: bookings.length ? bookings.length + ' نتيجة' : 'ما فيه نتائج',
    body: bookings.length
      ? table(['المريض', 'العيادة', 'الموعد', 'الحالة'], bookings.map((b) => `<tr>
          <td>${e(b.patient_name)}<div class="muted mono">${e(b.patient_phone)}</div></td>
          <td>${e(b.clinic)}</td>
          <td>${e(formatDateAr(String(b.start_at || '').slice(0, 10)))}<div class="muted">${e(formatTimeAr(String(b.start_at || '').slice(11, 16)))}</div></td>
          <td>${badge(b.status === 'canceled' ? 'ملغي' : b.status === 'no_show' ? 'ما حضر' : 'مؤكد', b.status === 'confirmed' ? 'ok' : 'muted')}</td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه موعد بهذا الاسم أو الرقم.</p>',
  });

  const issueCard = card({
    title: 'أحداث القنوات والمشاكل',
    desc: issues.length ? issues.length + ' نتيجة' : 'ما فيه نتائج',
    body: issues.length
      ? table(['الوقت', 'العيادة', 'الحدث'], issues.map((i) => `<tr>
          <td>${e(formatDateAr(String(i.created_at || '').slice(0, 10)))}<div class="muted">${e(formatTimeAr(String(i.created_at || '').slice(11, 16)))}</div></td>
          <td>${e(i.clinic)}</td>
          <td>${e(String(i.detail || '').slice(0, 140))}</td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه حدث فيه هذي الكلمة.</p>',
  });

  const total = clinics.length + sessions.length + bookings.length + issues.length;
  const body = `${flash(req)}
    <form class="search-bar" method="get" action="/search" role="search">
      <span class="search-ico">${require('../views/layout').ICON.search}</span>
      <input class="input" type="search" name="q" value="${e(q)}" placeholder="عيادة، رقم تسلسلي، مريض، جوال، كلمة في محادثة، أو نص في سجل القنوات" autofocus>
      <button class="btn btn-sm" type="submit">بحث</button>
    </form>
    ${q
      ? (total
        ? `<div class="flash flash-info">${e(String(total))} نتيجة عن «${e(q)}» في كل العيادات.</div>${clinicCard}${sessionCard}${bookingCard}${issueCard}`
        : `<div class="empty"><h3>ما لقينا شي عن «${e(q)}»</h3><p>جرّب الرقم التسلسلي للعيادة، أو رقم جوال بدون مسافات.</p></div>`)
      : `<div class="empty"><h3>ابحث في كل المنصة</h3><p>العيادات، المحادثات، المواعيد، وأحداث القنوات — من مربع واحد، بدون ما تختار عيادة أول.</p></div>`}`;

  res.send(shell({
    title: 'بحث شامل',
    subtitle: 'كل العيادات، كل المحادثات، كل المواعيد، وكل مشكلة قناة',
    active: 'search',
    nav: '',
    userName: scope.name,
    roleLabel: 'مالك المنصة',
    body,
  }));
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (scope.isAdmin && !req.query.clinic) return ownerSearch(db, req, res, scope);
  if (!scope.businessId) return res.redirect('/admin');

  const q = String(req.query.q || '').trim();
  const term = like(q);

  let customers = [];
  let sessions = [];
  let services = [];
  let knowledge = [];
  if (q) {
    customers = db.prepare(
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

    services = db.prepare(
      `SELECT id, name, price, duration_minutes, active FROM services
        WHERE business_id = ? AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
        ORDER BY sort, id LIMIT 12`
    ).all(scope.businessId, term, term);

    knowledge = db.prepare(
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
    title: 'المرضى',
    desc: customers.length ? String(customers.length) + ' نتيجة' : 'ما فيه نتائج',
    body: customers.length
      ? table(['الاسم', 'الجوال', ''], customers.map((c) => `<tr>
          <td><a class="row-link" href="${e(pages.link('/customers/' + c.id, scope))}">${e(c.name || 'بدون اسم')}</a>
            ${c.tags ? `<div class="muted">${e(c.tags)}</div>` : ''}</td>
          <td class="mono">${e(c.phone)}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/customers/' + c.id, scope))}">فتح</a></td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه مريض بهذا الاسم أو الرقم.</p>',
  });

  const sessionCard = card({
    title: 'المحادثات',
    desc: sessions.length ? String(sessions.length) + ' نتيجة' : 'ما فيه نتائج',
    body: sessions.length
      ? table(['العميل', 'الجوال', 'الحالة', ''], sessions.map((s) => `<tr>
          <td>${e(s.customer_name || 'بدون اسم')}<div class="muted">${e(String(s.last_body || '').slice(0, 70))}</div></td>
          <td class="mono">${e(s.customer_phone || '')}</td>
          <td>${s.status === 'needs' ? badge('يحتاج تدخلك', 'warn') : s.status === 'done' ? badge('تم', 'ok') : badge('مفتوحة', 'muted')}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox/c/' + s.id, scope))}">افتح</a></td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه محادثة فيها هذي الكلمة.</p>',
  });

  const serviceCard = card({
    title: 'الخدمات',
    desc: services.length ? String(services.length) + ' نتيجة' : 'ما فيه نتائج',
    body: services.length
      ? table(['الخدمة', 'السعر', 'المدة', ''], services.map((s) => `<tr>
          <td>${e(s.name)}</td>
          <td class="mono">${e(String(s.price))}</td>
          <td class="mono">${e(String(s.duration_minutes))} د</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/portal', scope))}">تعديل</a></td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه خدمة بهذا الاسم.</p>',
  });

  const knowledgeCard = card({
    title: 'قاعدة المعرفة',
    desc: knowledge.length ? String(knowledge.length) + ' نتيجة' : 'ما فيه نتائج',
    body: knowledge.length
      ? table(['المدخل', 'القاعدة', ''], knowledge.map((k) => `<tr>
          <td>${e(k.title || k.question || 'بدون عنوان')}<div class="muted">${e(k.kind === 'faq' ? 'سؤال وجواب' : 'ملاحظة')}</div></td>
          <td>${e(k.base_name)}</td>
          <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">افتح</a></td>
        </tr>`).join(''))
      : '<p class="muted">ما فيه مدخل فيه هذي الكلمة.</p>',
  });

  const body = `${flash(req)}
    ${pages.switcher(scope, '/search')}
    <form class="search-bar" method="get" action="/search" role="search">
      ${scope.isAdmin ? `<input type="hidden" name="clinic" value="${e(String(scope.businessId))}">` : ''}
      <span class="search-ico">${require('../views/layout').ICON.search}</span>
      <input class="input" type="search" name="q" value="${e(q)}" placeholder="ابحث باسم المريض، رقم الجوال، كلمة في محادثة، خدمة، أو مدخل معرفة" autofocus>
      <button class="btn btn-sm" type="submit">بحث</button>
    </form>
    ${q
      ? (total
        ? `<div class="flash flash-info">${e(String(total))} نتيجة عن «${e(q)}».</div>${customerCard}${sessionCard}${serviceCard}${knowledgeCard}`
        : `<div class="empty"><h3>ما لقينا شي عن «${e(q)}»</h3><p>جرّب رقم جوال بدون مسافات، أو كلمة أقصر.</p></div>`)
      : `<div class="empty"><h3>ابحث في كل شي</h3><p>المرضى، المحادثات، الخدمات، وقاعدة المعرفة — كله من مكان واحد.</p></div>`}`;

  res.send(shell({
    title: 'بحث',
    subtitle: 'كل شي على هذي العيادة من مربع واحد',
    active: 'search',
    nav: pages.nav(scope, 'search'),
    userName: scope.name,
    body,
  }));
});

module.exports = router;
