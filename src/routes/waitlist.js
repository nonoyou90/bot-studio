'use strict';
// /waitlist — the patients waiting for a slot. When an appointment is cancelled
// the freed time is offered here first, and whoever confirms first takes it.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, textarea, select, table, flash, band, cols, panel, topTable } = require('../views/layout');
const pages = require('../lib/botpages');
const waitlist = require('../lib/waitlist');
const staff = require('../lib/staff');
const i18n = require('../lib/i18n');

// English mode reads the chrome in English; the clinic's own data (a patient's
// name, a service name, the notes they typed) is never touched. A flash note is
// built before the page knows its language, so it is built in both and the one
// the request asks for is the one that is sent.
const T = (lang, ar, en) => (lang === 'en' ? en : ar);

const router = express.Router();
router.use(staff.requireStaff);

// The labels live in the lib because the WhatsApp message to the patient uses
// them; on the screen they follow the page's language.
const STATE_EN = { waiting: 'Waiting for a slot', offered: 'Offered a slot', booked: 'Booked', expired: 'Expired', declined: 'Not interested' };
// Short on purpose: this table sits in the narrow side column, and a long
// English label pushed the confirm and decline buttons out of the panel.
const OFFER_EN = { sent: 'Awaiting reply', confirmed: 'Confirmed', expired: 'Expired', superseded: 'Taken', declined: 'Declined' };

function stateBadge(state, lang) {
  const map = { waiting: 'warn', offered: 'info', booked: 'ok', expired: 'muted', declined: 'muted' };
  const label = lang === 'en' ? (STATE_EN[state] || state) : (waitlist.STATE_LABEL[state] || state);
  return badge(label, map[state] || 'muted');
}

function offerBadge(state, lang) {
  const map = { sent: 'info', confirmed: 'ok', expired: 'muted', superseded: 'muted', declined: 'warn' };
  const label = lang === 'en' ? (OFFER_EN[state] || state) : (waitlist.OFFER_LABEL[state] || state);
  return badge(label, map[state] || 'muted');
}

function tabsFor(scope, active, lang) {
  return [
    { label: T(lang, 'المحادثات', 'Conversations'), href: pages.link('/inbox', scope), active: active === 'inbox' },
    { label: T(lang, 'قائمة الانتظار', 'Waitlist'), href: pages.link('/waitlist', scope), active: active === 'waitlist' },
  ];
}

function back(scope, note, kind) {
  return pages.link('/waitlist', scope, { [kind || 'ok']: note });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const bizId = scope.businessId;
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(bizId);
  const numbers = waitlist.stats(db, bizId);
  const entries = waitlist.listEntries(db, bizId);
  const offers = waitlist.listOffers(db, bizId, { lang }).slice(0, 12);
  const services = db.prepare('SELECT id, name, price FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(bizId);

  const entryList = entries.map((row) => `<tr>
    <td>
      <strong>${e(row.patient_name)}</strong>
      <div class="muted"><span class="mono">${e(row.patient_phone)}</span></div>
    </td>
    <td>${e(row.service_name)}${row.doctor_name ? `<div class="muted">${e(row.doctor_name)}</div>` : ''}</td>
    <td>${e(row.preferred_days || '—')}${row.preferred_times ? `<div class="muted">${e(row.preferred_times)}</div>` : ''}</td>
    <td>${stateBadge(row.state, lang)}${row.declines ? `<div class="muted">${T(lang, 'رفض ' + String(row.declines) + ' مرة', 'Declined ' + String(row.declines) + (String(row.declines) === '1' ? ' time' : ' times'))}</div>` : ''}</td>
    <td class="muted">${e(staff.agoLabel(row.created_at, lang))}</td>
    <td>
      <div class="btn-row">
        ${row.state === 'waiting' || row.state === 'offered'
          ? `<form method="post" action="/waitlist/${row.id}/offer"><button class="btn btn-sm" type="submit">${T(lang, 'اعرض موعد', 'Offer a slot')}</button></form>`
          : ''}
        <form method="post" action="/waitlist/${row.id}/remove"><button class="btn btn-sm btn-ghost" type="submit">${T(lang, 'حذف', 'Remove')}</button></form>
      </div>
    </td>
  </tr>`);

  const showAll = String(req.query.all) === '1';
  const heads = [T(lang, 'المريض', 'Patient'), T(lang, 'الخدمة', 'Service'), T(lang, 'الأيام والأوقات', 'Days and times'), T(lang, 'الحالة', 'State'), T(lang, 'انضم', 'Joined'), ''];

  // Each offer is a stacked row, not a table row: this panel is a side column
  // and five columns cannot live in it in any language. Name and phone on one
  // line, the slot and the badge on the next, then the two actions full width.
  const offerList = offers.map((row) => `<div class="offer-card">
      <div class="offer-top">
        <b>${e(row.patient_name || '')}</b>
        <span class="mono muted">${e(row.patient_phone)}</span>
      </div>
      <div class="offer-mid">
        <span>${e(row.slot_label)}</span>
        ${offerBadge(row.state, lang)}
      </div>
      <div class="offer-meta muted">
        ${row.state === 'sent' ? T(lang, 'باقي ' + e(String(row.minutes_left)) + ' دقيقة', e(String(row.minutes_left)) + ' min left') + ' · ' : ''}${e(staff.agoLabel(row.created_at, lang))}
      </div>
      ${row.state === 'sent'
        ? `<div class="offer-acts">
            <form method="post" action="/waitlist/offers/${row.id}/confirm"><button class="btn btn-sm" type="submit">${T(lang, 'أكد الحجز', 'Confirm')}</button></form>
            <form method="post" action="/waitlist/offers/${row.id}/decline"><button class="btn btn-sm btn-ghost" type="submit">${T(lang, 'رفض', 'Decline')}</button></form>
          </div>`
        : `<div class="offer-meta muted">${row.booking_id ? T(lang, 'حجز #', 'Booking #') + e(String(row.booking_id)) : '—'}</div>`}
    </div>`).join('');

  const offerCss = `<style>
    .offer-stack{display:flex;flex-direction:column;gap:10px}
    .offer-card{border:1px solid #e3e6ee;border-radius:12px;padding:10px 12px}
    .offer-top{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
    .offer-top b{font-size:13px}
    .offer-mid{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px;font-size:13px}
    .offer-meta{font-size:12px;margin-top:4px}
    .offer-acts{display:flex;gap:8px;margin-top:8px}
    .offer-acts form{flex:1;display:flex}
    .offer-acts .btn{width:100%}
  </style>`;

  const addForm = `<form method="post" action="/waitlist/add" class="form-grid">
    ${field(T(lang, 'اسم المريض', 'Patient name'), input('name', '', { required: true, placeholder: T(lang, 'نورة العتيبي', 'Noura Al-Otaibi') }))}
    ${field(T(lang, 'رقم الجوال', 'Phone number'), input('phone', '', { required: true, placeholder: '0551234567' }))}
    ${field(T(lang, 'الخدمة', 'Service'), select('serviceId', [{ value: '', label: T(lang, 'أي خدمة', 'Any service') }].concat(services.map((s) => ({ value: s.id, label: s.name }))), ''))}
    ${field(T(lang, 'الأيام المناسبة', 'Days that work'), input('preferredDays', '', { placeholder: T(lang, 'الأحد أو الثلاثاء', 'Sunday or Tuesday') }))}
    ${field(T(lang, 'الأوقات المناسبة', 'Times that work'), input('preferredTimes', '', { placeholder: T(lang, 'بعد العصر', 'After Asr') }))}
    ${field(T(lang, 'ملاحظات', 'Notes'), input('notes', '', { placeholder: T(lang, 'يفضل د. نورة', 'Prefers Dr. Noura') }))}
    <div class="btn-row"><button class="btn" type="submit">${T(lang, 'أضف للقائمة', 'Add to the waitlist')}</button></div>
  </form>`;

  const settingsForm = `<form method="post" action="/waitlist/settings" class="btn-row" style="align-items:end">
    <label class="field" style="max-width:220px"><span class="field-label">${T(lang, 'مدة العرض (دقيقة)', 'Offer length (minutes)')}</span>
      <input class="input mono" name="offerMinutes" value="${e(String(numbers.offerMinutes))}" inputmode="numeric"></label>
    <button class="btn btn-sm" type="submit">${T(lang, 'حفظ', 'Save')}</button>
    <button class="btn btn-sm btn-ghost" type="submit" formaction="/waitlist/sweep">${T(lang, 'افحص العروض المنتهية الآن', 'Expire due offers now')}</button>
  </form>`;

  res.send(shell({
    lang,
    title: T(lang, 'قائمة الانتظار', 'Waitlist'),
    subtitle: biz.name,
    active: 'waitlist',
    nav: pages.nav(scope, 'waitlist'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    tabs: tabsFor(scope, 'waitlist', lang),
    body: `${flash(req)}
    ${pages.switcher(scope, '/waitlist')}
    ${band([
      { label: T(lang, 'على القائمة', 'On the list'), value: String(numbers.onList) },
      { label: T(lang, 'عروض مفتوحة', 'Open offers'), value: String(numbers.liveOffers) },
      { label: T(lang, 'مواعيد رجعت', 'Slots recovered'), value: String(numbers.recovered) },
      { label: T(lang, 'قيمتها التقديرية', 'Estimated value'), value: numbers.recoveredValue.toLocaleString('en-US') + ' ' + (biz.currency === 'SAR' ? T(lang, 'ريال', 'SAR') : biz.currency) },
    ])}
    ${cols(
      `${card({
        title: T(lang, 'اللي على القائمة', 'On the list'),
        desc: T(lang, 'الأقدم أولًا. «اعرض موعد» يبعت له أقرب موعد فاضي لخدمته.', 'Oldest first. "Offer a slot" sends them the nearest free time for their service.'),
        body: showAll
          ? table(heads, entryList, T(lang, 'القائمة فاضية.', 'The list is empty.'))
          : topTable(heads, entryList, T(lang, 'القائمة فاضية. أضف مريض من الجانب أو من المحادثة.', 'The list is empty. Add a patient from the side panel or from a conversation.'), { limit: 4, href: pages.link('/waitlist', scope, { all: '1' }), label: T(lang, 'عرض الكل', 'Show all') }),
      })}`,
      `${panel({
        key: 'offers',
        title: T(lang, 'العروض', 'Offers'),
        summary: offers.length
          ? (lang === 'en'
            ? offers.length + (offers.length === 1 ? ' offer' : ' offers') + ' · first to confirm takes the slot'
            : offers.length + ' عرض · أول واحد يأكد ياخذ الموعد')
          : T(lang, 'ما فيه عروض بعد', 'No offers yet'),
        body: offers.length
          ? `${offerCss}<div class="offer-stack">${offerList}</div>`
          : `<div class="empty">${T(lang, 'ما فيه عروض بعد.', 'No offers yet.')}</div>`,
      })}
      ${panel({
        key: 'add',
        title: T(lang, 'إضافة يدوية', 'Add by hand'),
        summary: T(lang, 'مريض اتصل أو زار العيادة وما لقى موعد', 'A patient who called or walked in and found no slot'),
        body: addForm,
      })}
      ${panel({
        key: 'settings',
        title: T(lang, 'إعدادات العرض', 'Offer settings'),
        summary: T(lang, 'العرض يظل مفتوح ' + String(numbers.offerMinutes) + ' دقيقة', 'An offer stays open ' + String(numbers.offerMinutes) + ' minutes'),
        body: settingsForm,
      })}`
    )}`
,
  }));
});

router.post('/add', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.addEntry(db, scope.businessId, {
    name: req.body.name,
    phone: req.body.phone,
    serviceId: req.body.serviceId,
    preferredDays: req.body.preferredDays,
    preferredTimes: req.body.preferredTimes,
    notes: req.body.notes,
    source: 'staff',
  });
  const lang = i18n.langOf(req);
  if (!result.ok) {
    const msg = result.error === 'phone_required'
      ? T(lang, 'رقم الجوال ناقص أو غير صحيح', 'Phone number missing or invalid')
      : T(lang, 'اكتب اسم المريض', 'Enter the patient name');
    return res.redirect(back(scope, msg, 'err'));
  }
  res.redirect(back(scope, T(lang, 'انضاف ' + result.entry.patient_name + ' لقائمة الانتظار', result.entry.patient_name + ' added to the waitlist')));
});

router.post('/:id/offer', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.offerNow(db, scope.businessId, req.params.id);
  if (!result.ok) {
    const lang = i18n.langOf(req);
    const map = {
      no_slots: T(lang, 'ما فيه مواعيد فاضية قريبة', 'No free slots nearby'),
      no_service: T(lang, 'أضف خدمة أول', 'Add a service first'),
      no_doctor: T(lang, 'ما فيه دكتور', 'No doctor set up yet'),
      slot_taken: T(lang, 'الموعد انحجز', 'That slot is taken'),
    };
    return res.redirect(back(scope, map[result.error] || T(lang, 'ما قدرنا نعرض موعد', 'Could not offer a slot'), 'err'));
  }
  await waitlist.deliver(db, [result.offer]);
  res.redirect(back(scope, T(i18n.langOf(req), 'انعرض ' + result.offer.slot_label + ' على ' + result.offer.patient_name, result.offer.slot_label + ' offered to ' + result.offer.patient_name)));
});

router.post('/:id/remove', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  waitlist.removeEntry(db, req.params.id, scope.businessId);
  res.redirect(back(scope, T(i18n.langOf(req), 'انحذف من القائمة', 'Removed from the waitlist')));
});

router.post('/offers/:id/confirm', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.confirmOffer(db, scope.businessId, req.params.id, { actorStaffId: staff.viewerOf(scope).staffId });
  if (!result.ok) {
    const lang = i18n.langOf(req);
    const map = {
      offer_expired: T(lang, 'انتهى وقت العرض', 'The offer expired'),
      offer_closed: T(lang, 'العرض مقفول خلاص', 'The offer is already closed'),
      slot_taken: T(lang, 'الموعد انحجز لغيره', 'The slot was taken by someone else'),
    };
    return res.redirect(back(scope, map[result.error] || T(lang, 'ما قدرنا نأكد', 'Could not confirm'), 'err'));
  }
  const losers = result.losers || [];
  for (const loser of losers) {
    await waitlist.deliverNotice(db, scope.businessId, loser.patient_phone,
      'الموعد اللي عرضناه عليك انحجز قبلك. بنعرض عليك موعد ثاني قريب إن شاء الله.', loser.patient_name);
  }
  res.redirect(back(scope, T(i18n.langOf(req), 'تأكد الحجز #' + result.booking.id + ' لـ' + result.offer.patient_name, 'Booking #' + result.booking.id + ' confirmed for ' + result.offer.patient_name)));
});

router.post('/offers/:id/decline', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.declineOffer(db, scope.businessId, req.params.id);
  const lang = i18n.langOf(req);
  if (!result.ok) return res.redirect(back(scope, T(lang, 'ما قدرنا نسجل الرفض', 'Could not record the decline'), 'err'));
  const next = result.next || [];
  if (next.length) await waitlist.deliver(db, next);
  res.redirect(back(scope, next.length
    ? T(lang, 'انرفض، وانعرض على اللي بعده', 'Declined, and offered to the next in line')
    : T(lang, 'انرفض العرض', 'Offer declined')));
});

router.post('/sweep', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.expireDue(db);
  const offers = result.offers || [];
  if (offers.length) await waitlist.deliver(db, offers);
  const lang = i18n.langOf(req);
  const note = result.expired.length
    ? T(lang,
      'انتهى ' + result.expired.length + ' عرض' + (offers.length ? '، وانعرض على اللي بعده' : ''),
      result.expired.length + (result.expired.length === 1 ? ' offer expired' : ' offers expired') + (offers.length ? ', and offered to the next in line' : ''))
    : T(lang, 'ما فيه عروض منتهية', 'No offers are due');
  res.redirect(back(scope, note));
});

router.post('/settings', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const minutes = Math.max(5, Math.min(240, Number(req.body.offerMinutes) || 30));
  db.prepare('UPDATE businesses SET waitlist_offer_minutes = ? WHERE id = ?').run(minutes, scope.businessId);
  res.redirect(back(scope, T(i18n.langOf(req), 'مدة العرض صارت ' + minutes + ' دقيقة', 'Offer length is now ' + minutes + ' minutes')));
});

module.exports = router;
