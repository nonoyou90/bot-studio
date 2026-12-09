'use strict';
// /customers — patient records for one clinic: created automatically from a
// booking or a handoff, with visit history and the conversation history.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, table, flash, band, cols, panel, topTable, dateAr } = require('../views/layout');
const crm = require('../lib/crm');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');
const consent = require('../lib/consent');
const time = require('../lib/time');

const router = express.Router();

router.use(staff.requireStaff);

function visitsTable(visits, currency, T, lang) {
  const rows = visits.map((v) => `<tr>
    <td class="mono">${e(lang === 'en' ? i18n.dateEn(String(v.start_at).slice(0, 10)) + ' ' + i18n.timeEn(String(v.start_at).slice(11, 16)) : v.start_at)}</td>
    <td>${e(v.service_name)}</td>
    <td>${e(v.doctor_name)}</td>
    <td>${e(v.patient_name || '')}</td>
    <td>${v.status === 'confirmed' ? badge(T('مؤكد', 'Confirmed'), 'ok') : badge(T('ملغي', 'Cancelled'), 'muted')}</td>
  </tr>`).join('');
  return table([T('الموعد', 'Appointment'), T('الخدمة', 'Service'), T('الدكتور', 'Doctor'), T('الاسم في الحجز', 'Name on the booking'), T('الحالة', 'Status')], [rows], T('ما فيه زيارات بعد.', 'No visits yet.'));
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const q = String(req.query.q || '').trim();
  const customers = crm.listCustomers(db, scope.businessId, { q });
  const showAll = String(req.query.all) === '1';
  const withVisits = customers.filter((c) => Number(c.visits_count) > 0).length;
  const customerHeaders = [T('المريض', 'Patient')].concat(scope.isAdmin ? [T('العيادة', 'Clinic')] : []).concat([T('الزيارات', 'Visits'), T('الموافقة', 'Consent'), T('آخر زيارة', 'Last visit'), T('الوسوم', 'Tags'), '']);
  // One read per clinic for the whole page, so the list can say which numbers have
  // a consent on record and which have none, without a query per row.
  const consentOf = new Map();
  const phonesByBusiness = new Map();
  for (const row of customers) {
    const bid = Number(row.business_id || scope.businessId);
    if (!phonesByBusiness.has(bid)) phonesByBusiness.set(bid, []);
    phonesByBusiness.get(bid).push(row.phone);
  }
  for (const [bid, phones] of phonesByBusiness) {
    for (const [k, v] of consent.statesFor(db, bid, phones)) consentOf.set(bid + ':' + k, v);
  }
  const consentCell = (row) => {
    const st = consentOf.get(Number(row.business_id || scope.businessId) + ':' + consent.key(row.phone)) || consent.MISSING;
    if (st === consent.GRANTED) return T('مسجّلة', 'On record');
    if (st === consent.WITHDRAWN) return T('مسحوبة', 'Withdrawn');
    return `<span class="muted">${T('ما فيه', 'None on record')}</span>`;
  };

  const rowList = customers.map((c) => `<tr>
    <td><a class="row-link" href="/customers/${c.id}">${e(c.name || T('بدون اسم', 'No name'))}</a>
      <div class="muted">${e(c.phone)}</div></td>
    ${scope.isAdmin ? `<td>${e(c.clinic_name || '')}</td>` : ''}
    <td>${c.visits_count}</td>
    <td>${consentCell(c)}</td>
    <td>${c.last_visit ? `<span class="mono" dir="ltr">${e(lang === 'en' ? i18n.dateEn(String(c.last_visit).slice(0, 10)) : c.last_visit)}</span>` : `<span class="muted">${T('ما زار بعد', 'No visits yet')}</span>`}</td>
    <td>${c.tags ? e(c.tags) : ''}</td>
    <td><a class="btn btn-sm" href="/customers/${c.id}">${T('فتح', 'Open')}</a></td>
  </tr>`);

  res.send(shell({
    lang,
    title: T('المرضى', 'Patients'),
    subtitle: scope.business
      ? `${scope.business.name} · ${i18n.counted(lang, customers.length, 'patient', ['patient', 'patients'])}`
      : `${i18n.counted(lang, customers.length, 'patient', ['patient', 'patients'])}`,
    active: 'customers',
    nav: staff.staffNav(scope, 'customers'),
    userName: scope.name,
    railClinic: scope.business && scope.business.name ? { name: scope.business.name } : null,
    roleLabel: pages.railRole(scope),
    body: `${flash(req)}
    ${band([
      { label: T('المرضى', 'Patients'), value: String(customers.length) },
      { label: T('عندهم زيارات', 'With visits'), value: String(withVisits) },
      { label: T('بلا زيارة بعد', 'No visit yet'), value: String(customers.length - withVisits) },
    ])}
    ${panel({
      key: 'search',
      title: T('بحث', 'Search'),
      summary: q ? T('بحث: ', 'Search: ') + q : T('بالاسم أو الجوال', 'By name or mobile'),
      body: `<form class="inbox-filters" method="get" action="/customers">
      <label class="field" style="min-width:260px"><span class="field-label">${T('بحث بالاسم أو الجوال', 'Search by name or mobile')}</span>
        <input class="input" name="q" value="${e(q)}" placeholder="${T('اسم المريض أو 05xxxxxxxx', 'Patient name or 05xxxxxxxx')}"></label>
      <button class="btn btn-sm" type="submit">${T('بحث', 'Search')}</button>
      ${q ? `<a class="btn btn-sm btn-ghost" href="/customers">${T('مسح', 'Clear')}</a>` : ''}
    </form>`,
    })}
    ${card({
      title: T('ملفات المرضى', 'Patient records'),
      desc: showAll ? T('كل الملفات.', 'All records.') : T('أول ٥ ملفات — تنفتح تلقائيًا من أي حجز أو تحويل.', 'The first 5 records. Every booking or handoff opens one automatically.'),
      body: showAll
        ? table(customerHeaders, rowList, T('ما فيه مرضى بعد.', 'No patients yet.'))
        : topTable(customerHeaders, rowList, T('ما فيه مرضى بعد. أي حجز أو تحويل من البوت ينشئ ملف تلقائيًا.', 'No patients yet. Any booking or handoff from the bot creates a record automatically.'), { limit: 5, href: '/customers?all=1' + (q ? '&q=' + encodeURIComponent(q) : ''), label: T('عرض كل المرضى', 'Show all patients') }),
    })}`,
  }));
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const data = crm.getCustomer(db, req.params.id, scope.businessId);
  if (!data) {
    return res.status(404).send(shell({
      lang,
      title: T('الملف غير موجود', 'Record not found'),
      subtitle: T('أو إنه لعيادة ثانية', 'Or it belongs to another clinic'),
      active: 'customers',
      nav: staff.staffNav(scope, 'customers'),
      userName: scope.name,
    railClinic: scope.business && scope.business.name ? { name: scope.business.name } : null,
      roleLabel: pages.railRole(scope),
      body: `<div class="notice notice-warn"><strong>${T('ما نقدر نفتح هذا الملف.', 'We cannot open this record.')}</strong>
        <p>${T('كل عيادة تشوف مرضى عيادتها بس.', 'Each clinic only sees its own patients.')}</p></div>
        <p><a class="btn" href="/customers">${T('رجوع', 'Back')}</a></p>`,
    }));
  }

  const c = data.customer;
  const conversations = data.conversations.map((conv) => `<li>
    <a href="/inbox/c/${e(conv.id)}">${T('محادثة', 'Conversation')} ${e(staff.agoLabel(conv.updated_at))}</a>
    <span class="muted">· ${conv.status === 'done' ? T('تم', 'Done') : T('مفتوحة', 'Open')}</span></li>`).join('');

  // One numeral system on one line: Arabic-Indic for both the date and the time.
  const arDigits = (text) => String(text).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  const consentBizId = Number(c.business_id || data.business.id);
  const consentState = consent.state(db, consentBizId, c.phone);
  const consentRows = consent.history(db, consentBizId, c.phone).slice().reverse();
  const SOURCE_LABEL = {
    inbound: T('رسالة واردة على واتساب', 'A message from the patient on WhatsApp'),
    booking: T('حجز موعد', 'A booking'),
    stop: T('طلب إيقاف الرسائل', 'The patient asked us to stop'),
    staff: T('سجّله الاستقبال', 'Recorded by the front desk'),
    import: T('استيراد ملفات', 'Imported from a file'),
    appointment_link: T('سجّلها المريض من صفحة موعده', 'The patient recorded it on their appointment page'),
  };
  const SCOPE_LABEL = {
    service: T('رسائل الخدمة', 'Service messages'),
    marketing: T('الرسائل التسويقية', 'Marketing messages'),
    both: T('الاثنين', 'Both'),
  };
  const consentTable = consentRows.length
    ? table(
      [T('الحالة', 'State'), T('يغطي', 'Covers'), T('من وين', 'Where from'), T('التاريخ', 'When'), T('الأثر', 'Evidence')],
      [consentRows.map((row) => `<tr>
        <td>${row.state === consent.WITHDRAWN ? T('سحب', 'Withdrawn') : T('موافقة', 'Granted')}</td>
        <td>${e(SCOPE_LABEL[row.scope] || row.scope)}</td>
        <td>${e(SOURCE_LABEL[row.source] || row.source)}</td>
        <td>${lang === 'en'
          ? `<span class="mono" dir="ltr">${e(i18n.dateEn(String(row.at).slice(0, 10)) + ' · ' + String(row.at).slice(11, 16))}</span>`
          : `<span>${e(arDigits(time.formatDateAr(String(row.at).slice(0, 10))) + ' · ' + arDigits(time.formatTimeAr(String(row.at).slice(11, 16))))}</span>`}</td>
        <td>${row.conversation_id ? `<a class="row-link" href="/inbox/c/${e(row.conversation_id)}">${T('المحادثة', 'The conversation')}</a>` : ''}${row.note ? `<div class="muted">${e(row.note)}</div>` : ''}${row.message_id ? `<details class="ref"><summary>${T('عرض المرجع', 'Show the reference')}</summary><span class="mono" dir="ltr">${e(row.message_id)}</span></details>` : ''}</td>
      </tr>`)],
      T('ما فيه موافقة مسجّلة لهذا الرقم.', 'No consent is on record for this number.')
    )
    : `<p class="muted">${T('ما فيه موافقة مسجّلة لهذا الرقم. يعني ما نقدر نبيّن إنه وافق على شيء، وما نفترض إنه وافق.', 'No consent is on record for this number. That means we cannot show that he agreed to anything, and we do not assume he did.')}</p>`;

  res.send(shell({
    lang,
    title: c.name || c.phone,
    subtitle: `${data.business.name} · ${T('ملف مريض', 'patient record')}`,
    active: 'customers',
    nav: staff.staffNav(scope, 'customers'),
    userName: scope.name,
    railClinic: scope.business && scope.business.name ? { name: scope.business.name } : null,
    roleLabel: pages.railRole(scope),
    actions: `<a class="btn btn-sm btn-ghost" href="/customers">${T('رجوع', 'Back')}</a>`,
    body: `${flash(req)}
    ${band([
      { label: T('زيارات', 'Visits'), value: String(data.visits.length) },
      { label: T('محادثات', 'Conversations'), value: String(data.conversations.length) },
      { label: T('آخر زيارة', 'Last visit'), value: data.visits[0] ? (lang === 'en' ? i18n.dateEn(String(data.visits[0].start_at).slice(0, 10)) : String(data.visits[0].start_at).slice(0, 10)) : '—' },
      { label: T('الوسوم', 'Tags'), value: c.tags || '—' },
    ])}
    ${cols(
      `${card({
        title: T('بيانات المريض', 'Patient details'),
        desc: T('تنحفظ كلها مع الملف', 'Saved with the record'),
        body: `<form method="post" action="/customers/${c.id}">
          <div class="grid grid-2">
            ${field(T('الاسم', 'Name'), input('name', c.name || ''))}
            ${field(T('الجوال', 'Mobile'), `<input class="input mono" value="${e(c.phone)}" disabled>`)}
            ${field(T('تاريخ الميلاد', 'Date of birth'), dateAr('birth_date', c.birth_date || '', lang))}
            ${field(T('رقم الملف', 'File number'), input('file_number', c.file_number || ''))}
            ${field(T('التأمين', 'Insurance'), input('insurance', c.insurance || ''))}
            ${field(T('الوسوم', 'Tags'), input('tags', c.tags || '', { placeholder: T('مثال: تقويم، حساسية بنسلين', 'For example: braces, penicillin allergy') }))}
          </div>
          ${field(T('ملاحظات', 'Notes'), textarea('notes', c.notes || '', { rows: 3 }))}
          <div class="btn-row" style="margin-top:12px"><button class="btn" type="submit">${T('حفظ', 'Save')}</button></div>
        </form>`,
      })}`,
      `${panel({
        key: 'visits',
        title: T('سجل الزيارات', 'Visit history'),
        summary: data.visits.length + ' ' + T('موعد في هذي العيادة', data.visits.length === 1 ? 'appointment at this clinic' : 'appointments at this clinic'),
        body: visitsTable(data.visits, data.business.currency, T, lang),
      })}
      ${panel({
        key: 'convs',
        title: T('المحادثات', 'Conversations'),
        summary: data.conversations.length ? i18n.counted(lang, data.conversations.length, 'conversation', ['conversation', 'conversations']) : T('ما فيه محادثات', 'No conversations'),
        body: conversations ? `<ul class="steps">${conversations}</ul>` : `<p class="muted">${T('ما فيه محادثات لهذا المريض.', 'No conversations for this patient.')}</p>`,
      })}
      ${panel({
        key: 'consent',
        title: T('الموافقة', 'Consent'),
        summary: consentState.state === consent.GRANTED
          ? T('مسجّلة', 'On record')
          : consentState.state === consent.WITHDRAWN
            ? T('مسحوبة', 'Withdrawn')
            : T('ما فيه موافقة مسجّلة', 'No consent on record'),
        body: consentTable + `<form method="post" action="/customers/${c.id}/consent" style="margin-top:14px">
          <div class="grid grid-2">
            ${field(T('الموافقة', 'Consent'), `<select class="input" name="consent_state">
              <option value="granted">${T('وافق', 'Agreed')}</option>
              <option value="withdrawn">${T('سحب', 'Withdrew')}</option>
            </select>`)}
            ${field(T('على شنو', 'Covers'), `<select class="input" name="scope">
              <option value="service">${T('رسائل الخدمة', 'Service messages')}</option>
              <option value="marketing">${T('الرسائل التسويقية', 'Marketing messages')}</option>
              <option value="both">${T('الاثنين', 'Both')}</option>
            </select>`)}
          </div>
          ${field(T('ملاحظة: كيف وافق؟', 'Note: how did they agree?'), input('note', '', { placeholder: T('مثال: قالها في الاستقبال', 'For example: said it at the front desk') }))}
          <div class="btn-row"><button class="btn btn-sm" type="submit">${T('سجّل', 'Record it')}</button></div>
        </form>`,
      })}`
    )}`,
  }));
});

router.post('/:id', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const lang = i18n.langOf(req);
  const result = crm.updateCustomer(db, req.params.id, scope.businessId, req.body);
  if (!result) return res.redirect('/customers?err=' + encodeURIComponent(lang === 'en' ? 'We could not update the record.' : 'ما قدرنا نحدّث الملف.'));
  res.redirect(`/customers/${result.id}?ok=` + encodeURIComponent(lang === 'en' ? 'Patient details saved.' : 'تم حفظ بيانات المريض.'));
});

// The front desk is often the only place a yes is ever said: in person, on the
// phone, on a paper form. This records it, with the person who took it as the
// evidence, and it can record a withdrawal the same way.
router.post('/:id/consent', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const data = crm.getCustomer(db, req.params.id, scope.businessId);
  if (!data) return res.redirect('/customers?err=' + encodeURIComponent(T('الملف غير موجود.', 'Record not found.')));
  const state = String(req.body.consent_state || 'granted') === 'withdrawn' ? consent.WITHDRAWN : consent.GRANTED;
  const kind = String(req.body.scope || 'service');
  const note = String(req.body.note || '').trim();
  const who = scope.staffName || scope.name || '';
  consent.add(db, {
    businessId: data.business.id,
    phone: data.customer.phone,
    state,
    scope: ['service', 'marketing', 'both'].indexOf(kind) === -1 ? 'service' : kind,
    source: 'staff',
    channel: 'console',
    note: [who, note].filter(Boolean).join(' · ').slice(0, 200) || null,
  });
  const message = state === consent.WITHDRAWN
    ? T('انحفظ السحب، ومعها انسحب من الرسائل التسويقية.', 'The withdrawal is recorded, and it covers marketing messages too.')
    : T('انحفظت الموافقة على اللي اخترته.', 'The consent is recorded for what you chose.');
  res.redirect(`/customers/${req.params.id}?ok=` + encodeURIComponent(message));
});

module.exports = router;
