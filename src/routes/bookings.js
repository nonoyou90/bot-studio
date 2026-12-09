'use strict';
// /bookings — every clinic's appointments in one list, and the day view a
// receptionist actually works from: one column per doctor, the hours down the
// side, and the appointments where they belong on the clock.
//
// The owner sees all clinics and picks one; a clinic's own staff are pinned to
// theirs (the scope comes from staff.effectiveScope).

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, flash, badge, readings, whenAr, dateAr, timeAr, field } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const platform = require('../lib/platform');
const moneyLib = require('../lib/money');
const booking = require('../lib/booking');
const manage = require('../lib/manage');
const timeline = require('../lib/timeline');
const waitlist = require('../lib/waitlist');
const { nowParts, addDays, formatDateAr, formatTimeAr, AR_WEEKDAYS } = require('../lib/time');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

const STATUS = {
  confirmed: { label: 'مؤكد', chip: 'ok' },
  pending: { label: 'معلّق', chip: 'warn' },
  cancelled: { label: 'ملغى', chip: 'dgr' },
  canceled: { label: 'ملغى', chip: 'dgr' },
  no_show: { label: 'لم يحضر', chip: 'dgr' },
  completed: { label: 'مكتمل', chip: 'neu' },
  released: { label: 'انتهى الحجز المبدئي', chip: 'neu' },
};

// A number a phone can dial and WhatsApp can open. A patient who typed his
// number the local way gets the clinic's country code, because a link that does
// not open is worse than no link.
function waNumber(phone, biz) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0') && biz && biz.whatsapp) {
    const cc = String(biz.whatsapp).replace(/\D/g, '').slice(0, 3);
    if (cc) digits = cc + digits.slice(1);
  }
  return digits;
}

// Overlaps that were in the data before the triggers existed. A banner, not a
// link in a settings page: the clinic cannot miss it, and the banner is on the
// dashboard and on the bookings screen both.
function conflictBand(conflicts, href, lang) {
  if (!conflicts || !conflicts.open) return '';
  const n = conflicts.open;
  if (lang === 'en') {
    return `<a class="overlap-band" href="${e(href)}">
      <span class="ob-ic">!</span>
      <span class="ob-txt"><b>${e(String(n))} ${n === 1 ? 'booking conflict' : 'booking conflicts'}</b> — two bookings for one doctor at the same time, from before the overlap guard went in. They cannot be left without a decision.</span>
      <span class="ob-go">Review</span>
    </a>`;
  }
  return `<a class="overlap-band" href="${e(href)}">
      <span class="ob-ic">!</span>
      <span class="ob-txt"><b>${e(String(n))} ${n === 1 ? 'تعارض في المواعيد' : 'تعارضات في المواعيد'}</b> — حجزان لطبيب واحد في نفس الوقت، موجودان من قبل تحديث حماية المواعيد. ما ينفع نتركهما بدون قرار.</span>
      <span class="ob-go">راجعها</span>
    </a>`;
}

// The reason a notice failed, said the way the desk can act on it.
function noticeErrorAr(err, lang) {
  const k = String(err || '');
  const en = lang === 'en';
  if (k === 'no_template') return en ? 'no approved WhatsApp template for the notice' : 'ما فيه قالب واتساب معتمد للإشعار';
  if (/network|ECONN|timeout|fetch/i.test(k)) return en ? 'the WhatsApp service did not answer' : 'الاتصال بخدمة واتساب ما استجاب';
  if (/not open|closed/i.test(k)) return en ? 'the chat window is closed' : 'المحادثة مسكّرة';
  return en ? 'the send failed' : 'تعذّر الإرسال';
}

// One held booking, as the morning shift needs it: who, what, when, and the
// three things they will actually do with it.
function heldRow(db, b, biz, opts) {
  const lang = (opts && opts.lang) || 'ar';
  const en = lang === 'en';
  const T = (ar, text) => (en ? text : ar);
  const L = (text) => i18n.t(lang, text);
  const dt = (iso) => (en
    ? i18n.dateEn(String(iso).slice(0, 10)) + ' ' + i18n.timeEn(String(iso).slice(11, 16))
    : formatDateAr(String(iso).slice(0, 10)) + ' ' + formatTimeAr(String(iso).slice(11, 16)));
  const perms = (opts && opts.perms) || { edit: true, cancel: true };
  const digits = waNumber(b.patient_phone, biz);
  const session = booking.findSession(db, b.business_id, b.patient_phone);
  const made = opts && opts.at ? opts.at(b.created_at) : '';
  // A patient who was never told is the receptionist's problem, so it sits on
  // the row with its reason and a way to try again, not only in the bell.
  const notice = booking.noticeState(b);
  // The card has to answer the receptionist's real question: wait, or act?
  const noticeWhy = notice.error ? e(noticeErrorAr(notice.error, lang)) : T('تعذّر الإرسال', 'the send failed');
  const noticeWhen = notice.nextAt ? whenAr(new Date(notice.nextAt).toISOString().slice(0, 19).replace('T', ' '), biz.timezone) : '';
  const noticeLine = notice.told || notice.attempts === 0 ? '' : `<div class="held-notice${notice.gaveUp ? ' bad' : ''}">
        <span>${notice.gaveUp
          ? `<b>${T('ما وصل المريض خبر الحجز', 'The patient never got word of the booking')}</b> · ${T('تعذّر الإبلاغ', 'sending failed')} ${e(String(notice.attempts))} ${T('مرات', 'times')} · ${T('السبب: ', 'reason: ')}${noticeWhy} · <b>${T('يحتاج تدخّل من الاستقبال', 'the desk needs to step in')}</b>`
          : notice.waiting
            ? `<b>${T('ما وصل المريض خبر الحجز بعد', 'The patient has not got word of the booking yet')}</b> · ${T('السبب: ', 'reason: ')}${noticeWhy} · ${T('المحاولة القادمة ', 'next try ')}${e(noticeWhen)} (${T('محاولة', 'attempt')} ${e(String(notice.attempts + 1))} ${T('من', 'of')} ${e(String(booking.NOTICE_MAX_ATTEMPTS))})`
            : `<b>${T('ما وصل المريض خبر الحجز بعد', 'The patient has not got word of the booking yet')}</b> · ${T('السبب: ', 'reason: ')}${noticeWhy} · ${T('بنحاول مرة ثانية في الدورة القادمة', 'we try again on the next run')} (${T('محاولة', 'attempt')} ${e(String(notice.attempts + 1))} ${T('من', 'of')} ${e(String(booking.NOTICE_MAX_ATTEMPTS))})`}${b.hold_notice_last_by ? ` · ${T('آخر إعادة إرسال: ', 'last resend: ')}${e(b.hold_notice_last_by)}` : ''}</span>
        ${perms.edit ? `<form method="post" action="/bookings/${b.id}/notice">
          <input type="hidden" name="back" value="${e(opts && opts.back ? opts.back : '/bookings')}">
          <button class="btn btn-sm btn-ghost" type="submit">${T('أرسل التنبيه مرة ثانية', 'Send the notice again')}</button>
        </form>` : ''}
      </div>`;
  return `<article class="held-row">
    <div class="held-main">
      <div class="held-top"><b>${e(b.patient_name)}</b><span class="chip warn"><span class="d"></span>${T('بحاجة تأكيد', 'Needs confirming')}</span>${made ? `<small>${e(made)}</small>` : ''}</div>
      <div class="held-facts">
        <span>${e(b.service_name || '')}</span><span class="sep">·</span>
        <span>${e(dt(b.start_at))}</span><span class="sep">·</span>
        <span>${e(b.doctor_name || '')}</span><span class="sep">·</span>
        <span dir="ltr">${e(b.patient_phone)}</span>
      </div>
      ${noticeLine}
    </div>
    <div class="held-acts">
      <a class="btn btn-sm btn-ghost" href="/bookings/${b.id}">${T('السجل', 'Record')}</a>
      ${session ? `<a class="btn btn-sm btn-ghost" href="/inbox?session=${encodeURIComponent(session.id)}">${T('المحادثة', 'Conversation')}</a>` : ''}
      ${digits ? `<a class="btn btn-sm btn-ghost" href="https://wa.me/${e(digits)}" target="_blank" rel="noopener">${T('تواصل', 'Message')}</a>` : ''}
      ${digits ? `<a class="btn btn-sm btn-ghost" href="tel:${e(digits)}">${T('اتصال', 'Call')}</a>` : ''}
      ${perms.edit ? `<form method="post" action="/bookings/${b.id}/confirm">
        <input type="hidden" name="back" value="${e(opts && opts.back ? opts.back : '/bookings')}">
        <button class="btn btn-sm btn-primary" type="submit">${e(L('تأكيد'))}</button>
      </form>` : ''}
      ${perms.cancel ? `<form method="post" action="/bookings/${b.id}/cancel" onsubmit="return confirm('${T('إلغاء الموعد؟ الموعد يرجع للجدول ويظهر لقائمة الانتظار.', 'Cancel this booking? The time goes back to the diary and onto the waitlist.')}')">
        <input type="hidden" name="back" value="${e(opts && opts.back ? opts.back : '/bookings')}">
        <button class="btn btn-sm btn-ghost" type="submit">${T('إلغاء', 'Cancel')}</button>
      </form>` : ''}
      ${opts && opts.overdue ? `<form method="post" action="/bookings/${b.id}/release" style="display:flex;gap:6px;align-items:center" onsubmit="return confirm('${T('تحرير الحجز؟ يرجع الموعد للجدول ويوصل المريض خبر أن حجزه ما تأكد.', 'Release this booking? The time goes back to the diary and the patient is told the booking was never confirmed.')}')">
        <input type="hidden" name="back" value="${e(opts.back || '/bookings')}">
        <select name="reason" class="in" style="max-width:160px" aria-label="${T('سبب التحرير', 'Reason for releasing')}">
          <option value="ما ردّ المريض على محاولات التأكيد">${T('ما ردّ المريض', 'The patient never answered')}</option>
          <option value="الاستقبال ما قدر يغطي الموعد">${T('الاستقبال ما قدر يغطيه', 'The desk could not cover it')}</option>
          <option value="طلب المريض إلغاء الحجز">${T('طلب المريض الإلغاء', 'The patient asked to cancel')}</option>
        </select>
        <button class="btn btn-sm btn-ghost" type="submit">${T('تحرير', 'Release')}</button>
      </form>` : ''}
    </div>
  </article>`;
}

// What a receptionist can do with this row, in the row. A held booking can be
// confirmed or dropped; a confirmed one can be dropped, and the slot goes
// straight to the waitlist either way.
function actsFor(b, back, perms, lang) {
  const L = (text) => i18n.t(lang || 'ar', text);
  const may = perms || { edit: true, cancel: true };
  // Every row leads to its own record, including a cancelled one: the question
  // "who cancelled this, and why" is asked most often about the closed ones.
  const log = `<a class="btn btn-sm btn-ghost" href="/bookings/${b.id}">${e(L('السجل'))}</a>`;
  const cancel = may.cancel ? `<form method="post" action="/bookings/${b.id}/cancel" onsubmit="return confirm('${lang === 'en' ? 'Cancel this booking? The slot goes back to the diary and to the waitlist.' : 'إلغاء الموعد؟ الموعد يرجع للجدول ويظهر لقائمة الانتظار.'}')">
    <input type="hidden" name="back" value="${e(back || '/bookings')}">
    <button class="btn btn-sm btn-ghost" type="submit">${e(L('إلغاء'))}</button>
  </form>` : '';
  if (b.status === 'pending') {
    const confirm = may.edit ? `<form method="post" action="/bookings/${b.id}/confirm">
      <input type="hidden" name="back" value="${e(back || '/bookings')}">
      <button class="btn btn-sm btn-primary" type="submit">${e(L('تأكيد'))}</button>
    </form>` : '';
    return `<div class="row-acts">${confirm}${cancel}${log}</div>`;
  }
  if (b.status === 'confirmed') return `<div class="row-acts">${cancel}${log}</div>`;
  return `<div class="row-acts">${log}</div>`;
}

function chipOf(status, lang) {
  // Every row gets its state, because a column of blank cells under a "الحالة"
  // header reads as broken. Confirmed is the quiet one; anything else carries
  // its own colour.
  if (status === 'confirmed') return `<span class="chip ok"><span class="d"></span>${e(i18n.t(lang || 'ar', 'مؤكد'))}</span>`;
  const meta = STATUS[status] || { label: status, chip: 'neu' };
  return `<span class="chip ${meta.chip}"><span class="d"></span>${e(i18n.t(lang || 'ar', meta.label))}</span>`;
}

// Who is looking, and which clinic's diary we are in.
// What this person may do with a booking, read from the one permission table.
function permsOf(scope) {
  const ask = (action) => (scope && typeof scope.can === 'function' ? scope.can(action, 'bookings') : true);
  return { edit: ask('edit'), cancel: ask('cancel') };
}

function viewScope(db, req) {
  const scope = staff.effectiveScope(db, req);
  if (!scope) return null;
  if (scope.businessId) return scope;
  if (!scope.isAdmin) return scope;
  const requested = req.query.clinic ? Number(req.query.clinic) : null;
  const first = requested
    ? db.prepare('SELECT id, name, slug, serial FROM businesses WHERE id = ?').get(requested)
    : db.prepare('SELECT id, name, slug, serial FROM businesses ORDER BY id LIMIT 1').get();
  if (!first) return scope;
  return Object.assign({}, scope, { businessId: first.id, business: first });
}

function clinicPicker(scope, path, extra) {
  if (!scope || !scope.isAdmin) return '';
  const clinics = scope.clinics && scope.clinics.length ? scope.clinics : [];
  if (!clinics.length) return '';
  const params = new URLSearchParams(extra || {});
  return `<form class="sel" method="get" action="${e(path)}">
    ${[...params.entries()].map(([k, v]) => `<input type="hidden" name="${e(k)}" value="${e(v)}">`).join('')}
    <select name="clinic" onchange="this.form.submit()" aria-label="المنشأة">
      ${clinics.map((c) => `<option value="${c.id}"${scope.businessId === c.id ? ' selected' : ''}>${e(c.name)}</option>`).join('')}
    </select>
  </form>`;
}

// The account's own branches, for the clinic owner: the desk switches place
// without leaving the list. Staff see only their branch, so no switch is drawn.
function branchPicker(scope, path, extra) {
  if (!scope || scope.isAdmin || scope.role !== 'owner') return '';
  const list = scope.branches || [];
  if (list.length < 2) return '';
  const params = new URLSearchParams(extra || {});
  return `<form class="sel" method="get" action="${e(path)}">
    ${[...params.entries()].filter(([k, v]) => k !== 'clinic' && v).map(([k, v]) => `<input type="hidden" name="${e(k)}" value="${e(v)}">`).join('')}
    <select name="clinic" onchange="this.form.submit()" aria-label="الفرع">
      ${list.map((b) => `<option value="${b.id}"${scope.businessId === b.id ? ' selected' : ''}>${e(b.name)}</option>`).join('')}
    </select>
  </form>`;
}

// English date spans repeat the month twice for nothing: "5 – 11 December".
function shortSpan(fromIso, toIso) {
  const from = i18n.dateEn(fromIso, false);
  const to = i18n.dateEn(toIso, false);
  const fromMonth = from.split(' ')[1];
  const toMonth = to.split(' ')[1];
  return fromMonth && fromMonth === toMonth ? `${from.split(' ')[0]} – ${to}` : `${from} – ${to}`;
}

// Zero conflicts read as a sentence, not as "0 conflicts need a decision of 0".
function conflictCount(conflicts, T) {
  const open = Number(conflicts.open) || 0;
  const total = Number(conflicts.total) || 0;
  if (!open) return total
    ? T('ما فيه تعارض يحتاج قرارًا', 'No conflicts need a decision')
    : T('ما فيه تعارض في المواعيد', 'No booking conflicts');
  return `${open} ${open === 1 ? T('تعارض يحتاج قرارًا', 'conflict needs a decision') : T('تعارضات تحتاج قرارًا', 'conflicts need a decision')} ${T('من', 'of')} ${total}`;
}

function shellFor(req, scope, opts) {
  const lang = i18n.langOf(req);
  const L = (text) => i18n.t(lang, text);
  return shell({
    lang: i18n.langOf(req),
    title: opts.title,
    subtitle: opts.subtitle,
    active: 'bookings',
    nav: scope && scope.isAdmin ? ownerNav('bookings') : staff.staffNav(scope, 'bookings'),
    userName: scope && scope.isAdmin ? L('مالك المنصة') : (scope && scope.name) || '',
    railClinic: scope && !scope.isAdmin ? pages.railClinic(scope) : null,
    roleLabel: pages.railRole(scope),
    owner: Boolean(scope && scope.isAdmin),
    actions: (opts.actions || '') + `<a class="btn btn-sm" href="/bookings/new">+ ${e(L('حجز جديد'))}</a>`,
    body: flash(req) + opts.body,
  });
}

/* -------------------------------- the list ------------------------------ */

router.get('/', (req, res) => {
  const db = getDb();
  const lang = i18n.langOf(req);
  const L = (text) => i18n.t(lang, text);
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const perms = permsOf(scope);

  const biz = platform.getBusiness(db, scope.businessId);
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  const weekStart = addDays(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 1) % 7));
  const weekEnd = addDays(weekStart, 6);

  const status = String(req.query.status || 'all');
  const q = String(req.query.q || '').trim();
  const doctor = req.query.doctor ? Number(req.query.doctor) : null;

  // The range on screen is the range the list was asked for, not always this week.
  const fromShown = String(req.query.from || weekStart);
  const toShown = String(req.query.to || weekEnd);
  const rows = platform.bookingRows(db, scope.businessId, { status, q, doctor, from: fromShown, to: toShown });
  const doctors = db.prepare('SELECT id, name FROM doctors WHERE business_id = ? ORDER BY id').all(scope.businessId);

  // The counters read the same rows the table shows. A number that counts one
  // range while the list shows another is a number the desk cannot trust.
  const scoped = Boolean(req.query.from || req.query.to || q || doctor || (status && status !== 'all'));
  const base = rows;
  const confirmed = base.filter((b) => b.status === 'confirmed').length;
  const pending = base.filter((b) => b.status === 'pending').length;
  const value = base.filter((b) => !platform.isCanceled(b.status)).reduce((sum, b) => sum + Number(b.price || 0), 0);

  const band = readings([
    { label: L(scoped ? 'حجوزات الفلتر' : 'حجوزات هذا الأسبوع'), value: base.length, count: base.length },
    { label: L('مؤكدة'), value: confirmed, count: confirmed, delta: base.length ? { text: Math.round((confirmed / base.length) * 100) + '%', tone: 'flat' } : null },
    { label: L('بانتظار التأكيد'), value: pending, count: pending, delta: pending ? { text: L('تحتاج ردًا'), tone: 'bad' } : null },
    { label: L('الإيراد المتوقع'), value: value, count: value, unit: i18n.moneyUnit(lang) },
  ]);

  // Where a row action returns to: the list as it is, filters and all.
  const backTo = req.originalUrl || '/bookings';
  // A status column where every row says the same thing is a column of nothing,
  // so it is drawn only when some row is not confirmed.
  const showStatus = rows.some((b) => b.status !== 'confirmed');
  // The column names are written once and read twice: in the header on a wide
  // screen, and above each value when the row becomes a card on a phone.
  const cols = [L('المريض'), L('الخدمة'), L('الطبيب'), L('الموعد'), L('السعر (ريال)')];
  if (showStatus) cols.push(L('الحالة'));
  const lab = (i) => ` data-label="${e(cols[i])}"`;
  const tableRows = rows.map((b) => `<tr>
    <td${lab(0)}><div class="cell"><span class="ava">${e((b.patient_name || '؟').charAt(0))}</span>
      <div><b>${e(b.patient_name)}</b><small><span dir="ltr">${e(b.patient_phone)}</span></small></div></div></td>
    <td${lab(1)}>${e(b.service_name)}</td>
    <td${lab(2)}>${e(b.doctor_name)}</td>
    <td${lab(3)}>${lang === 'en'
      ? e(i18n.dateEn(b.start_at.slice(0, 10), true) + ' · ' + i18n.timeEn(b.start_at.slice(11, 16)))
      : e(formatDateAr(b.start_at.slice(0, 10)) + ' · ' + formatTimeAr(b.start_at.slice(11, 16)))}</td>
    <td class="svc-price"${lab(4)}>${e(String(b.price || 0))}</td>
    ${showStatus ? `<td${lab(5)}>${chipOf(b.status, lang)}</td>` : ''}
    <td>${actsFor(b, backTo, perms, lang)}</td>
  </tr>`).join('');

  const seg = `<div class="seg"><b class="on">${e(L('قائمة'))}</b><a href="/bookings/day?clinic=${e(String(scope.businessId))}&date=${e(today)}">${e(L('يوم'))}</a></div>`;

  const toolbar = `<form class="toolbar" method="get" action="/bookings">
    ${scope.isAdmin ? `<input type="hidden" name="clinic" value="${e(String(scope.businessId))}">` : ''}
    <div class="tsearch"><span class="muted">⌕</span><input name="q" value="${e(q)}" placeholder="${e(L('ابحث باسم المريض أو الجوال…'))}"></div>
    <div class="sel"><select name="status" onchange="this.form.submit()" aria-label="${e(L('كل الحالات'))}">
      <option value="all">${e(L('كل الحالات'))}</option>
      ${Object.keys(STATUS).map((key) => `<option value="${key}"${status === key ? ' selected' : ''}>${e(i18n.t(lang, STATUS[key].label))}</option>`).join('')}
    </select></div>
    <div class="sel"><select name="doctor" onchange="this.form.submit()">
      <option value="">${e(L('كل الأطباء'))}</option>
      ${doctors.map((d) => `<option value="${d.id}"${doctor === d.id ? ' selected' : ''}>${e(d.name)}</option>`).join('')}
    </select></div>
    <button class="btn btn-sm" type="submit">${e(L('تطبيق'))}</button>
    <span style="margin-inline-start:auto;font-size:11.5px;color:var(--muted)">${lang === 'en' ? e(i18n.dateEn(fromShown, false) + ' – ' + i18n.dateEn(toShown, false)) : e(formatDateAr(fromShown) + ' – ' + formatDateAr(toShown))}</span>
  </form>`;

  // The morning list: what the bot took while the doors were shut, waiting for
  // one tap. It sits above everything else, because this is the first thing a
  // receptionist works through.
  const held = platform.bookingRows(db, scope.businessId, { status: 'pending', from: addDays(today, -1), to: addDays(today, 30) });
  // A hold close to its deadline is the one thing on this screen that cannot
  // wait: it is flagged in the header and it can be released from the row with
  // a reason, instead of disappearing on a timer.
  const policy = booking.holdPolicy(db, scope.businessId);
  const overdueOf = (b) => {
    if (!policy.hours) return false;
    const at = Date.parse(String(b.created_at || '').replace(' ', 'T') + 'Z');
    if (!Number.isFinite(at)) return false;
    return (Date.now() - at) / 3600000 >= policy.hours - policy.warnHours;
  };
  const overdue = held.filter(overdueOf);
  const heldBlock = held.length ? `<section class="card held-card">
    <div class="card-h"><h3>${e(L('بحاجة تأكيد'))}</h3><span class="sub">${e(L('{n} حجز وصل والبوت ما أكّده').replace('{n}', String(held.length)))}
      ${overdue.length ? ' · ' + e(L('{n} قرب انتهاء مهلته').replace('{n}', String(overdue.length))) : ''}</span></div>
    <div class="card-b tight">${held.map((b) => heldRow(db, b, biz, { back: '/bookings', perms, lang, overdue: overdueOf(b), at: (v) => (v ? L('وصل') + ' ' + whenAr(v, biz.timezone) : '') })).join('')}</div>
  </section>` : '';

  const conflicts = booking.conflictSummary(db, scope.businessId);
  const body = `${band}
  ${conflictBand(conflicts, '/bookings/conflicts', lang)}
  ${heldBlock}
  <section class="card fill">
    ${toolbar}
    <div class="fill-body">
      ${rows.length
        ? `<div class="table-wrap"><table class="tbl"><thead><tr>${cols.map((c) => `<th>${e(c)}</th>`).join('')}<th></th></tr></thead><tbody data-stagger>${tableRows}</tbody></table></div>`
        : `<div class="empty fill"><span class="eic">⌁</span><b>${e(L('لا حجوزات في هذه الفترة'))}</b><p>${e(L('غيّر الفترة أو الحالة، أو أضف حجزًا يدويًا. الحجوزات القادمة من البوت تظهر هنا فورًا.'))}</p></div>`}
    </div>
    <div class="pager"><span>${lang === 'en'
      ? e('Showing ' + rows.length + (rows.length === 1 ? ' booking' : ' bookings'))
      : L('عرض') + ' ' + e(String(rows.length)) + ' ' + L(rows.length === 1 ? 'حجز' : 'حجوزات')}</span><div class="pg"><b class="on">1</b></div></div>
  </section>`;

  res.send(shellFor(req, scope, {
    title: L('الحجوزات'),
    subtitle: lang === 'en'
      ? `${shortSpan(fromShown, toShown)} · ${biz.name}`
      : `${biz.name} · ${formatDateAr(fromShown)} – ${formatDateAr(toShown)}`,
    actions: `${clinicPicker(scope, '/bookings', { status, q })}${branchPicker(scope, '/bookings', { status, q })}${seg}<a class="btn btn-sm" href="/bookings/series">${e(lang === 'en' ? 'Series' : 'حجز متكرر')}</a>`,
    body,
  }));
});

/* ---------------------------- historic overlaps -------------------------- */
// Two confirmed bookings for one doctor at the same time, from before the
// database refused them. The page shows both sides and nothing else happens on
// its own: the desk cancels one side, or says the pair was intended and that is
// recorded with a name and a time.
router.get('/conflicts', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const dt = (iso) => (lang === 'en' ? i18n.dateEn(String(iso).slice(0, 10)) : formatDateAr(String(iso).slice(0, 10)));
  const biz = platform.getBusiness(db, scope.businessId);
  const conflicts = booking.conflictSummary(db, scope.businessId);

  const side = (id, name, phone, service, start, end, status, back, pairKey) => `<div class="conflict-side">
      <div class="cf-top"><b>${e(name || '')}</b>${chipOf(status, lang)}</div>
      <div class="cf-facts">
        <span>${e(service || '')}</span><span class="sep">·</span>
        <span dir="ltr">${e(phone || '')}</span>
      </div>
      <div class="cf-time">${e(dt(start))} · <bdi dir="ltr">${e(lang === 'en' ? i18n.timeEn(String(start).slice(11, 16)) : formatTimeAr(String(start).slice(11, 16)))} – ${e(lang === 'en' ? i18n.timeEn(String(end).slice(11, 16)) : formatTimeAr(String(end).slice(11, 16)))}</bdi></div>
      <div class="row-acts">
        <form method="post" action="/bookings/${id}/cancel" onsubmit="return confirm('${T('إلغاء هذا الحجز؟ الموعد يرجع للجدول ويظهر لقائمة الانتظار.', 'Cancel this booking? The time goes back to the diary and onto the waitlist.')}')">
          <input type="hidden" name="back" value="${e(back)}">
          <input type="hidden" name="pair_key" value="${e(pairKey || '')}">
          <button class="btn btn-sm btn-ghost" type="submit">${T('ألغِ هذا الحجز', 'Cancel this booking')}</button>
        </form>
        <a class="btn btn-sm btn-ghost" href="/bookings/${id}">${T('السجل', 'Record')}</a>
      </div>
    </div>`;

  const cards = conflicts.pairs.map((c) => `<section class="card conflict-card">
      <div class="card-h"><h3>${e(c.doctor_name || '')}</h3><span class="sub">${c.ack ? T('اعتُبرت مقصودة', 'Marked as intended') : T('تحتاج قرارًا', 'Needs a decision')}</span></div>
      <div class="card-b">
        <div class="conflict-sides">
          ${side(c.a_id, c.a_patient, c.a_phone, c.a_service, c.a_start, c.a_end, c.a_status, '/bookings/conflicts', c.pair_key)}
          <div class="conflict-vs">↔</div>
          ${side(c.b_id, c.b_patient, c.b_phone, c.b_service, c.b_start, c.b_end, c.b_status, '/bookings/conflicts', c.pair_key)}
        </div>
        ${c.ack
          ? `<div class="cf-ack">${T('اعتبرها مقصودة', 'Marked as intended by')} <b>${e(c.ack.ack_by || '')}</b> ${T('في', 'at')} <bdi dir="ltr">${e(String(c.ack.ack_at || '').slice(0, 16))}</bdi>${c.ack.note ? ' · ' + e(c.ack.note) : ''}</div>`
          : `<form class="conflict-ack" method="post" action="/bookings/conflicts/ack">
              <input type="hidden" name="pair_key" value="${e(c.pair_key)}">
              <input class="in" name="note" required placeholder="${T('سبب اعتبار الحجزين مقصودين (إلزامي)', 'Why both bookings were intended (required)')}" style="max-width:320px">
              <button class="btn btn-sm btn-ghost" type="submit">${T('اعتبرها مقصودة', 'Mark as intended')}</button>
            </form>`}
      </div>
    </section>`).join('');

  const body = `${conflicts.total === 0
      ? `<section class="card"><div class="card-b"><div class="empty"><span class="eic">✓</span><b>${T('ما فيه تعارض في المواعيد', 'No booking conflicts')}</b><p>${T('كل حجوزات الأطباء مرتبة، وما فيه حجزان في نفس الوقت لطبيب واحد.', 'Every doctor\'s bookings are in order, and no two land at the same time for one doctor.')}</p></div></div></section>`
      : `<div class="note-line">${T('هذي حجوزات كانت موجودة قبل ما تصير قاعدة البيانات ترفض التداخل. النظام ما يلغي ولا ينقل شي من عنده: إما تلغي واحد منها، أو تعتبرها مقصودة وتنحفظ باسمك ووقتها.', 'These bookings were in the data before the database started refusing overlaps. Nothing is cancelled or moved on its own: either cancel one of them, or mark the pair as intended and it is saved with your name and the time.')}</div>
         ${cards}`}`;

  res.send(shellFor(req, scope, {
    title: T('تعارض في المواعيد', 'Booking conflicts'),
    subtitle: `${biz.name} · ${conflictCount(conflicts, T)}`,
    body,
  }));
});

router.post('/conflicts/ack', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const out = booking.ackConflict(db, {
    businessId: scope.businessId,
    pairKey: req.body.pair_key,
    by: scope.name || 'الاستقبال',
    note: req.body.note,
  });
  const said = out.ok
    ? T('انحفظ قرارك: الحجزان مقصودان، وباسمك ووقتها والسبب.', 'Your decision is saved: both bookings are intended, with your name, the time and the reason.')
    : out.error === 'note_required' ? T('اكتب سبب اعتبار الحجزين مقصودين قبل الحفظ.', 'Write why the two bookings were intended before saving.')
      : out.error === 'not_found' ? T('ما لقينا هذا التعارض، يمكن انحل من غيره.', 'We could not find this conflict; it may have been settled elsewhere.') : T('ما قدرنا نحفظ القرار.', 'We could not save the decision.');
  return res.redirect('/bookings/conflicts?' + (out.ok ? 'ok' : 'err') + '=' + encodeURIComponent(said));
});

/* --------------------------------- the day ------------------------------ */

router.get('/day', (req, res) => {
  const db = getDb();
  const lang = i18n.langOf(req);
  const L = (text) => i18n.t(lang, text);
  const clock = (hhmm) => (lang === 'en' ? i18n.timeEn(hhmm) : formatTimeAr(hhmm));
  const dayName = (iso) => (lang === 'en' ? i18n.dateEn(iso, true) : formatDateAr(iso));
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const biz = platform.getBusiness(db, scope.businessId);
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today;

  const model = platform.dayView(db, scope.businessId, date);
  const week = platform.weekOf(db, scope.businessId, date);
  const pending = platform.bookingsPending(db, scope.businessId);
  const now = nowParts(biz.timezone || 'Asia/Riyadh');
  const nowOffset = (Number(now.time.slice(0, 2)) * 60 + Number(now.time.slice(3, 5)) - model.startHour * 60) / 60 * 54;

  const strip = `<div class="wkstrip">${week.map((day) => `<a class="wkd${day.isToday ? ' on' : ''}" href="/bookings/day?clinic=${e(String(scope.businessId))}&date=${e(day.date)}">
    <small>${e(lang === 'en' ? i18n.dateEn(day.date, true).split(',')[0] : AR_WEEKDAYS[new Date(day.date + 'T00:00:00Z').getUTCDay()])}</small>
    <b>${e(String(Number(day.date.slice(8, 10))))}</b>
    <span>${day.closed ? e(L('مغلق')) : e(L('{n} حجز').replace('{n}', String(day.count)))}</span>
  </a>`).join('')}</div>`;

  const head = `<div class="tl-head" style="--cols:${Math.max(1, model.columns.length)}">
    <span></span>${model.columns.map((col) => `<span><span class="ava" style="width:22px;height:22px;font-size:10px">${e((col.doctor.name || '؟').replace('د. ', '').charAt(0))}</span>${e(col.doctor.name)}</span>`).join('')}
  </div>`;

  const grid = model.rows.map((row, index) => `<div class="hr" style="grid-column:1;grid-row:${index + 1}">${e(lang === 'en' ? clock(String(model.startHour + index).padStart(2, '0') + ':00') : row.label)}</div>
    ${model.columns.map((col, ci) => `<div class="cellx" style="grid-column:${ci + 2};grid-row:${index + 1}"></div>`).join('')}`).join('');

  const apts = model.columns.map((col, ci) => col.items.map((item) => {
    const top = Math.max(0, (item.offsetMinutes / 60) * 54 + 2);
    const height = Math.max(40, (item.durationMinutes / 60) * 54 - 4);
    const tone = item.status === 'confirmed' ? 'o' : item.status === 'pending' ? 'w' : platform.isCanceled(item.status) ? 'x' : 'a';
    return `<div class="apt ${tone}" style="top:${top}px;height:${height}px;inset-inline-start:calc(54px + ${ci} * ((100% - 54px) / ${Math.max(1, model.columns.length)}) + 4px);inset-inline-end:auto;width:calc((100% - 54px) / ${Math.max(1, model.columns.length)} - 8px)">
      <b>${e(item.patient_name)}</b><span>${e(item.service_name)} · <bdi dir="ltr">${e(clock(item.timeLabel))}</bdi></span></div>`;
  }).join('')).join('');

  const nowLine = date === today && nowOffset >= 0 && nowOffset <= model.rows.length * 54
    ? `<div class="nowline" style="top:${nowOffset}px"></div>` : '';

  const backUrl = req.originalUrl || '/bookings/day';
  const pendingRows = pending.map((b) => `<div class="att-row">
    <div class="att-tx"><b>${e(b.patient_name)} · ${e(b.service_name)}</b><span>${e(dayName(b.start_at.slice(0, 10)))} · ${e(clock(b.start_at.slice(11, 16)))} · ${e(b.doctor_name)}</span></div>
    <div class="row-acts">
      <form method="post" action="/bookings/${b.id}/confirm"><input type="hidden" name="back" value="${e(backUrl)}"><button class="btn btn-sm btn-primary" type="submit">${e(L('تأكيد'))}</button></form>
      <form method="post" action="/bookings/${b.id}/cancel" onsubmit="return confirm('${lang === 'en' ? 'Cancel this booking? The slot goes back to the diary and to the waitlist.' : 'إلغاء الموعد؟ الموعد يرجع للجدول ويظهر لقائمة الانتظار.'}')"><input type="hidden" name="back" value="${e(backUrl)}"><button class="btn btn-sm btn-ghost" type="submit">${e(L('إلغاء'))}</button></form>
    </div>
  </div>`).join('');

  const body = `${strip}
  <div class="row2 side-300" style="flex:1;min-height:0">
    <section class="card fill">
      <div class="card-h" style="padding:0">${head}</div>
      <div style="position:relative;overflow:auto;flex:1;min-height:0">
        <div class="tl" style="--cols:${Math.max(1, model.columns.length)};grid-template-rows:repeat(${model.rows.length},54px)">${grid}</div>
        ${apts}${nowLine}
      </div>
      ${model.columns.length ? '' : `<div class="empty fill"><b>${e(L('ما فيه أطباء مسجّلين'))}</b><p>${e(L('أضف طبيبًا وخدماته ليبدأ البوت يعرض مواعيده.'))}</p></div>`}
    </section>
    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>${e(L('يحتاج تأكيدًا'))}</h3><span class="chip warn">${e(String(pending.length))}</span></div>
        <div class="card-b tight">${pendingRows || `<div class="empty"><b>${e(L('لا شيء بانتظار التأكيد'))}</b><p>${e(L('كل المواعيد مؤكدة. أي حجز جديد معلّق يظهر هنا.'))}</p></div>`}</div>
      </section>
      <section class="card fill">
        <div class="card-h"><h3>${e(L('ملخص اليوم'))}</h3><span class="sub">${e(lang === 'en' ? dayName(model.date) : model.dateLabel)}</span></div>
        <div class="card-b tight">
          <div class="kvl"><span>${e(L('إجمالي الحجوزات'))}</span><b class="num">${e(String(model.summary.total))}</b></div>
          <div class="kvl"><span>${e(L('مؤكدة'))}</span><b class="num">${e(String(model.summary.confirmed))}</b></div>
          <div class="kvl"><span>${e(L('معلّقة'))}</span><b class="num">${e(String(model.summary.pending))}</b></div>
          <div class="kvl"><span>${e(L('ملغاة'))}</span><b class="num">${e(String(model.summary.cancelled))}</b></div>
          <div class="kvl"><span>${e(L('أول موعد'))}</span><b class="num">${e(model.summary.first ? clock(model.summary.first) : '—')}</b></div>
          <div class="kvl"><span>${e(L('الإيراد المتوقع'))}</span><b class="num">${e(lang === 'en' ? String(model.summary.value) + ' ' + (biz.currency || 'SAR') : platform.money(model.summary.value, biz.currency))}</b></div>
        </div>
      </section>
    </div>
  </div>`;

  res.send(shellFor(req, scope, {
    title: L('الحجوزات · عرض اليوم'),
    subtitle: lang === 'en' ? `${dayName(model.date)} · ${biz.name}` : `${model.dateLabel} · ${biz.name}`,
    actions: `${clinicPicker(scope, '/bookings/day', { date })}<div class="seg"><a href="/bookings?clinic=${e(String(scope.businessId))}">${e(L('قائمة'))}</a><b class="on">${e(L('يوم'))}</b></div>`,
    body,
  }));
});

/* ------------------------------- mutations ------------------------------ */

/* --------------------------- one booking's record ------------------------ */
// Everything that happened to one appointment, in the order it happened, with
// the name of whoever did it. The lines are written by the code that makes the
// change, so this page cannot disagree with the data.
// A booking that came from a series shows its other visits, so the desk can see
// the whole plan and cancel it in one action instead of six.
function seriesCard(db, row, lang) {
  if (!row || !row.series_id) return '';
  const en = lang === 'en';
  const T = (ar, text) => (en ? text : ar);
  const visits = booking.seriesOf(db, row.business_id, row.series_id);
  if (visits.length < 2) return '';
  const open = visits.filter((v) => ['confirmed', 'pending'].includes(v.status));
  const rows = visits.map((v) => `<tr>
    <td>${e((en ? i18n.dateEn(String(v.start_at).slice(0, 10)) : formatDateAr(String(v.start_at).slice(0, 10))).replace(/ /g, '\u00a0'))} · <span class="mono" dir="ltr">${e(en ? i18n.timeEn(String(v.start_at).slice(11, 16)) : formatTimeAr(String(v.start_at).slice(11, 16)))}</span></td>
    <td>${v.status === 'cancelled' ? `<span class="chip err">${T('ملغي', 'Cancelled')}</span>` : v.status === 'pending' ? `<span class="chip warn">${T('معلّق', 'Pending')}</span>` : `<span class="chip ok">${T('مؤكد', 'Confirmed')}</span>`}</td>
    <td><a href="/bookings/${e(String(v.id))}">${T('فتح', 'Open')}</a></td>
  </tr>`).join('');
  return `<section class="card" style="margin-top:var(--s5)">
    <div class="card-h"><h3>${T('سلسلة مواعيد', 'Series')}</h3><span class="sub">${e(String(visits.length))} ${T('زيارة', visits.length === 1 ? 'visit' : 'visits')} · ${e(String(open.length))} ${T('لسه قايمة', 'still open')}</span></div>
    <div class="card-b"><div class="table-wrap"><table class="table">
      <thead><tr><th>${T('الموعد', 'Appointment')}</th><th>${T('الحالة', 'Status')}</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div></div>
    ${open.length > 1 ? `<div class="card-f"><form method="post" action="/bookings/series/${e(String(row.series_id))}/cancel" class="inline-form">
      <input type="hidden" name="back" value="/bookings/${e(String(row.id))}">
      <button class="btn btn-sm btn-danger" type="submit">${T('إلغاء السلسلة', 'Cancel the series')} (${e(String(open.length))} ${T('زيارة', open.length === 1 ? 'visit' : 'visits')})</button>
    </form></div>` : ''}
  </section>`;
}

/* ------------------------- a repeating appointment ----------------------- */

// The desk books a series here: the same slot every N days for a set number of
// visits. It writes through booking.createSeries, so a date the clinic cannot
// take comes back named instead of disappearing.
function seriesForm(db, scope, lang) {
  const en = lang === 'en';
  const T = (ar, text) => (en ? text : ar);
  const today = nowParts(scope.business ? scope.business.timezone : null).date;
  const doctors = db.prepare('SELECT id, name FROM doctors WHERE business_id = ? AND active = 1 ORDER BY name').all(scope.businessId);
  const services = db.prepare('SELECT id, name, duration_minutes FROM services WHERE business_id = ? ORDER BY sort, id').all(scope.businessId);
  if (!doctors.length || !services.length) {
    return `<section class="card"><div class="card-b"><div class="empty"><b>${T('محتاج طبيب وخدمة أول', 'A doctor and a service come first')}</b>
      <p>${T('الحجز المتكرر بيحتاج طبيب شغّال وخدمة مسجلة. أضفهم من ', 'A repeating booking needs an active doctor and a saved service. Add them from ')}<a href="/clinic/hours">${T('ساعات العمل والخدمات', 'Hours and services')}</a>.</p></div></div></section>`;
  }
  return `<section class="card">
    <div class="card-h"><h3>${T('سلسلة مواعيد', 'Series')}</h3><span class="sub">${T('نفس الوقت، كل عدد أيام', 'The same time, every N days')}</span></div>
    <div class="card-b"><form method="post" action="/bookings/series" class="form-grid">
      ${field(T('الطبيب', 'Doctor'), `<select class="in" name="doctor_id" required>${doctors.map((d) => `<option value="${d.id}">${e(d.name)}</option>`).join('')}</select>`)}
      ${field(T('الخدمة', 'Service'), `<select class="in" name="service_id" required>${services.map((s) => `<option value="${s.id}">${e(s.name)} · \u2066${Number(s.duration_minutes)} ${T('دقيقة', 'min')}\u2069</option>`).join('')}</select>`)}
      ${field(T('اسم المريض', 'Patient name'), '<input class="in" name="patient_name" required maxlength="80">')}
      ${field(T('جوال المريض', 'Patient mobile'), '<input class="in" name="patient_phone" dir="ltr" inputmode="tel" required>')}
      <div class="fld"><label>${T('أول موعد', 'First appointment')}</label>${dateAr('date', today, lang)}</div>
      <div class="fld"><label>${T('الوقت', 'Time')}</label>${timeAr('time', '09:00', lang)}</div>
      ${field(T('كل كم يوم', 'Every how many days'), '<input class="in" type="number" name="every" min="1" max="120" value="14" required>')}
      ${field(T('عدد الزيارات', 'Number of visits'), '<input class="in" type="number" name="count" min="1" max="24" value="4" required>')}
      <div class="btn-row"><button class="btn" type="submit">${T('احجز السلسلة', 'Book the series')}</button></div>
    </form></div>
    <div class="card-f">${T('لو يوم واحد مشغول، الزيارة دي بس ما بتتحجز، والباقي بيتحجز ويقولك أنهي يوم اللي ما مشي.', 'If one day is full, only that visit is skipped: the rest are booked, and the day that did not work is named.')}</div>
  </section>`;
}

router.get('/series', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  res.send(shellFor(req, scope, {
    title: lang === 'en' ? 'Repeating booking' : 'حجز متكرر',
    subtitle: scope.business ? scope.business.name : '',
    actions: `<a class="btn btn-sm btn-ghost" href="/bookings">${lang === 'en' ? 'Back' : 'رجوع'}</a>`,
    body: seriesForm(db, scope, lang),
  }));
});

router.post('/series', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const back = '/bookings/series';
  const fail = (message) => res.redirect(back + '?err=' + encodeURIComponent(message));
  const doctor = Number(req.body.doctor_id);
  const service = Number(req.body.service_id);
  if (!doctor || !service) return fail(T('اختر الطبيب والخدمة.', 'Choose the doctor and the service.'));
  if (!String(req.body.patient_name || '').trim()) return fail(T('اسم المريض مطلوب.', 'The patient name is required.'));
  if (!String(req.body.patient_phone || '').trim()) return fail(T('جوال المريض مطلوب.', "The patient's mobile is required."));
  const out = booking.createSeries(db, {
    businessId: scope.businessId,
    doctorId: doctor,
    serviceId: service,
    patientName: String(req.body.patient_name).trim(),
    patientPhone: String(req.body.patient_phone).trim(),
    date: String(req.body.date || ''),
    time: String(req.body.time || ''),
    everyDays: Number(req.body.every) || 14,
    count: Number(req.body.count) || 1,
    source: 'staff',
  });
  if (!out.ok) return fail(T('ما اتحجز ولا زيارة. جرّب وقت تاني أو راجع ساعات الطبيب.', 'No visit was booked. Try another time or check the doctor hours.'));
  const bits = [T('اتحجز ', 'Booked ') + out.created.length + T(' زيارة', out.created.length === 1 ? ' visit' : ' visits')];
  if (out.skipped.length) {
    bits.push(T('وما اتحجزش ', 'and not booked: ') + out.skipped.length + ': ' + out.skipped.map((row) => row.date + ' (' + row.error + ')').join(T('، ', ', ')));
  }
  return res.redirect('/bookings?ok=' + encodeURIComponent(bits.join(' · ')));
});

router.post('/series/:seriesId/cancel', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const seriesId = String(req.params.seriesId || '');
  const back = String(req.body.back || '/bookings');
  const out = booking.cancelSeries(db, scope.businessId, seriesId, { by: scope.name || 'الاستقبال' });
  const sep = back.includes('?') ? '&' : '?';
  const message = out.count
    ? (lang === 'en' ? 'Cancelled ' + out.count + (out.count === 1 ? ' visit' : ' visits') + ' from the series.' : 'اتلغت ' + out.count + ' زيارة من السلسلة.')
    : (lang === 'en' ? 'There are no visits left to cancel in this series.' : 'ما فيه زيارات قابلة للإلغاء في السلسلة دي.');
  res.redirect(back + sep + (out.count ? 'ok=' : 'err=') + encodeURIComponent(message));
});

/* ------------------------------------------ a booking taken at the desk -- */

// The receptionist's own booking: the patient is on the phone or standing at
// the desk, so a person is making the promise and the booking is confirmed, not
// the hold the bot creates after hours. The times offered come from the same
// slot table the bot reads, so the two can never disagree about what is free.

const NEW_FAIL = {
  service_not_found: 'الخدمة ما عادتش متاحة. اختر خدمة تانية.',
  doctor_not_found: 'الطبيب ما عادش متاح. اختر طبيب تاني.',
  slot_unavailable: 'هذا الوقت انحجز أو خرج من الدوام. اعرض المواعيد مرة ثانية.',
};

router.get('/new', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const biz = platform.getBusiness(db, scope.businessId);
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const clock = (hhmm) => (lang === 'en' ? i18n.timeEn(hhmm) : formatTimeAr(hhmm));
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  const services = db.prepare('SELECT id, name, price, duration_minutes FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(scope.businessId);
  const doctors = db.prepare('SELECT id, name FROM doctors WHERE business_id = ? AND active = 1 ORDER BY name').all(scope.businessId);
  const serviceId = Number(req.query.service_id) || (services[0] ? services[0].id : 0);
  const doctorId = Number(req.query.doctor_id) || (doctors[0] ? doctors[0].id : 0);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today;
  const service = services.find((row) => row.id === serviceId);
  const shown = req.query.shown === '1';
  const channel = db.prepare("SELECT status FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(scope.businessId);
  const waReady = Boolean(channel && channel.status === 'connected');
  const slots = shown && service && doctorId
    ? booking.getSlots(db, { businessId: scope.businessId, doctorId, date, durationMinutes: service.duration_minutes })
    : [];

  const slotBlock = !shown
    ? `<p class="muted">${T('اكتب اسم المريض وجواله، اختر الخدمة والطبيب واليوم، واضغط «اعرض المواعيد المتاحة».', 'Enter the patient name and mobile, pick the service, doctor and day, then press "Show available times".')}</p>`
    : slots.length
      ? `<div class="slotgrid">${slots.map((slot) => `<button class="btn btn-sm" type="submit" name="time" value="${e(slot.time)}"><bdi dir="ltr">${e(clock(slot.time))}</bdi></button>`).join('')}</div>
         <p class="muted tiny">${T('اضغط الوقت اللي المريض اختاره، والحجز يتثبت على طول.', 'Tap the time the patient chose and the booking is saved straight away.')}</p>`
      : `<p class="chip warn" style="display:inline-block">${T('ما فيه مواعيد متاحة في هذا اليوم لهذا الطبيب. جرّب يومًا ثانيًا أو طبيبًا ثانيًا.', 'No free times for this doctor on that day. Try another day or another doctor.')}</p>`;

  res.send(shellFor(req, scope, {
    title: T('حجز جديد', 'New booking'),
    subtitle: T('حجز من الاستقبال: المريض على التليفون أو عند المكتب', 'Booked at the desk: the patient is on the phone or at the counter'),
    body: `${card({
      title: T('بيانات الحجز', 'Booking details'),
      desc: T('المواعيد المتاحة بتتقرأ من دوام الطبيب وحجوزاته الحقيقية.', "Free times come from the doctor's working hours and real bookings."),
      body: `<form class="form" method="post" action="/bookings/new">
        <input type="hidden" name="shown" value="1">
        <div class="form-grid">
          ${field(T('اسم المريض', 'Patient name'), `<input class="input" name="patient_name" required maxlength="120" value="${e(req.query.patient_name || '')}" placeholder="${T('سعد الحربي', 'Saad Alharbi')}">`)}
          ${field(T('جوال المريض', 'Patient mobile'), `<input class="input input-ltr" name="patient_phone" required maxlength="20" inputmode="tel" dir="ltr" value="${e(req.query.patient_phone || '')}" placeholder="+966 55 612 3480">`)}
          ${field(T('الخدمة', 'Service'), `<select class="input" name="service_id">${services.map((row) => `<option value="${row.id}"${row.id === serviceId ? ' selected' : ''}>${e(row.name)}${row.price ? ' · ' + '\u2066' + e(moneyLib.fmt(row.price, biz.currency, lang)) + '\u2069' : ''}</option>`).join('')}</select>`)}
          ${field(T('الطبيب', 'Doctor'), `<select class="input" name="doctor_id">${doctors.map((row) => `<option value="${row.id}"${row.id === doctorId ? ' selected' : ''}>${e(row.name)}</option>`).join('')}</select>`)}
          ${field(T('اليوم', 'Day'), dateAr('date', date, lang))}
        </div>
        <div style="margin-top:10px">
          ${field(T('ملاحظات على الحجز (اختياري)', 'Notes on the booking (optional)'), `<textarea class="input" name="notes" rows="2" maxlength="400" placeholder="${T('مثال: بتيجي معاها مرافقة', 'For example: she comes with a companion')}">${e(req.query.notes || '')}</textarea>`)}
          ${waReady ? `<label class="check" style="margin-top:8px"><input type="checkbox" name="notify" value="1" checked><span>${T('ابعت تأكيد الحجز للمريض على الواتساب', 'Send the patient the booking confirmation on WhatsApp')}</span></label>
            <p class="muted tiny">${T('الرسالة بتروح لو المريض راسل العيادة على الواتساب في آخر 24 ساعة، وإلا واتساب بيرفضها وإحنا بنقولها لك بصراحة.', 'The message only goes through if the patient wrote to the clinic on WhatsApp in the last 24 hours. Otherwise WhatsApp refuses it, and we tell you plainly.')}</p>`
            : `<p class="muted tiny">${T('قناة واتساب العيادة مش متصلة، فما فيه تأكيد بيتبعت للمريض من هنا.', 'The clinic WhatsApp channel is not connected, so no confirmation is sent to the patient from here.')}</p>`}
        </div>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px">
          <button class="btn btn-ghost" type="submit" formmethod="get" formaction="/bookings/new">${T('اعرض المواعيد المتاحة', 'Show available times')}</button>
        </div>
        <div style="margin-top:14px">${slotBlock}</div>
      </form>`,
    })}`,
  }));
});

router.post('/new', async (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const body = req.body || {};
  const patientName = String(body.patient_name || '').trim();
  const patientPhone = String(body.patient_phone || '').trim();
  const time = String(body.time || '').trim();
  const date = String(body.date || '').trim();
  const serviceId = Number(body.service_id);
  const doctorId = Number(body.doctor_id);
  const back = '/bookings/new?' + new URLSearchParams({
    service_id: String(serviceId || ''),
    doctor_id: String(doctorId || ''),
    date,
    patient_name: patientName,
    patient_phone: patientPhone,
    shown: '1',
  }).toString();
  const fail = (message) => res.redirect(back + '&err=' + encodeURIComponent(message));

  if (!patientName) return fail(T('اسم المريض مطلوب.', 'The patient name is required.'));
  if (patientPhone.replace(/\D/g, '').length < 9) return fail(T('جوال المريض ناقص.', "The patient's mobile number is incomplete."));
  if (!serviceId || !doctorId) return fail(T('اختر الخدمة والطبيب.', 'Choose the service and the doctor.'));
  if (!time) return fail(T('اختر وقت من المواعيد المتاحة.', 'Choose one of the available times.'));

  const out = booking.createBooking(db, {
    businessId: scope.businessId,
    doctorId,
    serviceId,
    patientName,
    patientPhone,
    date,
    time,
    source: 'staff',
    notes: String(body.notes || '').trim().slice(0, 400) || null,
    actorName: req.session.staffName || 'الاستقبال',
  });
  if (!out.ok) return fail(NEW_FAIL[out.error] || T('ما اتحجزش. جرّب وقت تاني.', 'The booking did not go through. Try another time.'));

  const when = lang === 'en'
    ? i18n.dateEn(date, false) + ' ' + i18n.timeEn(time)
    : formatDateAr(date) + ' ' + formatTimeAr(time);
  const bits = [T('اتحجز ', 'Booked ') + patientName + ' · ' + when + ' · ' + T('رقم الحجز ', 'booking number ') + out.booking.id];
  if (body.notify) {
    // The booking stands either way; the message is the second thing. WhatsApp
    // only carries a message to a patient who wrote in the last 24 hours, and
    // when it refuses, the desk is told plainly instead of assuming it landed.
    const sent = await booking.tellPatient(db, out.booking, booking.confirmMessage(db, out.booking));
    bits.push(sent && sent.ok
      ? T('والتأكيد اتبعت على الواتساب', 'and the confirmation went out on WhatsApp')
      : T('والتأكيد ما اتبعتش على الواتساب (', 'but the confirmation did not go out on WhatsApp (') + (sent && sent.error === 'outside_window'
        ? T('المحادثة مقفولة، المريض ما راسلناش في آخر 24 ساعة', 'the chat window is closed, the patient has not written in the last 24 hours')
        : T('قناة الواتساب رفضت الإرسال', 'the WhatsApp channel refused the send')) + ')');
  }
  return res.redirect('/bookings?ok=' + encodeURIComponent(bits.join(' · ')));
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.redirect('/bookings');
  const row = db.prepare(
    `SELECT bk.*, s.name AS service_name, s.price AS price, d.name AS doctor_name
       FROM bookings bk
       LEFT JOIN services s ON s.id = bk.service_id
       LEFT JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.id = ?`
  ).get(id);
  // Another clinic's booking is not "not found": it is simply not this person's
  // to look at, and the answer says the same thing either way.
  if (!row || row.business_id !== scope.businessId) {
    return res.redirect('/bookings?err=' + encodeURIComponent('ما فيه حجز بهذا الرقم في عيادتك.'));
  }
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const biz = platform.getBusiness(db, scope.businessId) || {};
  const events = booking.eventsFor(db, row.business_id, row.id, 200);
  const back = String(req.query.back || '/bookings');
  res.send(shellFor(req, scope, {
    title: T('سجل الحجز', 'Booking history'),
    subtitle: `${row.patient_name || ''} · ${biz.name || ''}`,
    actions: `${row.status === 'confirmed'
      ? `<form method="post" action="/bookings/${e(String(row.id))}/no-show" class="inline-form">
          <input type="hidden" name="back" value="${e('/bookings/' + row.id + '?back=' + back)}">
          <button class="btn btn-sm btn-ghost" type="submit">${T('لم يحضر', 'No-show')}</button>
        </form>`
      : ''}<a class="btn btn-sm btn-ghost" href="${e(back)}">${T('رجوع', 'Back')}</a>`,
    body: timeline.page({ row, biz, events, manageLink: manage.link(db, row), lang }) + seriesCard(db, row, lang),
  }));
});

router.post('/:id/confirm', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  const back = String(req.body.back || '/bookings');
  const backTo = (key, message) => res.redirect(back + (back.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(message));
  if (!row) return backTo('err', T('ما فيه حجز بهذا الرقم.', 'No booking with that number.'));
  if (scope.businessId && row.business_id !== scope.businessId) {
    return backTo('err', T('هذا الحجز ليس لعيادتك.', 'That booking is not at your clinic.'));
  }

  const out = await booking.confirmBooking(db, {
    id,
    businessId: scope.businessId,
    staffName: scope.name,
    staffId: scope.staffId,
  });
  if (!out.ok) {
    const why = out.error === 'closed' ? T('هذا الحجز ملغى أو انتهى، ما ينفع تأكيده.', 'This booking is cancelled or finished, so it cannot be confirmed.')
      : out.error === 'outside_hours' ? T('وقت الحجز صار خارج ساعات دوام الطبيب. انقله لوقت متاح قبل التأكيد.', "The time is now outside the doctor's working hours. Move it to a free time before confirming.")
      : out.error === 'day_off' ? T('هذا اليوم صار إجازة للطبيب. انقل الحجز قبل التأكيد.', 'That day is now a day off for the doctor. Move the booking before confirming.')
      : out.error === 'doctor_inactive' ? T('الطبيب موقوف، فما ينفع تأكيد حجوزاته.', 'The doctor is paused, so their bookings cannot be confirmed.')
      : T('ما قدرنا نأكد الحجز.', 'We could not confirm the booking.');
    return backTo('err', why);
  }
  // The appointment is confirmed at this point whatever the message did. What
  // the shift needs to know is whether the patient heard about it.
  let said = out.wasHeld ? T('تم تأكيد الحجز.', 'Booking confirmed.') : T('الحجز مؤكد أصلًا.', 'The booking was already confirmed.');
  if (out.sent.ok) said += T(' ووصل المريض التأكيد على الواتساب.', ' The patient got the confirmation on WhatsApp.');
  else if (out.sent.error === 'outside_window') said += T(' لكن ما وصل المريض تأكيد: آخر رسالة منه قبل أكثر من 24 ساعة، ويحتاج قالب واتساب معتمد.', ' But the patient got no confirmation: their last message was over 24 hours ago, so an approved WhatsApp template is needed.');
  else if (out.sent.error === 'not_connected') said += T(' لكن ما وصل المريض تأكيد: قناة الواتساب مو مربوطة.', ' But the patient got no confirmation: the WhatsApp channel is not connected.');
  else said += T(' لكن ما قدرنا نرسل التأكيد للمريض.', ' But we could not send the patient the confirmation.');
  return backTo('ok', said);
});

// Letting a hold go is a decision, not an expiry: the reason is required, the
// person who made it is recorded, the patient is told, and the slot goes back.
router.post('/:id/notice', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  const back = String(req.body.back || '/bookings');
  const backTo = (key, message) => res.redirect(back + (back.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(message));
  if (!row) return backTo('err', T('ما فيه حجز بهذا الرقم.', 'No booking with that number.'));
  if (scope.businessId && row.business_id !== scope.businessId) return backTo('err', T('هذا الحجز ليس لعيادتك.', 'That booking is not at your clinic.'));
  const out = await booking.sendHoldNotice(db, { businessId: row.business_id, bookingId: id, by: scope.name || 'الاستقبال' });
  if (!out.ok) {
    if (out.error === 'not_pending') return backTo('err', T('هذا الحجز ما هو معلّق، ما ينفع نرسل له تنبيه.', 'This booking is not held, so there is no notice to send.'));
    if (out.error === 'not_found' || out.error === 'not_yours') return backTo('err', T('ما فيه حجز بهذا الرقم.', 'No booking with that number.'));
    return backTo('err', T(`ما وصل التنبيه للمريض (محاولة ${out.attempts} من ${booking.NOTICE_MAX_ATTEMPTS}). تحقق من الرقم أو راسله من المحادثة.`, `The patient did not get the notice (attempt ${out.attempts} of ${booking.NOTICE_MAX_ATTEMPTS}). Check the number or message them from the conversation.`));
  }
  return backTo('ok', out.already ? T('المريض وصله خبر الحجز من قبل.', 'The patient already got word of the booking.') : T('وصل المريض تنبيه الحجز.', 'The patient got the booking notice.'));
});

router.post('/:id/release', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  const back = String(req.body.back || '/bookings');
  const backTo = (key, message) => res.redirect(back + (back.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(message));
  if (!row) return backTo('err', T('ما فيه حجز بهذا الرقم.', 'No booking with that number.'));
  if (scope.businessId && row.business_id !== scope.businessId) {
    return backTo('err', T('هذا الحجز ليس لعيادتك.', 'That booking is not at your clinic.'));
  }
  const out = await booking.releaseHold(db, {
    businessId: row.business_id,
    bookingId: id,
    reason: req.body.reason,
    by: scope.name || 'الاستقبال',
    staffId: scope.staffId,
  });
  if (!out.ok) {
    const why = out.error === 'reason_required' ? T('اختر سبب التحرير قبل ما تحرر الحجز.', 'Choose the reason before releasing the booking.')
      : out.error === 'not_pending' ? T('هذا الحجز ما هو معلّق، ما ينفع تحريره.', 'This booking is not held, so it cannot be released.')
      : T('ما قدرنا نحرر الحجز.', 'We could not release the booking.');
    return backTo('err', why);
  }
  const offers = out.recovery && out.recovery.ok && Array.isArray(out.recovery.offers) ? out.recovery.offers.length : 0;
  if (offers) {
    try {
      await waitlist.deliver(db, out.recovery.offers);
    } catch (err) {
      console.error('[waitlist] delivery failed:', err.message);
    }
  }
  let said = T('تم تحرير الحجز، وانحفظ السبب والجهة.', 'Booking released, with the reason and who made the call saved.');
  said += out.sent && out.sent.ok ? T(' ووصل المريض خبر التحرير.', ' The patient got word of the release.') : T(' لكن ما وصل المريض خبر التحرير، راجعه من المحادثة.', ' But the patient did not get word of the release, so check the conversation.');
  if (offers) said += lang === 'en' ? ` The time was offered to ${offers === 1 ? 'one patient' : offers + ' patients'} on the waitlist.` : ` والموعد انعرض على ${offers === 1 ? 'مريض' : offers + ' مرضى'} من قائمة الانتظار.`;
  return backTo('ok', said);
});

// Cancelling from the row: the slot goes to the waitlist, and the shift is told
// whether anyone was actually offered it.
router.post('/:id/cancel', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  const back = String(req.body.back || '/bookings');
  const backTo = (key, message) => res.redirect(back + (back.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(message));
  if (!row) return backTo('err', T('ما فيه حجز بهذا الرقم.', 'No booking with that number.'));
  if (scope.businessId && row.business_id !== scope.businessId) {
    return backTo('err', T('هذا الحجز ليس لعيادتك.', 'That booking is not at your clinic.'));
  }

  const out = booking.cancelBooking(db, id, row.business_id, {
    actorStaffId: scope.staffId,
    by: scope.name || 'الاستقبال',
    pairKey: req.body.pair_key || null,
    reason: req.body.reason || null,
  });
  if (!out.ok) {
    const why = out.error === 'not_found' ? T('ما فيه حجز بهذا الرقم.', 'No booking with that number.') : T('هذا الحجز ملغى أصلًا، ما ينفع إلغاؤه.', 'This booking is already cancelled, so it cannot be cancelled again.');
    return backTo('err', why);
  }
  const offers = out.recovery && out.recovery.ok && Array.isArray(out.recovery.offers)
    ? out.recovery.offers.length
    : 0;
  // An offer that only lives in the database is a slot nobody hears about.
  if (offers) {
    try {
      await waitlist.deliver(db, out.recovery.offers);
    } catch (err) {
      console.error('[waitlist] delivery failed:', err.message);
    }
  }
  let said = T('تم إلغاء الحجز.', 'Booking cancelled.');
  if (offers) said += lang === 'en' ? ` The time was offered to ${offers === 1 ? 'one patient' : offers + ' patients'} on the waitlist.` : ` الموعد انعرض على ${offers === 1 ? 'مريض' : offers + ' مرضى'} من قائمة الانتظار.`;
  else if (out.recovery && out.recovery.ok) said += T(' الموعد رجع للجدول، وما فيه أحد في قائمة الانتظار يناسبه.', ' The time went back to the diary, and nobody on the waitlist fits it.');
  else said += T(' الموعد رجع للجدول.', ' The time went back to the diary.');
  return backTo('ok', said);
});

// A no-show is a fact the desk knows and the system cannot guess. Marking it
// leaves a line on the timeline and hands the visit to the rebook automation,
// which sends the offer once.
router.post('/:id/no-show', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  const back = String(req.body.back || '/bookings/' + id);
  const backTo = (key, message) => res.redirect(back + (back.includes('?') ? '&' : '?') + key + '=' + encodeURIComponent(message));
  if (!row) return backTo('err', T('ما فيه حجز بهذا الرقم.', 'No booking with that number.'));
  if (scope.businessId && row.business_id !== scope.businessId) return backTo('err', T('هذا الحجز ليس لعيادتك.', 'That booking is not at your clinic.'));
  if (row.status !== 'confirmed') return backTo('err', T('ما ينفع نعلّم «لم يحضر» إلا على حجز مؤكد.', 'A no-show can only be marked on a confirmed booking.'));
  db.prepare("UPDATE bookings SET status = 'no_show' WHERE id = ?").run(id);
  booking.logEvent(db, {
    businessId: row.business_id,
    bookingId: id,
    kind: 'no_show',
    actor: scope.name || 'الاستقبال',
    actorKind: 'person',
    detail: 'الموعد كان ' + row.start_at,
  });
  return backTo('ok', T('سجّلنا إن المريض ما حضر. لو أتمتة «لم يحضر» شغالة، تنرسل له رسالة إعادة حجز.', 'We recorded the no-show. If the no-show automation is on, the patient gets a rebooking message.'));
});

module.exports = router;
