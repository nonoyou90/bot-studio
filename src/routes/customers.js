'use strict';
// /customers — patient records for one clinic: created automatically from a
// booking or a handoff, with visit history and the conversation history.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, table, flash, band, cols, panel, topTable } = require('../views/layout');
const crm = require('../lib/crm');
const staff = require('../lib/staff');

const router = express.Router();

router.use(staff.requireStaff);

function visitsTable(visits, currency) {
  const rows = visits.map((v) => `<tr>
    <td class="mono">${e(v.start_at)}</td>
    <td>${e(v.service_name)}</td>
    <td>${e(v.doctor_name)}</td>
    <td>${e(v.patient_name || '')}</td>
    <td>${v.status === 'confirmed' ? badge('مؤكد', 'ok') : badge('ملغي', 'muted')}</td>
  </tr>`).join('');
  return table(['الموعد', 'الخدمة', 'الدكتور', 'الاسم في الحجز', 'الحالة'], [rows], 'ما فيه زيارات بعد.');
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const q = String(req.query.q || '').trim();
  const customers = crm.listCustomers(db, scope.businessId, { q });
  const showAll = String(req.query.all) === '1';
  const withVisits = customers.filter((c) => Number(c.visits_count) > 0).length;
  const customerHeaders = ['المريض'].concat(scope.isAdmin ? ['العيادة'] : []).concat(['الزيارات', 'آخر زيارة', 'الوسوم', '']);

  const rowList = customers.map((c) => `<tr>
    <td><a class="row-link" href="/customers/${c.id}">${e(c.name || 'بدون اسم')}</a>
      <div class="muted">${e(c.phone)}</div></td>
    ${scope.isAdmin ? `<td>${e(c.clinic_name || '')}</td>` : ''}
    <td>${c.visits_count}</td>
    <td>${c.last_visit ? `<span class="mono">${e(c.last_visit)}</span>` : '<span class="muted">ما زار بعد</span>'}</td>
    <td>${c.tags ? e(c.tags) : ''}</td>
    <td><a class="btn btn-sm" href="/customers/${c.id}">فتح</a></td>
  </tr>`);

  res.send(shell({
    title: 'المرضى',
    subtitle: scope.business ? `${scope.business.name} · ${customers.length} مريض` : `${customers.length} مريض`,
    active: 'customers',
    nav: staff.staffNav(scope, 'customers'),
    userName: scope.name,
    body: `${flash(req)}
    ${band([
      { label: 'المرضى', value: String(customers.length) },
      { label: 'عندهم زيارات', value: String(withVisits) },
      { label: 'بلا زيارة بعد', value: String(customers.length - withVisits) },
    ])}
    ${panel({
      key: 'search',
      title: 'بحث',
      summary: q ? 'بحث: ' + q : 'بالاسم أو الجوال',
      body: `<form class="inbox-filters" method="get" action="/customers">
      <label class="field" style="min-width:260px"><span class="field-label">بحث بالاسم أو الجوال</span>
        <input class="input" name="q" value="${e(q)}" placeholder="اسم المريض أو 05xxxxxxxx"></label>
      <button class="btn btn-sm" type="submit">بحث</button>
      ${q ? '<a class="btn btn-sm btn-ghost" href="/customers">مسح</a>' : ''}
    </form>`,
    })}
    ${card({
      title: 'ملفات المرضى',
      desc: showAll ? 'كل الملفات.' : 'أول ٥ ملفات — تنفتح تلقائيًا من أي حجز أو تحويل.',
      body: showAll
        ? table(customerHeaders, rowList, 'ما فيه مرضى بعد.')
        : topTable(customerHeaders, rowList, 'ما فيه مرضى بعد. أي حجز أو تحويل من البوت ينشئ ملف تلقائيًا.', { limit: 5, href: '/customers?all=1' + (q ? '&q=' + encodeURIComponent(q) : ''), label: 'عرض كل المرضى' }),
    })}`,
  }));
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const data = crm.getCustomer(db, req.params.id, scope.businessId);
  if (!data) {
    return res.status(404).send(shell({
      title: 'الملف غير موجود',
      subtitle: 'أو إنه لعيادة ثانية',
      active: 'customers',
      nav: staff.staffNav(scope, 'customers'),
      userName: scope.name,
      body: `<div class="notice notice-warn"><strong>ما نقدر نفتح هذا الملف.</strong>
        <p>كل عيادة تشوف مرضى عيادتها بس.</p></div>
        <p><a class="btn" href="/customers">رجوع</a></p>`,
    }));
  }

  const c = data.customer;
  const conversations = data.conversations.map((conv) => `<li>
    <a href="/inbox/c/${e(conv.id)}">محادثة ${e(staff.agoLabel(conv.updated_at))}</a>
    <span class="muted">· ${conv.status === 'done' ? 'تم' : 'مفتوحة'}</span></li>`).join('');

  res.send(shell({
    title: c.name || c.phone,
    subtitle: `${data.business.name} · ملف مريض`,
    active: 'customers',
    nav: staff.staffNav(scope, 'customers'),
    userName: scope.name,
    actions: `<a class="btn btn-sm btn-ghost" href="/customers">رجوع</a>`,
    body: `${flash(req)}
    ${band([
      { label: 'زيارات', value: String(data.visits.length) },
      { label: 'محادثات', value: String(data.conversations.length) },
      { label: 'آخر زيارة', value: data.visits[0] ? String(data.visits[0].start_at).slice(0, 10) : '—' },
      { label: 'الوسوم', value: c.tags || '—' },
    ])}
    ${cols(
      `${card({
        title: 'بيانات المريض',
        desc: 'تنحفظ كلها مع الملف',
        body: `<form method="post" action="/customers/${c.id}">
          <div class="grid grid-2">
            ${field('الاسم', input('name', c.name || ''))}
            ${field('الجوال', `<input class="input mono" value="${e(c.phone)}" disabled>`)}
            ${field('تاريخ الميلاد', input('birth_date', c.birth_date || '', { type: 'date' }))}
            ${field('رقم الملف', input('file_number', c.file_number || ''))}
            ${field('التأمين', input('insurance', c.insurance || ''))}
            ${field('الوسوم', input('tags', c.tags || '', { placeholder: 'مثال: تقويم، حساسية بنسلين' }))}
          </div>
          ${field('ملاحظات', textarea('notes', c.notes || '', { rows: 3 }))}
          <div class="btn-row" style="margin-top:12px"><button class="btn" type="submit">حفظ</button></div>
        </form>`,
      })}`,
      `${panel({
        key: 'visits',
        title: 'سجل الزيارات',
        summary: data.visits.length + ' موعد في هذي العيادة',
        body: visitsTable(data.visits, data.business.currency),
      })}
      ${panel({
        key: 'convs',
        title: 'المحادثات',
        summary: data.conversations.length ? data.conversations.length + ' محادثة' : 'ما فيه محادثات',
        body: conversations ? `<ul class="steps">${conversations}</ul>` : '<p class="muted">ما فيه محادثات لهذا المريض.</p>',
      })}`
    )}`,
  }));
});

router.post('/:id', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const result = crm.updateCustomer(db, req.params.id, scope.businessId, req.body);
  if (!result) return res.redirect('/customers?err=' + encodeURIComponent('ما قدرنا نحدّث الملف.'));
  res.redirect(`/customers/${result.id}?ok=` + encodeURIComponent('تم حفظ بيانات المريض.'));
});

module.exports = router;
