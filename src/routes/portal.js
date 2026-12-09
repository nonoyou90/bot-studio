'use strict';
const express = require('express');
const { getDb } = require('../store');
const { e, shell, authShell, card, stat, badge, field, input, textarea, select, checkbox, timeAr, table, flash, navLink, ICON, dateAr } = require('../views/layout');
const { AR_WEEKDAYS, formatDateAr, formatTimeAr, nowParts } = require('../lib/time');

const i18n = require('../lib/i18n');
const security = require('../lib/security');
const bookingLib = require('../lib/booking');

const router = express.Router();

const CUR = { SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال' };

function digits(v) { return String(v || '').replace(/\D/g, ''); }

function samePhone(a, b) {
  const x = digits(a);
  const y = digits(b);
  if (!x || !y) return false;
  const tail = (s) => s.slice(-9);
  return x === y || tail(x) === tail(y);
}

function requirePortal(req, res, next) {
  if (req.session && req.session.portalBusinessId) return next();
  res.redirect('/portal/login');
}

function portalNav(slug, active, T = (x) => x) {
  return [
    navLink('/portal', T('لوحتي'), active === 'home', ICON.grid),
    navLink('/chat?b=' + encodeURIComponent(slug || ''), T('تجربة البوت'), false, ICON.chat),
  ].join('');
}

const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function hoursOf(db, doctorId) {
  return db.prepare('SELECT * FROM doctor_hours WHERE doctor_id = ? ORDER BY weekday').all(doctorId);
}

function hoursEditor(hours, T = (x) => x, lang) {
  const en = lang === 'en';
  const rows = [];
  for (let wd = 0; wd < 7; wd++) {
    const ranges = hours.filter((h) => h.weekday === wd);
    const a = ranges[0] || { start_time: '09:00', end_time: '17:00' };
    const b = ranges[1] || { start_time: '', end_time: '' };
    rows.push(`<div class="hours-row">
      <label class="check"><input type="checkbox" name="on_${wd}" value="1"${ranges.length ? ' checked' : ''}><span class="day">${e(lang === 'en' ? EN_DAYS[wd] : AR_WEEKDAYS[wd])}</span></label>
      ${timeAr('start_' + wd, a.start_time, lang)}
      ${timeAr('end_' + wd, a.end_time, lang)}
      ${en && !b.start_time
        ? ''
        : timeAr('start2_' + wd, b.start_time, lang) + timeAr('end2_' + wd, b.end_time, lang)}
    </div>`);
  }
  return `<div class="hours-grid">
    <div class="hours-row hours-head"><span></span><span>${e(T('من'))}</span><span>${e(T('إلى'))}</span>${en ? '' : `<span>${e(T('فترة ثانية من'))}</span><span>${e(T('إلى'))}</span>`}</div>
    ${rows.join('')}</div>`;
}

router.get('/login', (req, res) => {
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);
  const serial = req.query.serial || '';
  res.send(authShell({
    lang,
    demo: true,
    title: T('بوابة العيادة'),
    subtitle: T('ادخل بالرقم التسلسلي ورقم جوال العيادة'),
    body: `<form class="auth-form" method="post" action="/portal/login">
      ${field(T('الرقم التسلسلي'), input('serial', serial, { required: true, placeholder: 'BS-123456' }))}
      ${field(T('رقم جوال العيادة'), input('phone', '', { required: true, placeholder: '0551234567' }))}
      <button class="btn" type="submit">${e(T('دخول'))}</button>
      <div class="hint-box">${e(T('الرقم التسلسلي يوصلك من مزوّد المنصة بعد إعداد العيادة. ما تحتاج تدفع شي عشان تجرب.'))}</div>
    </form>`,
    aside: {
      headline: T('عيادتك على الواتساب، وأنت تتحكم في كل رسالة تطلع.'),
      lead: T('عدّل الخدمات والأسعار والدوام، وشوف الحجوزات والإيراد المتوقع من شاشة واحدة.'),
      version: T('بوابة العيادة'),
      quote: {
        text: T('هذا الرابط يخص مريضًا واحدًا: يعدّل موعده أو يلغيه، وما يشوف بيانات غيره.'),
      },
    },
  }));
});

const loginLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 20 });

router.post('/login', loginLimit, (req, res) => {
  const db = getDb();
  const serial = String(req.body.serial || '').trim().toUpperCase();
  const biz = db.prepare('SELECT * FROM businesses WHERE UPPER(serial) = ?').get(serial);
  if (!biz || !(samePhone(req.body.phone, biz.phone) || samePhone(req.body.phone, biz.whatsapp))) {
    return res.redirect('/portal/login?err=' + encodeURIComponent(i18n.t(i18n.langOf(req), 'الرقم التسلسلي أو الجوال غير مطابق')));
  }
  req.session.portalBusinessId = biz.id;
  res.redirect('/portal');
});

router.post('/logout', (req, res) => {
  req.session.portalBusinessId = null;
  res.redirect('/portal/login');
});

router.use(requirePortal);

router.get('/', (req, res) => {
  const db = getDb();
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);
  const when = (iso) => (lang === 'en' ? i18n.dateEn(iso, false) : formatDateAr(iso));
  const clock = (hhmm) => (lang === 'en' ? i18n.timeEn(hhmm) : formatTimeAr(hhmm));
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.session.portalBusinessId);
  if (!biz) return res.redirect('/portal/login');
  const now = nowParts(biz.timezone);
  const services = db.prepare('SELECT * FROM services WHERE business_id = ? ORDER BY sort, id').all(biz.id);
  const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(biz.id);
  const staff = db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? ORDER BY id').all(biz.id);
  const daysOff = db.prepare(
    `SELECT o.*, d.name AS doctor_name FROM days_off o LEFT JOIN doctors d ON d.id = o.doctor_id
      WHERE o.business_id = ? AND o.date >= ? ORDER BY o.date LIMIT 20`
  ).all(biz.id, now.date);
  const bookings = db.prepare(
    `SELECT b.*, s.name AS service_name, s.price AS service_price, d.name AS doctor_name
       FROM bookings b JOIN services s ON s.id = b.service_id JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? ORDER BY b.start_at DESC LIMIT 40`
  ).all(biz.id);

  const todayCount = bookings.filter((b) => b.start_at.slice(0, 10) === now.date && b.status === 'confirmed').length;
  const upcoming = bookings.filter((b) => b.status === 'confirmed' && b.start_at >= `${now.date} ${now.time}`);
  const expected = upcoming.reduce((sum, b) => sum + Number(b.service_price || 0), 0);

  const serviceForms = services.map((s) => `<form id="psvc-${s.id}" method="post" action="/portal/services/${s.id}"></form>`).join('');
  const servicesBody = `${serviceForms}
    ${table([T('الخدمة'), T('السعر'), T('المدة (دقيقة)'), T('الحالة'), ''], services.map((s) => `<tr>
      <td><input class="input" form="psvc-${s.id}" name="name" value="${e(s.name)}" style="min-width:170px"></td>
      <td><input class="input" form="psvc-${s.id}" name="price" type="number" step="0.01" min="0" value="${e(s.price)}" style="width:100px"></td>
      <td><input class="input" form="psvc-${s.id}" name="duration_minutes" type="number" min="5" step="5" value="${e(s.duration_minutes)}" style="width:90px"></td>
      <td><label class="check"><input form="psvc-${s.id}" type="checkbox" name="active" value="1"${s.active ? ' checked' : ''}><span>${e(T('مفعّلة'))}</span></label></td>
      <td><button class="btn btn-sm" form="psvc-${s.id}" type="submit">${e(T('حفظ'))}</button></td>
    </tr>`), T('ما فيه خدمات بعد.'))}
    <form method="post" action="/portal/services" class="grid grid-4" style="margin-top:14px">
      ${field(T('خدمة جديدة'), input('name', '', { placeholder: T('تنظيف الأسنان'), required: true }))}
      ${field(T('السعر'), input('price', '0', { type: 'number', step: '0.01', min: '0' }))}
      ${field(T('المدة'), input('duration_minutes', '30', { type: 'number', min: '5', step: '5' }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">${e(T('إضافة'))}</button></div>
    </form>`;

  const doctorsBody = doctors.map((d) => `<div class="card" style="box-shadow:none">
      <div class="card-head"><div><h2>${e(d.name)}</h2><p>${e(d.specialty || '')}</p></div></div>
      <div class="card-body">
        <form method="post" action="/portal/doctors/${d.id}/hours">
          ${hoursEditor(hoursOf(db, d.id), T, lang)}
          <div class="btn-row" style="margin-top:12px"><button class="btn btn-sm" type="submit">${e(T('حفظ الأوقات'))}</button></div>
        </form>
      </div>
    </div>`).join('') + `
    <form method="post" action="/portal/doctors" class="grid grid-3" style="margin-top:14px">
      ${field(T('طبيب جديد'), input('name', '', { placeholder: 'د. نورة العتيبي', required: true }))}
      ${field(T('التخصص'), input('specialty', '', { placeholder: T('تقويم أسنان') }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">${e(T('إضافة'))}</button></div>
    </form>`;

  const daysOffBody = `${table([T('التاريخ'), T('الطبيب'), T('السبب'), ''], daysOff.map((d) => `<tr>
      <td>${e(when(d.date))}</td><td>${e(d.doctor_name || T('كل العيادة'))}</td><td>${e(d.reason || '')}</td>
      <td><form method="post" action="/portal/daysoff/${d.id}/delete"><button class="btn btn-sm btn-danger" type="submit">${e(T('حذف'))}</button></form></td>
    </tr>`), T('ما فيه أيام إجازة قادمة.'))}
    <form method="post" action="/portal/daysoff" class="grid grid-4" style="margin-top:14px">
      ${field(T('تاريخ الإجازة'), dateAr('date', '', lang))}
      ${field(T('الطبيب'), select('doctor_id', [{ value: '', label: T('كل العيادة') }].concat(doctors.map((d) => ({ value: d.id, label: d.name }))), ''))}
      ${field(T('السبب'), input('reason', '', { placeholder: T('إجازة رسمية') }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">${e(T('إضافة'))}</button></div>
    </form>`;

  const bookingsBody = table(['#', T('الموعد'), T('العميل'), T('الخدمة'), T('الطبيب'), T('الحالة'), ''], bookings.map((b) => `<tr>
      <td class="mono">${b.id}</td>
      <td>${e(when(b.start_at.slice(0, 10)))}<div class="muted">${e(clock(b.start_at.slice(11, 16)))}</div></td>
      <td>${e(b.patient_name)}<div class="muted"><span class="mono">${e(b.patient_phone)}</span></div></td>
      <td>${e(b.service_name)}</td>
      <td>${e(b.doctor_name)}</td>
      <td>${b.status === 'confirmed' ? badge(T('مؤكد'), 'ok') : badge(T('ملغي'), 'muted')}</td>
      <td>${b.status === 'confirmed' ? `<form method="post" action="/portal/bookings/${b.id}/cancel"><button class="btn btn-sm btn-danger" type="submit">${e(T('إلغاء'))}</button></form>` : ''}</td>
    </tr>`), T('ما فيه حجوزات بعد.'));

  const botSettings = biz.customization_open
    ? `<form method="post" action="/portal/settings">
        <div class="grid grid-2">
          ${field(T('اسم البوت'), input('bot_name', biz.bot_name))}
          ${field(T('رسالة الترحيب'), textarea('greeting', biz.greeting, { rows: 2 }))}
        </div>
        <div class="btn-row" style="margin-top:12px"><button class="btn" type="submit">${e(T('حفظ'))}</button></div>
      </form>`
    : `<div class="hint-box">${e(T('ردود البوت يديرها فريق المنصة عشان تبقى مضبوطة على سياستكم. أي تعديل تبغاه، أرسله لفريق الدعم وبنطبقه لك.'))}</div>`;

  const staffBody = `${table([T('الاسم'), T('الجوال'), ''], staff.map((s) => `<tr><td>${e(s.name)}</td><td class="mono">${e(s.phone)}</td>
      <td><form method="post" action="/portal/staff/${s.id}/delete"><button class="btn btn-sm btn-danger" type="submit">${e(T('حذف'))}</button></form></td></tr>`), T('ما فيه أرقام استقبال.'))}
    <form method="post" action="/portal/staff" class="grid grid-3" style="margin-top:14px">
      ${field(T('الاسم'), input('name', '', { required: true, placeholder: 'أم عبدالله' }))}
      ${field(T('الجوال'), input('phone', '', { required: true, placeholder: '0551234567' }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">${e(T('إضافة'))}</button></div>
    </form>`;

  res.send(shell({
    title: T('لوحة العيادة'),
    subtitle: `${biz.name} · ${biz.city || ''} · ${T('الرقم التسلسلي {s}').replace('{s}', biz.serial)}`,
    active: 'portal',
    lang,
    plain: true,
    nav: portalNav(biz.slug, 'home', T),
    userName: biz.name,
    actions: `<form method="post" action="/portal/logout"><button class="btn btn-ghost" type="submit">${e(T('خروج'))}</button></form>`,
    body: `${flash(req)}
    <div class="stats">
      ${stat(T('حجوزات اليوم'), todayCount)}
      ${stat(T('حجوزات قادمة'), upcoming.length)}
      ${stat(T('الإيراد المتوقع'), `${expected.toLocaleString('en-US')} ${lang === 'en' ? (biz.currency || 'SAR') : (CUR[biz.currency] || biz.currency)}`)}
      ${stat(T('حالة البوت'), biz.bot_enabled ? T('يعمل') : T('متوقف'))}
    </div>
    ${card({ title: T('الحجوزات'), desc: T('تقدر تلغي أي حجز'), body: bookingsBody })}
    ${card({ title: T('الخدمات والأسعار'), desc: T('أي تعديل هنا ينعكس على ردود البوت فورًا'), body: servicesBody })}
    ${card({ title: T('الأطباء وأوقات الدوام'), body: doctorsBody })}
    ${card({ title: T('أيام الإجازة'), body: daysOffBody })}
    ${card({ title: T('أرقام الاستقبال'), desc: T('تظهر للعميل عند تحويل المحادثة لموظف'), body: staffBody })}
    ${card({ title: T('إعدادات البوت'), body: botSettings })}`,
  }));
});

router.post('/services', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const b = req.body;
  if (b.name) {
    db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
      .run(req.session.portalBusinessId, b.name, Number(b.price) || 0, Number(b.duration_minutes) || 30);
  }
  res.redirect('/portal?ok=' + encodeURIComponent(say('تمت إضافة الخدمة')));
});

router.post('/services/:id', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const s = db.prepare('SELECT * FROM services WHERE id = ? AND business_id = ?').get(req.params.id, req.session.portalBusinessId);
  if (s) {
    db.prepare('UPDATE services SET name = ?, price = ?, duration_minutes = ?, active = ? WHERE id = ?')
      .run(req.body.name || s.name, Number(req.body.price) || 0, Number(req.body.duration_minutes) || s.duration_minutes, req.body.active ? 1 : 0, s.id);
  }
  res.redirect('/portal?ok=' + encodeURIComponent(say('تم تحديث الخدمة')));
});

router.post('/doctors', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  if (req.body.name) {
    const info = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
      .run(req.session.portalBusinessId, req.body.name, req.body.specialty || null);
    const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (let wd = 0; wd <= 4; wd++) ins.run(info.lastInsertRowid, wd, '09:00', '17:00');
  }
  res.redirect('/portal?ok=' + encodeURIComponent(say('تمت إضافة الطبيب')));
});

router.post('/doctors/:id/hours', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const d = db.prepare('SELECT * FROM doctors WHERE id = ? AND business_id = ?').get(req.params.id, req.session.portalBusinessId);
  if (d) {
    db.prepare('DELETE FROM doctor_hours WHERE doctor_id = ?').run(d.id);
    const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (let wd = 0; wd < 7; wd++) {
      if (!req.body[`on_${wd}`]) continue;
      const start = req.body[`start_${wd}`] || '09:00';
      const end = req.body[`end_${wd}`] || '17:00';
      if (start < end) ins.run(d.id, wd, start, end);
      const start2 = req.body[`start2_${wd}`];
      const end2 = req.body[`end2_${wd}`];
      if (start2 && end2 && start2 < end2) ins.run(d.id, wd, start2, end2);
    }
  }
  // New hours can strand the bookings that already exist. The desk is told which
  // ones; nothing is moved or cancelled behind the patient's back.
  const warned = d ? bookingLib.warnAffectedBookings(db, req.session.portalBusinessId, d.id, 'outside_hours', { by: 'بوابة العيادة' }) : { count: 0 };
  const note = warned.count ? ` — ${warned.count} ${say('حجز صار خارج الأوقات الجديدة ويحتاج مراجعة')}` : '';
  res.redirect('/portal?ok=' + encodeURIComponent(say('تم حفظ أوقات الدوام') + note));
});

router.post('/daysoff', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  let warned = 0;
  if (req.body.date) {
    const doctorId = req.body.doctor_id ? Number(req.body.doctor_id) : null;
    db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, ?, ?, ?)')
      .run(req.session.portalBusinessId, doctorId, req.body.date, req.body.reason || null);
    // Leave that lands on bookings already taken: the desk hears about them, and
    // the clinic decides. An automatic move would surprise the patient.
    const doctors = doctorId
      ? [doctorId]
      : db.prepare('SELECT id FROM doctors WHERE business_id = ? AND active = 1').all(req.session.portalBusinessId).map((row) => row.id);
    for (const id of doctors) warned += bookingLib.warnAffectedBookings(db, req.session.portalBusinessId, id, 'day_off', { by: 'بوابة العيادة' }).count;
  }
  res.redirect('/portal?ok=' + encodeURIComponent(say('تمت إضافة الإجازة') + (warned ? ` — ${warned} ${say('حجز صار في يوم إجازة ويحتاج مراجعة')}` : '')));
});

router.post('/daysoff/:id/delete', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const row = db.prepare('SELECT * FROM days_off WHERE id = ? AND business_id = ?').get(req.params.id, req.session.portalBusinessId);
  if (row) db.prepare('DELETE FROM days_off WHERE id = ?').run(row.id);
  res.redirect('/portal?ok=' + encodeURIComponent(say('تم الحذف')));
});

router.post('/staff', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  if (req.body.name && req.body.phone) {
    db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
      .run(req.session.portalBusinessId, req.body.name, req.body.phone);
  }
  res.redirect('/portal?ok=' + encodeURIComponent(say('تمت إضافة الرقم')));
});

router.post('/staff/:id/delete', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const row = db.prepare('SELECT * FROM staff_contacts WHERE id = ? AND business_id = ?').get(req.params.id, req.session.portalBusinessId);
  if (row) db.prepare('DELETE FROM staff_contacts WHERE id = ?').run(row.id);
  res.redirect('/portal?ok=' + encodeURIComponent('تم الحذف'));
});

router.post('/bookings/:id/cancel', async (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const booking = require('../lib/booking');
  const waitlist = require('../lib/waitlist');
  const result = booking.cancelBooking(db, req.params.id, req.session.portalBusinessId);
  if (!result.ok) return res.redirect('/portal?err=' + encodeURIComponent(say('ما قدرنا نلغي هذا الحجز')));
  const offers = (result.recovery && result.recovery.offers) || [];
  if (offers.length) await waitlist.deliver(db, offers);
  const note = offers.length
    ? say('تم إلغاء الحجز، وانعرض الموعد على {n} من قائمة الانتظار').replace('{n}', String(offers.length))
    : say('تم إلغاء الحجز');
  res.redirect('/portal?ok=' + encodeURIComponent(note));
});

router.post('/settings', (req, res) => {
  const db = getDb();
  const say = (text) => i18n.t(i18n.langOf(req), text);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.session.portalBusinessId);
  if (biz && biz.customization_open) {
    db.prepare('UPDATE businesses SET bot_name = ?, greeting = ? WHERE id = ?')
      .run(req.body.bot_name || biz.bot_name, req.body.greeting || null, biz.id);
  }
  res.redirect('/portal?ok=' + encodeURIComponent(say('تم الحفظ')));
});

module.exports = router;
