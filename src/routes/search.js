'use strict';
// /search — one box over everything on this clinic: patients, conversations
// (including message bodies), services and knowledge entries. Read-only.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, input, flash, table } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');

const router = express.Router();
router.use(staff.requireStaff);

function like(q) {
  return '%' + q.replace(/[%_]/g, (m) => '\\' + m) + '%';
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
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
