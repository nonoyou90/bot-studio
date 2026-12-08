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

const router = express.Router();
router.use(staff.requireStaff);

function stateBadge(state) {
  const map = { waiting: 'warn', offered: 'info', booked: 'ok', expired: 'muted', declined: 'muted' };
  return badge(waitlist.STATE_LABEL[state] || state, map[state] || 'muted');
}

function offerBadge(state) {
  const map = { sent: 'info', confirmed: 'ok', expired: 'muted', superseded: 'muted', declined: 'warn' };
  return badge(waitlist.OFFER_LABEL[state] || state, map[state] || 'muted');
}

function tabsFor(scope, active) {
  return [
    { label: 'المحادثات', href: pages.link('/inbox', scope), active: active === 'inbox' },
    { label: 'قائمة الانتظار', href: pages.link('/waitlist', scope), active: active === 'waitlist' },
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
  const bizId = scope.businessId;
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(bizId);
  const numbers = waitlist.stats(db, bizId);
  const entries = waitlist.listEntries(db, bizId);
  const offers = waitlist.listOffers(db, bizId).slice(0, 12);
  const services = db.prepare('SELECT id, name, price FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(bizId);

  const entryList = entries.map((row) => `<tr>
    <td>
      <strong>${e(row.patient_name)}</strong>
      <div class="muted"><span class="mono">${e(row.patient_phone)}</span></div>
    </td>
    <td>${e(row.service_name)}${row.doctor_name ? `<div class="muted">${e(row.doctor_name)}</div>` : ''}</td>
    <td>${e(row.preferred_days || '—')}${row.preferred_times ? `<div class="muted">${e(row.preferred_times)}</div>` : ''}</td>
    <td>${stateBadge(row.state)}${row.declines ? `<div class="muted">رفض ${e(String(row.declines))} مرة</div>` : ''}</td>
    <td class="muted">${e(staff.agoLabel(row.created_at))}</td>
    <td>
      <div class="btn-row">
        ${row.state === 'waiting' || row.state === 'offered'
          ? `<form method="post" action="/waitlist/${row.id}/offer"><button class="btn btn-sm" type="submit">اعرض موعد</button></form>`
          : ''}
        <form method="post" action="/waitlist/${row.id}/remove"><button class="btn btn-sm btn-ghost" type="submit">حذف</button></form>
      </div>
    </td>
  </tr>`);

  const showAll = String(req.query.all) === '1';

  const offerList = offers.map((row) => `<tr>
    <td><strong>${e(row.patient_name || '')}</strong><div class="muted"><span class="mono">${e(row.patient_phone)}</span></div></td>
    <td>${e(row.slot_label)}</td>
    <td>${offerBadge(row.state)}${row.state === 'sent' ? `<div class="muted">باقي ${e(String(row.minutes_left))} دقيقة</div>` : ''}</td>
    <td class="muted">${e(staff.agoLabel(row.created_at))}</td>
    <td>
      ${row.state === 'sent'
        ? `<div class="btn-row">
            <form method="post" action="/waitlist/offers/${row.id}/confirm"><button class="btn btn-sm" type="submit">أكد الحجز</button></form>
            <form method="post" action="/waitlist/offers/${row.id}/decline"><button class="btn btn-sm btn-ghost" type="submit">رفض</button></form>
          </div>`
        : `<span class="muted">${row.booking_id ? 'حجز #' + e(String(row.booking_id)) : '—'}</span>`}
    </td>
  </tr>`).join('');

  const addForm = `<form method="post" action="/waitlist/add" class="form-grid">
    ${field('اسم المريض', input('name', '', { required: true, placeholder: 'نورة العتيبي' }))}
    ${field('رقم الجوال', input('phone', '', { required: true, placeholder: '0551234567' }))}
    ${field('الخدمة', select('serviceId', [{ value: '', label: 'أي خدمة' }].concat(services.map((s) => ({ value: s.id, label: s.name }))), ''))}
    ${field('الأيام المناسبة', input('preferredDays', '', { placeholder: 'الأحد أو الثلاثاء' }))}
    ${field('الأوقات المناسبة', input('preferredTimes', '', { placeholder: 'بعد العصر' }))}
    ${field('ملاحظات', input('notes', '', { placeholder: 'يفضل د. نورة' }))}
    <div class="btn-row"><button class="btn" type="submit">أضف للقائمة</button></div>
  </form>`;

  const settingsForm = `<form method="post" action="/waitlist/settings" class="btn-row" style="align-items:end">
    <label class="field" style="max-width:220px"><span class="field-label">مدة العرض (دقيقة)</span>
      <input class="input mono" name="offerMinutes" value="${e(String(numbers.offerMinutes))}" inputmode="numeric"></label>
    <button class="btn btn-sm" type="submit">حفظ</button>
    <button class="btn btn-sm btn-ghost" type="submit" formaction="/waitlist/sweep">افحص العروض المنتهية الآن</button>
  </form>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'قائمة الانتظار',
    subtitle: biz.name,
    active: 'waitlist',
    nav: pages.nav(scope, 'waitlist'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    tabs: tabsFor(scope, 'waitlist'),
    body: `${flash(req)}
    ${pages.switcher(scope, '/waitlist')}
    ${band([
      { label: 'على القائمة', value: String(numbers.onList) },
      { label: 'عروض مفتوحة', value: String(numbers.liveOffers) },
      { label: 'مواعيد رجعت', value: String(numbers.recovered) },
      { label: 'قيمتها التقديرية', value: numbers.recoveredValue.toLocaleString('en-US') + ' ' + (biz.currency === 'SAR' ? 'ريال' : biz.currency) },
    ])}
    ${cols(
      `${card({
        title: 'اللي على القائمة',
        desc: 'الأقدم أولًا. «اعرض موعد» يبعت له أقرب موعد فاضي لخدمته.',
        body: showAll
          ? table(['المريض', 'الخدمة', 'الأيام والأوقات', 'الحالة', 'انضم', ''], entryList, 'القائمة فاضية.')
          : topTable(['المريض', 'الخدمة', 'الأيام والأوقات', 'الحالة', 'انضم', ''], entryList, 'القائمة فاضية. أضف مريض من الجانب أو من المحادثة.', { limit: 4, href: pages.link('/waitlist', scope, { all: '1' }), label: 'عرض الكل' }),
      })}`,
      `${panel({
        key: 'offers',
        title: 'العروض',
        summary: offers.length ? offers.length + ' عرض · أول واحد يأكد ياخذ الموعد' : 'ما فيه عروض بعد',
        body: table(['المريض', 'الموعد المعروض', 'الحالة', 'أُرسل'], offerList, 'ما فيه عروض بعد.'),
      })}
      ${panel({
        key: 'add',
        title: 'إضافة يدوية',
        summary: 'مريض اتصل أو زار العيادة وما لقى موعد',
        body: addForm,
      })}
      ${panel({
        key: 'settings',
        title: 'إعدادات العرض',
        summary: 'العرض يظل مفتوح ' + String(numbers.offerMinutes) + ' دقيقة',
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
  if (!result.ok) {
    const msg = result.error === 'phone_required' ? 'رقم الجوال ناقص أو غير صحيح' : 'اكتب اسم المريض';
    return res.redirect(back(scope, msg, 'err'));
  }
  res.redirect(back(scope, 'انضاف ' + result.entry.patient_name + ' لقائمة الانتظار'));
});

router.post('/:id/offer', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.offerNow(db, scope.businessId, req.params.id);
  if (!result.ok) {
    const map = { no_slots: 'ما فيه مواعيد فاضية قريبة', no_service: 'أضف خدمة أول', no_doctor: 'ما فيه دكتور', slot_taken: 'الموعد انحجز' };
    return res.redirect(back(scope, map[result.error] || 'ما قدرنا نعرض موعد', 'err'));
  }
  await waitlist.deliver(db, [result.offer]);
  res.redirect(back(scope, 'انعرض ' + result.offer.slot_label + ' على ' + result.offer.patient_name));
});

router.post('/:id/remove', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  waitlist.removeEntry(db, req.params.id, scope.businessId);
  res.redirect(back(scope, 'انحذف من القائمة'));
});

router.post('/offers/:id/confirm', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.confirmOffer(db, scope.businessId, req.params.id, { actorStaffId: staff.viewerOf(scope).staffId });
  if (!result.ok) {
    const map = {
      offer_expired: 'انتهى وقت العرض', offer_closed: 'العرض مقفول خلاص', slot_taken: 'الموعد انحجز لغيره',
    };
    return res.redirect(back(scope, map[result.error] || 'ما قدرنا نأكد', 'err'));
  }
  const losers = result.losers || [];
  for (const loser of losers) {
    await waitlist.deliverNotice(db, scope.businessId, loser.patient_phone,
      'الموعد اللي عرضناه عليك انحجز قبلك. بنعرض عليك موعد ثاني قريب إن شاء الله.', loser.patient_name);
  }
  res.redirect(back(scope, 'تأكد الحجز #' + result.booking.id + ' لـ' + result.offer.patient_name));
});

router.post('/offers/:id/decline', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.declineOffer(db, scope.businessId, req.params.id);
  if (!result.ok) return res.redirect(back(scope, 'ما قدرنا نسجل الرفض', 'err'));
  const next = result.next || [];
  if (next.length) await waitlist.deliver(db, next);
  res.redirect(back(scope, next.length ? 'انرفض، وانعرض على اللي بعده' : 'انرفض العرض'));
});

router.post('/sweep', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = waitlist.expireDue(db);
  const offers = result.offers || [];
  if (offers.length) await waitlist.deliver(db, offers);
  const note = result.expired.length
    ? 'انتهى ' + result.expired.length + ' عرض' + (offers.length ? '، وانعرض على اللي بعده' : '')
    : 'ما فيه عروض منتهية';
  res.redirect(back(scope, note));
});

router.post('/settings', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const minutes = Math.max(5, Math.min(240, Number(req.body.offerMinutes) || 30));
  db.prepare('UPDATE businesses SET waitlist_offer_minutes = ? WHERE id = ?').run(minutes, scope.businessId);
  res.redirect(back(scope, 'مدة العرض صارت ' + minutes + ' دقيقة'));
});

module.exports = router;
