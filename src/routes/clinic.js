'use strict';
// /clinic — the clinic's own panel, as the S2 design draws it: today at a
// glance, the week's hours, services and prices, the bookings list and revenue.
// Every number is a real query on this clinic's rows; the scope comes from the
// session, so a staff login only ever reaches its own clinic.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, flash, areaChart, readings, timeAr, dateAr } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const platform = require('../lib/platform');
const { saveHours } = require('../lib/hours');
const botconfig = require('../lib/botconfig');
const bookingLib = require('../lib/booking');
const integrations = require('../lib/integrations');
const mail = require('../lib/mail');
const calendar = require('../lib/calendar');
const mailEvents = require('../lib/mail/events');
const { nowParts, weekdayOf, addDays, formatDateAr, formatTimeAr, toMinutes, fromMinutes, AR_WEEKDAYS } = require('../lib/time');
const i18n = require('../lib/i18n');
const mfa = require('../lib/mfa');
const qr = require('../lib/qr');
// The clinic panel speaks the language the person is reading; the clinic's own
// data never changes with it.
const say = (req, text) => i18n.t(i18n.langOf(req), text);

// The plan and its state are stored as keys. The clinic reads Arabic, so the
// two places that print them translate instead of showing the raw key.
const PLAN_AR = { starter: 'الأساسية', growth: 'النمو', pro: 'الاحترافية' };
const SUB_STATUS_AR = { active: 'نشطة', trial: 'تجربة', past_due: 'متأخرة السداد', canceled: 'ملغاة', paused: 'موقوفة' };
function planAr(key) { return PLAN_AR[key] || key || '—'; }
function subStatusAr(key) { return SUB_STATUS_AR[key] || key || '—'; }
const planIn = (key, lang) => (lang === 'en' ? i18n.t(lang, planAr(key)) : planAr(key));
const subStatusIn = (key, lang) => (lang === 'en' ? i18n.t(lang, subStatusAr(key)) : subStatusAr(key));

const router = express.Router();

// A change against the previous period, as the readings strip wants it: the
// text and whether that direction is good. Nothing is drawn without a period to
// compare against.
function chipOf(now, before, goodWhenDown) {
  if (before == null) return null;
  const diff = now - before;
  if (!diff) return { text: 'مثل السابق', tone: 'flat' };
  const good = goodWhenDown ? diff < 0 : diff > 0;
  return { text: (diff > 0 ? '+' : '') + diff, tone: good ? 'good' : 'bad' };
}
function pctOf(now, before, goodWhenDown) {
  if (!before) return null;
  const pct = Math.round(((now - before) / before) * 100);
  if (!pct) return { text: 'مثل السابق', tone: 'flat' };
  const good = goodWhenDown ? pct < 0 : pct > 0;
  return { text: (pct > 0 ? '+' : '') + pct + '%', tone: good ? 'good' : 'bad' };
}

router.use(staff.requireStaff);

const VERTICAL = {
  clinic: 'عيادة أسنان', dental: 'عيادة أسنان', derma: 'عيادة جلدية',
  beauty: 'مركز تجميل', physio: 'علاج طبيعي',
};

const CLINIC_RAIL = [
  { key: 'overview', href: '/clinic', label: 'نظرة عامة', short: 'نظرة', icon: 'grid' },
  { key: 'bookings', href: '/clinic/bookings', label: 'الحجوزات', short: 'الحجوزات', icon: 'book' },
  { key: 'hours', href: '/clinic/hours', label: 'الساعات والخدمات', short: 'الساعات', icon: 'panel' },
  { key: 'revenue', href: '/clinic/revenue', label: 'الإيرادات والإحصاءات', short: 'الإيرادات', icon: 'chart' },
  { key: 'support', href: '/clinic/support', label: 'الدعم الفني', short: 'الدعم', icon: 'mail' },
  { key: 'settings', href: '/clinic/settings', label: 'الإعدادات', short: 'الإعدادات', icon: 'bolt' },
  { key: 'history', href: '/clinic/history', label: 'سجل التغييرات', short: 'السجل', icon: 'book' },
  { key: 'integrations', href: '/clinic/integrations', label: 'الربط والتكاملات', short: 'الربط', icon: 'panel' },
];

function ctx(req, res) {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) { res.redirect('/inbox/login'); return null; }
  if (!scope.businessId) { res.redirect('/admin'); return null; }
  const biz = platform.getBusiness(db, scope.businessId);
  if (!biz) { res.redirect('/admin'); return null; }
  const now = nowParts(biz.timezone || 'Asia/Riyadh');
  return { db, scope, biz, req, lang: i18n.langOf(req), today: now.date, nowTime: now.time };
}

function page(c, o) {
  const lang = c.lang || 'ar';
  const T = (text) => i18n.t(lang, text);
  const brandSub = [T(VERTICAL[c.biz.vertical] || 'منشأة'), c.biz.city].filter(Boolean).join(' · ');
  return shell({
    lang,
    title: T(o.title),
    subtitle: o.subtitle ? T(o.subtitle) : o.subtitle,
    body: o.body,
    active: o.active,
    actions: o.actions,
    userName: c.scope.name,
    roleLabel: T(c.scope.isOwner ? 'مدير العيادة' : 'فريق الاستقبال'),
    brandName: c.biz.name,
    brandSub,
    brandHref: '/clinic',
    railItems: CLINIC_RAIL.map((item) => Object.assign({}, item, {
      label: T(item.label), short: T(item.short || item.label),
    })),
  });
}

/* ------------------------------- helpers -------------------------------- */

const num = (v) => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
const curLabel = (biz) => require('../lib/money').unit(biz.currency, 'ar');
const money = (v, biz) => num(v) + ' ' + curLabel(biz);

function bookingsBetween(db, bizId, from, to) {
  return db.prepare(
    `SELECT b.*, s.name AS service_name, s.price AS price, s.duration_minutes, d.name AS doctor_name
       FROM bookings b
       JOIN services s ON s.id = b.service_id
       JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? AND b.start_at >= ? AND b.start_at <= ?
      ORDER BY b.start_at`
  ).all(bizId, from + ' 00:00', to + ' 23:59');
}

function daySeries(db, bizId, from, to) {
  const rows = db.prepare(
    `SELECT substr(start_at, 1, 10) AS d, COUNT(*) AS c FROM bookings
      WHERE business_id = ? AND start_at >= ? AND start_at <= ?
        AND status NOT IN ('cancelled','canceled','no_show','noshow')
      GROUP BY d`
  ).all(bizId, from + ' 00:00', to + ' 23:59');
  const seen = new Map(rows.map((r) => [r.d, r.c]));
  const out = [];
  let day = from;
  while (day <= to) {
    out.push({ day, count: seen.get(day) || 0 });
    day = addDays(day, 1);
  }
  return out;
}

function whenLabel(startAt, today) {
  const day = startAt.slice(0, 10);
  const time = formatTimeAr(startAt.slice(11, 16));
  if (day === today) return 'اليوم ' + time;
  if (day === addDays(today, 1)) return 'غدًا ' + time;
  return formatDateAr(day) + ' · ' + time;
}

function statusChip(status) {
  if (status === 'pending') return '<span class="chip acc">بانتظار التأكيد</span>';
  if (platform.isCanceled(status)) return '<span class="chip dgr">ملغى</span>';
  // Confirmed is the normal case; only a state that is not the default earns a chip.
  if (status === 'confirmed') return '';
  return '<span class="chip neu">' + e(status) + '</span>';
}

function deltaChip(current, before) {
  const diff = Number(current || 0) - Number(before || 0);
  if (!diff) return '';
  return `<span class="delta ${diff > 0 ? 'up' : 'dn'}" dir="ltr"><span>${diff > 0 ? '+' : '-'}${num(Math.abs(diff))}</span></span>`;
}

function pctChip(current, before) {
  if (!before) return '';
  const pct = Math.round(((current - before) / before) * 100);
  if (!pct) return '';
  return `<span class="delta ${pct > 0 ? 'up' : 'dn'}" dir="ltr"><span>${pct > 0 ? '+' : ''}${pct}%</span></span>`;
}


/* ------------------------------- overview ------------------------------- */

router.get('/', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, today, nowTime } = c;
  const days = [7, 14].includes(Number(req.query.days)) ? Number(req.query.days) : 14;
  const from = addDays(today, -(days - 1));

  const live = (rows) => rows.filter((r) => !platform.isCanceled(r.status));
  const sum = (rows) => rows.reduce((total, r) => total + Number(r.price || 0), 0);

  const todayRows = live(bookingsBetween(db, biz.id, today, today));
  const yesterdayRows = live(bookingsBetween(db, biz.id, addDays(today, -1), addDays(today, -1)));
  const pending = db.prepare("SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND status = 'pending'").get(biz.id).c;
  const sessionsToday = db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND substr(updated_at, 1, 10) = ?').get(biz.id, today).c;
  const sessionsYesterday = db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND substr(updated_at, 1, 10) = ?').get(biz.id, addDays(today, -1)).c;

  const upcoming = db.prepare(
    `SELECT b.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings b JOIN services s ON s.id = b.service_id JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? AND b.start_at >= ?
        AND b.status NOT IN ('cancelled','canceled','no_show','noshow')
      ORDER BY b.start_at LIMIT 7`
  ).all(biz.id, today + ' ' + nowTime);

  const monthFrom = platform.monthStart(today);
  const monthRows = live(bookingsBetween(db, biz.id, monthFrom, today));
  const byService = new Map();
  for (const row of monthRows) {
    const key = row.service_name;
    const entry = byService.get(key) || { name: key, count: 0, revenue: 0 };
    entry.count += 1;
    entry.revenue += Number(row.price || 0);
    byService.set(key, entry);
  }
  const topServices = [...byService.values()].sort((a, b) => b.count - a.count).slice(0, 5);
  const maxService = Math.max(1, ...topServices.map((s) => s.count));

  const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(biz.id);
  const week = platform.hours(db, biz.id);
  const todayHours = week[weekdayOf(today)] || null;
  const pendingReviews = db.prepare("SELECT COUNT(*) c FROM review_requests WHERE business_id = ? AND status = 'pending'").get(biz.id).c;
  const unanswered = db.prepare(
    `SELECT COUNT(*) c FROM chat_sessions s
      WHERE s.business_id = ? AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = s.id AND m.role <> 'user')`
  ).get(biz.id).c;

  const kpis = readings([
    { label: 'حجوزات اليوم', value: num(todayRows.length), delta: chipOf(todayRows.length, yesterdayRows.length) },
    { label: 'بانتظار تأكيدك', value: num(pending), delta: pending ? { text: 'يحتاج قرارك', tone: 'bad' } : { text: 'صفر', tone: 'good' } },
    { label: 'إيراد اليوم المتوقع', value: num(sum(todayRows)), unit: curLabel(biz), delta: pctOf(sum(todayRows), sum(yesterdayRows)) },
    { label: 'محادثات البوت اليوم', value: num(sessionsToday), delta: chipOf(sessionsToday, sessionsYesterday) },
  ]);

  const upcomingRows = upcoming.length
    ? upcoming.map((row) => `<div class="att-row">
        <span class="ava">${e(String(row.patient_name || '؟').slice(0, 1))}</span>
        <div class="att-tx"><b>${e(row.patient_name)} · ${e(row.service_name)}</b><span>${e(whenLabel(row.start_at, today))} · ${e(row.doctor_name)}</span></div>
        ${statusChip(row.status)}
      </div>`).join('')
    : '<div class="empty fill"><span class="eic">◇</span><b>لا مواعيد قادمة بعد</b><p>أول ما يحجز مريض عبر البوت أو من الاستقبال، يظهر موعده هنا.</p></div>';

  const chartCard = `<section class="card">
    <div class="card-h"><h3>الحجوزات اليومية</h3>
      <div class="r"><div class="seg">
        <a class="${days === 7 ? 'on' : ''}" href="/clinic?days=7">7 أيام</a>
        <a class="${days === 14 ? 'on' : ''}" href="/clinic?days=14">14 يوم</a>
      </div></div>
    </div>
    <div class="card-b">${areaChart(daySeries(db, biz.id, from, today).map((point) => ({ day: point.day, value: point.count })), { label: 'الحجوزات' })}</div>
  </section>`;

  const servicesCard = `<section class="card">
    <div class="card-h"><h3>أكثر الخدمات طلبًا هذا الشهر</h3><span class="sub">${e(num(monthRows.length))} حجزًا</span></div>
    <div class="card-b">${topServices.length
      ? `<div class="panel-list">${topServices.map((s) => `<div class="panel-row">
          <b>${e(s.name)}</b>
          <div class="hbar wide"><span class="bar"><i style="width:${Math.round((s.count / maxService) * 100)}%"></i></span><span>${e(num(s.count))}</span></div>
          <span class="v">${e(money(s.revenue, biz))}</span>
        </div>`).join('')}</div>`
      : '<div class="empty"><b>لا حجوزات هذا الشهر بعد</b><p>حين تُسجَّل حجوزات، تظهر هنا الخدمات الأكثر طلبًا وإيراد كل خدمة.</p></div>'}</div>
  </section>`;

  const stateCard = `<section class="card">
    <div class="card-h"><h3>حالة العيادة اليوم</h3></div>
    <div class="card-b"><div class="panel-list">
      <div class="panel-row"><b>ساعات اليوم</b>${todayHours && todayHours.isOpen ? `<div class="rng"><bdi class="v">${e(formatTimeAr(todayHours.start))}</bdi><i>إلى</i><bdi class="v">${e(formatTimeAr(todayHours.end))}</bdi></div>` : '<span class="v">مغلق</span>'}</div>
      <div class="panel-row"><b>قناة واتساب</b>${channel && channel.status === 'connected' ? '<span class="chip ok">متصلة</span>' : '<span class="chip warn">غير متصلة</span>'}</div>
      <div class="panel-row"><b>البوت</b>${biz.bot_enabled ? '<span class="chip ok">يعمل</span>' : '<span class="chip dgr">موقوف</span>'}</div>
      <div class="panel-row"><b>طلبات تعديل بانتظار المنصة</b><span class="v">${e(num(pendingReviews))}</span></div>
      <div class="panel-row"><b>محادثات بلا رد</b><span class="v">${e(num(unanswered))}</span></div>
    </div></div>
    <div class="card-f"><a href="/clinic/hours">ساعات الأسبوع والخدمات</a></div>
  </section>`;

  const body = kpis + `<div class="row2 side-340">
    ${chartCard}
    <section class="card">
      <div class="card-h"><h3>المواعيد القادمة</h3></div>
      <div class="card-b">${upcomingRows}</div>
      <div class="card-f"><a href="/clinic/bookings">كل الحجوزات</a></div>
    </section>
  </div>
  <div class="row2">${servicesCard}${stateCard}</div>`;

  const firstName = String(c.scope.name || '').split(' ')[0];
  res.send(page(c, {
    active: 'overview',
    title: 'أهلًا ' + firstName,
    subtitle: `${num(todayRows.length)} ${i18n.arNoun(todayRows.length, 'booking')} اليوم · ${num(pending)} بانتظار تأكيدك · ${num(monthRows.length)} هذا الشهر`,
    actions: `<a class="btn btn-sm btn-ghost" href="/clinic/hours">طلب تعديل</a><a class="btn btn-sm" href="/clinic/bookings?new=1">حجز يدوي</a>`,
    body: flash(req) + body,
  }));
});

/* -------------------------------- hours --------------------------------- */

function clinicTabs(active) {
  const items = [
    { key: 'hours', href: '/clinic/hours', label: 'ساعات العمل' },
    { key: 'services', href: '/clinic/services', label: 'الخدمات والأسعار' },
    { key: 'team', href: '/clinic/team', label: 'الأطباء' },
  ];
  return `<div class="tabs inset">${items.map((item) => `<a class="tab${item.key === active ? ' is-active' : ''}" href="${e(item.href)}">${e(item.label)}</a>`).join('')}</div>`;
}

router.get('/hours', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, today } = c;

  const week = platform.hours(db, biz.id);
  const rows = '<div class="week-list">' + week.map((day) => `<div class="day-row">
      <span class="dn">${e(day.label)}</span>
      <label class="togwrap"><input type="checkbox" name="open_${day.weekday}" value="1"${day.isOpen ? ' checked' : ''}><span class="tog${day.isOpen ? ' on' : ''}"></span></label>
      <div class="rng${day.isOpen ? '' : ' off'}">
        <span class="rng-k">من</span>${timeAr('start_' + day.weekday, day.start)}
        <span class="rng-k">إلى</span>${timeAr('end_' + day.weekday, day.end)}
        ${day.isOpen ? '' : '<span class="cl">مغلق</span>'}
      </div>
    </div>`).join('') + '</div>';

  const offs = db.prepare('SELECT * FROM days_off WHERE business_id = ? AND date >= ? ORDER BY date LIMIT 6').all(biz.id, today);
  const holidayRows = offs.length
    ? offs.map((row) => `<div class="att-row">
        <div class="att-tx"><b>${e(row.reason || 'إجازة')}</b><span>${e(formatDateAr(row.date))}</span></div>
        <span class="chip neu">مضبوط</span>
      </div>`).join('')
    : '<div class="empty"><b>لا إجازات مسجّلة</b><p>أي يوم عطلة تضيفه هنا يمنع البوت من الحجز فيه.</p></div>';

  const pendingHours = db.prepare("SELECT * FROM review_requests WHERE business_id = ? AND kind = 'hours' AND status = 'pending' ORDER BY id DESC LIMIT 1").get(biz.id);
  const todayBookings = db.prepare(
    "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled','canceled','no_show','noshow')"
  ).get(biz.id, today + '%').c;

  const weekCard = `<section class="card">
    <div class="card-h"><h3>الأسبوع</h3><span class="sub">توقيت العيادة</span></div>
    <div class="card-b">${rows}
      <div class="banner warn" style="margin-top:12px"><span><b>تعديل الساعات يمر على مراجعة الإدارة</b><br>إذا وقع التعديل خلال 30 دقيقة من موعد الفتح، لا يُطبَّق فورًا: يُرسل كطلب مراجعة لمنصة بوت ستوديو قبل أن يتغير ما يعِد به البوت.</span></div>
    </div>
  </section>`;

  const side = `<div class="sidecards">
    <section class="card">
      <div class="card-h"><h3>الإجازات والأعياد</h3></div>
      <div class="card-b">${holidayRows}</div>
    </section>
    <section class="card">
      <div class="card-b">
        <div class="panel-t">أثر التغيير</div>
        <div class="panel-list">
          <div class="panel-row"><b>حجوزات اليوم المتأثرة</b><span class="v">${e(num(todayBookings))}</span></div>
          <div class="panel-row"><b>طلب تعديل بانتظار المراجعة</b>${pendingHours ? '<span class="chip acc">بانتظار المنصة</span>' : '<span class="chip neu">لا يوجد</span>'}</div>
        </div>
        <p class="muted" style="font-size:11.5px;margin:10px 0 0">${pendingHours
          ? 'التعديل المعلّق: ' + e(pendingHours.summary || '') + '. لن يتغير رد البوت حتى يصل قرار المنصة.'
          : 'لا توجد حجوزات متعارضة. سيُحدَّث رد البوت عن ساعات العمل تلقائيًا بعد الموافقة.'}</p>
      </div>
    </section>
  </div>`;

  const nextDays = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(today, i);
    const row = week[weekdayOf(day)] || null;
    const count = db.prepare(
      "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled','canceled','no_show','noshow')"
    ).get(biz.id, day + '%').c;
    nextDays.push({ day, row, count });
  }
  const nextCard = `<section class="card">
    <div class="card-h"><h3>الأيام السبعة القادمة</h3><span class="sub">ساعات العمل وحجوزات كل يوم</span></div>
    <div class="card-b"><div class="panel-list">${nextDays.map((entry) => `<div class="panel-row">
      <b>${e(AR_WEEKDAYS[weekdayOf(entry.day)])} ${e(entry.day.slice(8, 10))}/${e(entry.day.slice(5, 7))}</b>
      ${entry.row && entry.row.isOpen
        ? `<div class="rng"><bdi class="v range-v">${e(formatTimeAr(entry.row.start))} – ${e(formatTimeAr(entry.row.end))}</bdi></div>`
        : '<span class="v">مغلق</span>'}
      <span class="chip neu">${e(num(entry.count))}</span>
    </div>`).join('')}</div></div>
  </section>`;

  const doctors = platform.team(db, biz.id).filter((row) => row.kind === 'doctor');
  const doctorsCard = `<section class="card">
    <div class="card-h"><h3>ساعات الأطباء</h3><span class="sub">${e(num(doctors.length))} طبيبًا</span></div>
    <div class="card-b">${doctors.length
      ? `<div class="panel-list doctor-hours">${doctors.map((doc) => `<div class="panel-row"><b>${e(doc.name)}</b><span class="v">${e(doc.hoursLabel)}</span></div>`).join('')}</div>`
      : '<div class="empty"><b>لا أطباء بعد</b><p>ساعات الأطباء تظهر هنا بعد إضافتهم من المنصة.</p></div>'}</div>
    <div class="card-f"><a href="/clinic/team">الأطباء والفريق</a></div>
  </section>`;

  const body = clinicTabs('hours') + `<form id="hours-form" method="post" action="/clinic/hours">
    <div class="row2 side-340">${weekCard}${side}</div>
    <div class="row2" style="margin-top:var(--s5)">${nextCard}${doctorsCard}</div>
  </form>`;

  res.send(page(c, {
    active: 'hours',
    title: 'الساعات والخدمات',
    subtitle: 'التغييرات على الساعات تُراجع قبل تطبيقها على البوت',
    actions: `<a class="btn btn-sm btn-ghost" href="/clinic/hours">إلغاء</a><button class="btn btn-sm" type="submit" form="hours-form">إرسال للمراجعة</button>`,
    body: flash(req) + body,
  }));
});

router.post('/hours', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const result = saveHours(c.db, c.biz.id, req.body, c.scope.name);
  if (result.applied) {
    // New opening hours can leave bookings outside them. Each one is written into
    // its own record, so the desk can open a booking and see why it needs a call.
    const docs = c.db.prepare('SELECT id FROM doctors WHERE business_id = ? AND active = 1').all(c.biz.id);
    for (const doc of docs) {
      bookingLib.warnAffectedBookings(c.db, c.biz.id, doc.id, 'outside_hours', { by: c.scope.name });
    }
  }
  const message = result.applied
    ? 'تم حفظ ساعات العمل، وحدّث البوت ردوده.'
    : 'التعديل يقع خلال 30 دقيقة من موعد الفتح، فتحوّل إلى طلب مراجعة للمنصة بدل التطبيق المباشر.';
  res.redirect('/clinic/hours?' + (result.applied ? 'ok=' : 'err=') + encodeURIComponent(message));
});

/* ------------------------------- services ------------------------------- */

router.get('/services', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, today } = c;
  const list = platform.services(db, biz.id);

  const monthRows = bookingsBetween(db, biz.id, platform.monthStart(today), today)
    .filter((row) => !platform.isCanceled(row.status));
  const demand = new Map();
  for (const row of monthRows) {
    const entry = demand.get(row.service_name) || { name: row.service_name, count: 0, revenue: 0 };
    entry.count += 1;
    entry.revenue += Number(row.price || 0);
    demand.set(row.service_name, entry);
  }
  const top = [...demand.values()].sort((a, b) => b.count - a.count);
  const maxTop = Math.max(1, ...top.map((row) => row.count));

  const rows = list.map((service) => `<tr>
      <td><div class="cell"><span class="ava">${e(String(service.name || '؟').slice(0, 1))}</span><b>${e(service.name)}</b></div></td>
      <td class="num">${e(String(service.duration_minutes))} د</td>
      <td><input class="in" type="number" min="0" step="1" name="price_${service.id}" value="${e(String(Number(service.price || 0)))}" style="width:96px"></td>
      <td><label class="togwrap"><input type="checkbox" name="active_${service.id}" value="1"${service.active ? ' checked' : ''}><span class="tog${service.active ? ' on' : ''}"></span></label></td>
      <td class="num">${e(num((demand.get(service.name) || {}).count || 0))} حجزًا هذا الشهر</td>
    </tr>`).join('');

  const addForm = req.query.new
    ? `<form class="card" method="post" action="/clinic/services/new">
        <div class="card-h"><h3>خدمة جديدة</h3><span class="sub">تظهر للبوت بعد الحفظ</span></div>
        <div class="card-b">
          <div class="row2">
            <div class="fld"><label>اسم الخدمة</label><input class="in" name="name" required placeholder="مثال: تنظيف وتلميع"></div>
            <div class="fld"><label>المدة بالدقائق</label><input class="in" type="number" name="duration_minutes" min="5" step="5" value="30"></div>
            <div class="fld"><label>السعر (${e(curLabel(biz))})</label><input class="in" type="number" name="price" min="0" step="1" value="0"></div>
            <div class="fld"><label>وصف قصير</label><input class="in" name="description" placeholder="يُستخدم في رد البوت"></div>
          </div>
        </div>
        <div class="pager"><button class="btn btn-sm" type="submit">إضافة الخدمة</button><a class="btn btn-sm btn-ghost" href="/clinic/services">إلغاء</a></div>
      </form>`
    : '';

  const demandCard = `<section class="card">
    <div class="card-h"><h3>الطلب هذا الشهر</h3><span class="sub">${e(num(monthRows.length))} حجزًا</span></div>
    <div class="card-b">${top.length
      ? `<div class="panel-list">${top.slice(0, 7).map((row) => `<div class="panel-row">
          <b>${e(row.name)}</b>
          <div class="hbar wide"><span class="bar"><i style="width:${Math.round((row.count / maxTop) * 100)}%"></i></span><span>${e(num(row.count))}</span></div>
          <span class="v">${e(money(row.revenue, biz))}</span>
        </div>`).join('')}</div>`
      : '<div class="empty"><b>لا حجوزات هذا الشهر بعد</b><p>حين تُسجَّل حجوزات، يظهر هنا أي خدمة يطلبها المرضى أكثر ومنها يأتي الإيراد.</p></div>'}</div>
  </section>`;

  const idle = list.filter((service) => !demand.has(service.name));
  const idleCard = `<section class="card">
    <div class="card-h"><h3>خدمات بلا حجز هذا الشهر</h3><span class="sub">${e(num(idle.length))} خدمة</span></div>
    <div class="card-b">${idle.length
      ? `<div class="panel-list">${idle.map((service) => `<div class="panel-row"><b>${e(service.name)}</b><span class="v">${e(money(service.price, biz))}</span><span class="chip neu">بلا حجز</span></div>`).join('')}</div>`
      : '<div class="empty"><b>كل الخدمات عليها حجوزات</b><p>لا خدمة معروضة على البوت بلا حجز واحد هذا الشهر.</p></div>'}</div>
    <div class="card-f"><a href="/clinic/services?new=1">إضافة خدمة</a></div>
  </section>`;

  const body = clinicTabs('services') + addForm + `<form id="services-form" method="post" action="/clinic/services">
    <section class="card fill">
      <div class="fill-body">
        ${list.length
          ? `<table class="tbl"><thead><tr><th>الخدمة</th><th>المدة</th><th>السعر (${e(curLabel(biz))})</th><th>تظهر للبوت</th><th>الطلب</th></tr></thead><tbody data-stagger>${rows}</tbody></table>`
          : '<div class="empty fill"><span class="eic">◇</span><b>لا خدمات بعد</b><p>أضف أول خدمة بسعرها ومدتها، ويصير البوت يذكرها في ردوده.</p></div>'}
      </div>
      <div class="pager"><span>${e(num(list.length))} خدمة · تغيير الأسعار يُطبق فورًا على ردود البوت</span>
        <button class="btn btn-sm" type="submit">حفظ</button></div>
    </section>
  </form>
  <div class="row2 side-340">${demandCard}${idleCard}</div>`;

  res.send(page(c, {
    active: 'hours',
    title: 'الخدمات والأسعار',
    subtitle: 'الأسعار بالـ' + curLabel(biz) + ' · شاملة الضريبة',
    actions: `<a class="btn btn-sm btn-ghost" href="/clinic/services?new=1">＋ إضافة خدمة</a><button class="btn btn-sm" type="submit" form="services-form">حفظ</button>`,
    body: flash(req) + body,
  }));
});

router.post('/services', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const list = platform.services(db, biz.id);
  const update = db.prepare('UPDATE services SET price = ?, active = ? WHERE id = ? AND business_id = ?');
  const apply = db.transaction(() => {
    for (const service of list) {
      const price = req.body['price_' + service.id];
      const active = req.body['active_' + service.id] ? 1 : 0;
      if (price === undefined) continue;
      update.run(Math.max(0, Number(price) || 0), active, service.id, biz.id);
    }
  });
  apply();
  res.redirect('/clinic/services?ok=' + encodeURIComponent('تم حفظ الأسعار، والبوت يرد بها من الآن.'));
});

router.post('/services/new', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const name = String(req.body.name || '').trim();
  if (!name) return res.redirect('/clinic/services?new=1&err=' + encodeURIComponent('اسم الخدمة مطلوب.'));
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) s FROM services WHERE business_id = ?').get(biz.id).s;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes, description, sort) VALUES (?, ?, ?, ?, ?, ?)')
    .run(biz.id, name, Math.max(0, Number(req.body.price) || 0), Math.max(5, Number(req.body.duration_minutes) || 30), String(req.body.description || ''), sort + 1);
  res.redirect('/clinic/services?ok=' + encodeURIComponent('أُضيفت الخدمة.'));
});

/* -------------------------------- team ---------------------------------- */

router.get('/team', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, today } = c;
  const team = platform.team(db, biz.id);
  const doctors = team.filter((row) => row.kind === 'doctor');
  const people = team.filter((row) => row.kind === 'staff');

  const monthFrom = platform.monthStart(today);
  const monthRows = bookingsBetween(db, biz.id, monthFrom, today).filter((row) => !platform.isCanceled(row.status));

  const rows = doctors.map((doc) => {
    const mine = monthRows.filter((row) => row.doctor_id === doc.id);
    return `<tr>
      <td><div class="cell"><span class="ava">${e(String(doc.name || '؟').slice(0, 1))}</span><b>${e(doc.name)}</b></div></td>
      <td>${e(doc.specialty || '—')}</td>
      <td>${e(doc.hoursLabel)}</td>
      <td class="num">${e(num(mine.length))} حجزًا</td>
      <td class="num">${e(money(mine.reduce((total, row) => total + Number(row.price || 0), 0), biz))}</td>
      <td>${doc.active ? '<span class="chip ok">يستقبل</span>' : '<span class="chip neu">موقوف</span>'}</td>
    </tr>`;
  }).join('');

  const peopleRows = people.map((row) => `<div class="att-row">
      <span class="ava">${e(String(row.name || '؟').slice(0, 1))}</span>
      <div class="att-tx"><b>${e(row.name)}</b><span>${e(row.role === 'owner' ? 'مدير العيادة' : 'استقبال')} · ${e(row.phone || '')}</span></div>
      <span class="chip neu">${e(row.role === 'owner' ? 'مالك' : 'فريق')}</span>
    </div>`).join('');

  const addDoctor = `<form class="card" method="post" action="/clinic/team/doctors/new">
    <div class="card-h"><h3>طبيب جديد</h3><span class="sub">يبدأ يستقبل الحجز بأيام دوام العيادة</span></div>
    <div class="card-b">
      <div class="row2">
        <div class="fld"><label>اسم الطبيب</label><input class="in" name="name" required placeholder="مثال: د. نورة"></div>
        <div class="fld"><label>التخصص</label><input class="in" name="specialty" placeholder="مثال: تقويم"></div>
      </div>
      <p class="muted">الساعات تُنسخ من دوام العيادة، وتعدّلها من «ساعات الأطباء» تحت.</p>
    </div>
    <div class="pager"><button class="btn btn-sm" type="submit">إضافة الطبيب</button></div>
  </form>`;

  const body = clinicTabs('team') + addDoctor + `<section class="card fill">
      <div class="fill-body">
        ${doctors.length
          ? `<table class="tbl"><thead><tr><th>الطبيب</th><th>التخصص</th><th>أيام العمل</th><th>حجوزات الشهر</th><th>إيراد الشهر</th><th>الحالة</th></tr></thead><tbody data-stagger>${rows}</tbody></table>`
          : '<div class="empty fill"><b>لا أطباء مسجّلين</b><p>أضف طبيبًا من منصة بوت ستوديو ليبدأ البوت بالحجز باسمه.</p></div>'}
      </div>
      <div class="pager"><span>${e(num(doctors.length))} طبيبًا · ${e(num(people.length))} من الفريق</span></div>
    </section>
    <section class="stack" style="margin-top:var(--s5)">
      <div class="section-head"><div><h2>ساعات الأطباء</h2><p class="muted">كل طبيب على حدة. ما تحفظ يوم خارج دوام العيادة.</p></div></div>
      ${doctors.length ? doctors.map((doc) => {
        const byDay = {};
        for (const row of doc.ranges || []) byDay[row.weekday] = row;
        const days = [];
        for (let day = 0; day < 7; day += 1) {
          const row = byDay[day];
          const open = Boolean(row);
          days.push(`<div class="day-row">
            <span class="dn">${e(AR_WEEKDAYS[day])}</span>
            <label class="togwrap"><input type="checkbox" name="open_${day}" value="1"${open ? ' checked' : ''}><span class="tog${open ? ' on' : ''}"></span></label>
            <div class="rng${open ? '' : ' off'}">
              <span class="rng-k">من</span>${timeAr('start_' + day, open ? row.start_time : '')}
              <span class="rng-k">إلى</span>${timeAr('end_' + day, open ? row.end_time : '')}
            </div>
          </div>`);
        }
        return `<section class="card">
          <div class="card-h"><h3>ساعات ${e(doc.name)}</h3><span class="sub">${e(doc.hoursLabel)}</span></div>
          <form method="post" action="/clinic/team/doctors/${e(String(doc.id))}">
            <div class="card-b"><div class="row2">
              <div class="fld"><label>اسم الطبيب</label><input class="in" name="name" value="${e(doc.name)}" required></div>
              <div class="fld"><label>التخصص</label><input class="in" name="specialty" value="${e(doc.specialty || '')}"></div>
            </div></div>
            <div class="pager">
              <button class="btn btn-sm" type="submit">حفظ بيانات ${e(doc.name)}</button>
              <button class="btn btn-sm btn-ghost" type="submit" formaction="/clinic/team/doctors/${e(String(doc.id))}/active" name="active" value="${doc.active ? '0' : '1'}">${doc.active ? 'إيقاف استقبال الحجز' : 'إرجاعه للاستقبال'}</button>
            </div>
          </form>
          <form method="post" action="/clinic/team/hours">
            <input type="hidden" name="doctor_id" value="${e(String(doc.id))}">
            <div class="card-b"><div class="week-list">${days.join('')}</div></div>
            <div class="card-f"><button class="btn btn-sm" type="submit">حفظ ساعات ${e(doc.name)}</button></div>
          </form>
        </section>`;
      }).join('') : ''}
    </section>
    <div class="row2">
      <section class="card"><div class="card-h"><h3>فريق العيادة</h3></div><div class="card-b">${peopleRows || '<div class="empty"><b>لا أحد بعد</b><p>فريق الاستقبال يظهر هنا بعد ربط أرقامهم.</p></div>'}</div></section>
      <section class="card"><div class="card-h"><h3>حجوزات الشهر لكل طبيب</h3></div><div class="card-b">${doctors.length ? `<div class="panel-list">${doctors.map((doc) => {
        const mine = monthRows.filter((row) => row.doctor_id === doc.id).length;
        const max = Math.max(1, ...doctors.map((d2) => monthRows.filter((row) => row.doctor_id === d2.id).length));
        return `<div class="panel-row"><b>${e(doc.name)}</b><div class="hbar wide"><span class="bar"><i style="width:${Math.round((mine / max) * 100)}%"></i></span><span>${e(num(mine))}</span></div></div>`;
      }).join('')}</div>` : '<div class="empty"><b>لا بيانات بعد</b></div>'}</div></section>
    </div>`;

  res.send(page(c, {
    active: 'hours',
    title: 'الأطباء والفريق',
    subtitle: 'من يستقبل الحجوزات ومن يجيب على المحادثات',
    body: flash(req) + body,
  }));
});


// A clinic that cannot add a doctor can never take a booking: the bot has nobody
// to book with. So the team screen adds one, and the new doctor starts on the
// clinic's own opening hours, which is what a single-dentist clinic means by
// "normal hours". Editing and stopping live on the same screen; stopping keeps
// the doctor's history, it only takes them out of the booking.
router.post('/team/doctors/new', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (!name) return res.redirect('/clinic/team?err=' + encodeURIComponent('اسم الطبيب مطلوب.'));
  const specialty = String(req.body.specialty || '').trim().slice(0, 80) || null;
  const open = platform.hours(db, biz.id).filter((row) => row.isOpen);
  const add = db.transaction(() => {
    const id = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
      .run(biz.id, name, specialty).lastInsertRowid;
    const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (const row of open) ins.run(id, row.weekday, row.start, row.end);
    return id;
  });
  add();
  res.redirect('/clinic/team?ok=' + encodeURIComponent(
    open.length
      ? `أُضيف ${name}، ويستقبل الحجز في أيام دوام العيادة. عدّل ساعاته تحت لو تحتاج.`
      : `أُضيف ${name}، بس ما عنده ساعات لأن دوام العيادة ما هو مضبوط. اضبط الدوام أول.`
  ));
});

router.post('/team/doctors/:id', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const doctor = db.prepare('SELECT * FROM doctors WHERE id = ? AND business_id = ?').get(Number(req.params.id), biz.id);
  if (!doctor) return res.redirect('/clinic/team?err=' + encodeURIComponent('الطبيب غير موجود.'));
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (!name) return res.redirect('/clinic/team?err=' + encodeURIComponent('اسم الطبيب ما ينفع يكون فاضي.'));
  const specialty = String(req.body.specialty || '').trim().slice(0, 80) || null;
  db.prepare('UPDATE doctors SET name = ?, specialty = ? WHERE id = ?').run(name, specialty, doctor.id);
  res.redirect('/clinic/team?ok=' + encodeURIComponent('تم حفظ بيانات ' + name + '.'));
});

router.post('/team/doctors/:id/active', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const doctor = db.prepare('SELECT * FROM doctors WHERE id = ? AND business_id = ?').get(Number(req.params.id), biz.id);
  if (!doctor) return res.redirect('/clinic/team?err=' + encodeURIComponent('الطبيب غير موجود.'));
  const active = String(req.body.active || '') === '1' ? 1 : 0;
  db.prepare('UPDATE doctors SET active = ? WHERE id = ?').run(active, doctor.id);
  if (!active) {
    // His booked patients are not moved and not cancelled; the desk decides.
    const affected = bookingLib.warnAffectedBookings(db, biz.id, doctor.id, 'doctor_inactive', { by: c.scope.name });
    return res.redirect('/clinic/team?ok=' + encodeURIComponent(
      `أوقفنا استقبال الحجز عند ${doctor.name}. حجوزاته السابقة باقية في السجل` +
      (affected.count ? `، و${affected.count} حجز قادم يحتاج قرار من الاستقبال.` : '.')
    ));
  }
  res.redirect('/clinic/team?ok=' + encodeURIComponent(`${doctor.name} رجع يستقبل الحجز.`));
});

// A doctor's week, edited on the doctor's own screen. The clinic's hours are
// the bound: a day the clinic is shut cannot be given to a doctor, and a shift
// that runs past closing is refused with the day named, not saved quietly.
router.post('/team/hours', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const doctorId = Number(req.body.doctor_id);
  const doctor = db.prepare('SELECT * FROM doctors WHERE id = ? AND business_id = ?').get(doctorId, biz.id);
  if (!doctor) return res.redirect('/clinic/team?err=' + encodeURIComponent('الطبيب غير موجود.'));
  const clinic = {};
  for (const row of platform.hours(db, biz.id)) clinic[row.weekday] = row;

  const save = [];
  const refused = [];
  for (let day = 0; day < 7; day += 1) {
    if (String(req.body['open_' + day] || '') !== '1') continue;
    const start = String(req.body['start_' + day] || '');
    const end = String(req.body['end_' + day] || '');
    const dayRow = clinic[day];
    const okTime = /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && start < end;
    if (!dayRow || !dayRow.isOpen || !okTime || start < dayRow.start || end > dayRow.end) {
      refused.push(AR_WEEKDAYS[day]);
      continue;
    }
    save.push([day, start, end]);
  }

  // Nothing is written when any day is refused: a half-saved week is worse than
  // a week that did not change, and the message says which day to fix.
  if (refused.length) {
    return res.redirect('/clinic/team?err=' + encodeURIComponent('ما حفظت شي: ' + refused.join('، ') + ' — خارج دوام العيادة أو الوقت غير صحيح.'));
  }

  const write = db.transaction(() => {
    db.prepare('DELETE FROM doctor_hours WHERE doctor_id = ?').run(doctor.id);
    const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (const row of save) ins.run(doctor.id, row[0], row[1], row[2]);
  });
  write();

  const parts = [];
  if (save.length) parts.push('محفوظة ساعات ' + doctor.name + ' لأيام: ' + save.map((r) => AR_WEEKDAYS[r[0]]).join('، ') + '.');
  if (refused.length) parts.push('ما حفظت: ' + refused.join('، ') + ' — لأنها خارج دوام العيادة أو الوقت غير صحيح.');
  if (!save.length && !refused.length) parts.push('ما فيه أي يوم مفتوح لهذا الطبيب.');
  const flag = refused.length ? 'err=' : 'ok=';
  res.redirect('/clinic/team?' + flag + encodeURIComponent(parts.join(' ')));
});

/* ------------------------------- bookings ------------------------------- */

// Where a booking stands with the outside world, on the booking itself: the
// calendar event and the email that were made from it, and the reason when
// either failed. A booking with nothing connected shows nothing at all.
function syncChips(row) {
  const parts = [];
  const cal = String(row.calendar_state || 'off');
  if (cal === 'synced') parts.push('<span class="chip ok" title="التقويم محدّث">تقويم</span>');
  else if (cal === 'pending') parts.push('<span class="chip warn" title="جارٍ الإرسال للتقويم">تقويم …</span>');
  else if (cal === 'failed') parts.push(`<span class="chip err" title="${e(String(row.calendar_error || '').slice(0, 160))}">تقويم</span>`);
  const mail = String(row.email_state || 'off');
  if (mail === 'sent') parts.push('<span class="chip ok" title="وصلت رسالة البريد">بريد</span>');
  else if (mail === 'pending') parts.push('<span class="chip warn" title="جارٍ إرسال البريد">بريد …</span>');
  else if (mail === 'failed') parts.push(`<span class="chip err" title="${e(String(row.email_error || '').slice(0, 160))}">بريد</span>`);
  return parts.length ? parts.join(' ') : '<span class="muted">—</span>';
}

function bookingsView(c, view, tab, rows, counts, extra) {
  const { biz, today, db } = c;
  const seg = `<div class="seg">
    <a class="${view === 'list' ? 'on' : ''}" href="/clinic/bookings?tab=${e(tab)}&view=list">قائمة</a>
    <a class="${view === 'day' ? 'on' : ''}" href="/clinic/bookings?tab=${e(tab)}&view=day">يوم</a>
    <a class="${view === 'week' ? 'on' : ''}" href="/clinic/bookings?tab=${e(tab)}&view=week">أسبوع</a>
  </div>`;

  if (view === 'list') {
    const body = rows.length
      ? `<table class="tbl"><thead><tr><th>المريض</th><th>الخدمة</th><th>الموعد</th><th>السعر</th><th>الحالة</th><th>المزامنة</th><th>إجراءات</th></tr></thead><tbody data-stagger>${rows.map((row) => `<tr>
          <td><div class="cell"><span class="ava">${e(String(row.patient_name || '؟').slice(0, 1))}</span><b>${e(row.patient_name)}</b></div></td>
          <td>${e(row.service_name)}</td>
          <td>${e(whenLabel(row.start_at, today))}</td>
          <td class="svc-price">${e(num(row.price))}</td>
          <td>${statusChip(row.status)}</td>
          <td>${syncChips(row)}</td>
          <td>${row.status === 'pending'
            ? `<form method="post" action="/clinic/bookings/${row.id}/confirm"><button class="btn btn-sm" type="submit">تأكيد</button></form>`
            : `<a class="btn btn-sm btn-ghost" href="/clinic/bookings?view=day&date=${e(row.start_at.slice(0, 10))}">اليوم</a>`}</td>
        </tr>`).join('')}</tbody></table>`
      : `<div class="empty fill"><span class="eic">◇</span><b>${tab === 'pending' ? 'لا حجوزات بانتظار التأكيد' : tab === 'cancelled' ? 'لا حجوزات ملغاة' : 'لا حجوزات في هذه القائمة'}</b><p>كل حجز يسجّله البوت أو الاستقبال يظهر هنا بحالته.</p></div>`;
    return { seg, table: body };
  }

  if (view === 'day') {
    const date = extra.date;
    const day = platform.dayView(db, biz.id, date);
    const week = platform.weekOf(db, biz.id, date);
    const strip = `<div class="wkstrip">${week.map((d) => `<a class="wkd${d.isToday ? ' on' : ''}${d.closed ? ' off' : ''}" href="/clinic/bookings?view=day&date=${e(d.date)}"><b>${e(AR_WEEKDAYS[weekdayOf(d.date)])}</b><span>${e(d.date.slice(8, 10))}</span><i>${e(num(d.count))}</i></a>`).join('')}</div>`;
    const timeline = day.bookings.length
      ? `<table class="tbl"><thead><tr><th>الوقت</th><th>المريض</th><th>الخدمة</th><th>الطبيب</th><th>الحالة</th></tr></thead><tbody>${day.bookings.map((row) => `<tr>
          <td class="num">${e(row.start_at.slice(11, 16))}</td>
          <td><div class="cell"><span class="ava">${e(String(row.patient_name || '؟').slice(0, 1))}</span><b>${e(row.patient_name)}</b></div></td>
          <td>${e(row.service_name)}</td>
          <td>${e(row.doctor_name)}</td>
          <td>${statusChip(row.status)}</td>
        </tr>`).join('')}</tbody></table>`
      : `<div class="empty fill"><b>لا حجوزات في ${e(day.dateLabel)}</b><p>اختر يومًا آخر من الشريط، أو أضف حجزًا يدويًا.</p></div>`;
    return { seg, table: strip + `<div style="padding:12px 0 0">${timeline}</div>` };
  }

  const week = platform.weekOf(db, biz.id, extra.date);
  const all = db.prepare(
    `SELECT b.*, s.name AS service_name, d.name AS doctor_name FROM bookings b
       JOIN services s ON s.id = b.service_id JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? AND b.start_at >= ? AND b.start_at <= ?
        AND b.status NOT IN ('cancelled','canceled','no_show','noshow')
      ORDER BY b.start_at`
  ).all(biz.id, week[0].date + ' 00:00', week[6].date + ' 23:59');
  const blocks = week.map((d) => {
    const mine = all.filter((row) => row.start_at.slice(0, 10) === d.date);
    return `<div class="panel-row"><b>${e(AR_WEEKDAYS[weekdayOf(d.date)])} ${e(d.date.slice(8, 10))}/${e(d.date.slice(5, 7))}</b>
      <span class="v">${mine.length ? mine.map((row) => row.start_at.slice(11, 16) + ' ' + row.patient_name).join(' · ') : 'لا حجوزات'}</span>
      <span class="chip neu">${e(num(mine.length))}</span></div>`;
  }).join('');
  return { seg, table: `<div class="panel-list">${blocks}</div>` };
}

router.get('/bookings', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, today } = c;
  const view = ['list', 'day', 'week'].includes(String(req.query.view)) ? String(req.query.view) : 'list';
  const tab = ['upcoming', 'pending', 'past', 'cancelled'].includes(String(req.query.tab)) ? String(req.query.tab) : 'upcoming';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today;

  const notCancelled = "status NOT IN ('cancelled','canceled','no_show','noshow')";
  const counts = {
    upcoming: db.prepare(`SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at >= ? AND ${notCancelled}`).get(biz.id, today + ' 00:00').c,
    pending: db.prepare("SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND status = 'pending'").get(biz.id).c,
    past: db.prepare(`SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at < ? AND ${notCancelled}`).get(biz.id, today + ' 00:00').c,
    cancelled: db.prepare("SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND status IN ('cancelled','canceled','no_show','noshow')").get(biz.id).c,
  };

  let rows = [];
  if (view === 'list') {
    if (tab === 'upcoming') rows = platform.bookingRows(db, biz.id, { from: today });
    else if (tab === 'pending') rows = platform.bookingRows(db, biz.id, { status: 'pending' });
    else if (tab === 'past') rows = platform.bookingRows(db, biz.id, { to: addDays(today, -1) }).reverse();
    else rows = platform.bookingRows(db, biz.id, { status: 'cancelled' }).reverse();
  }

  const todayCount = db.prepare(
    `SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND ${notCancelled}`
  ).get(biz.id, today + '%').c;
  const week = platform.weekOf(db, biz.id, today);
  const weekCount = week.reduce((total, day) => total + day.count, 0);

  const tabs = `<div class="tabs inset">${[
    { key: 'upcoming', label: 'القادمة', count: counts.upcoming },
    { key: 'pending', label: 'بانتظار التأكيد', count: counts.pending },
    { key: 'past', label: 'السابقة', count: counts.past },
    { key: 'cancelled', label: 'الملغاة', count: counts.cancelled },
  ].map((item) => `<a class="tab${item.key === tab ? ' is-active' : ''}" href="/clinic/bookings?tab=${item.key}&view=${e(view)}">${e(item.label)}<span class="tab-count">${e(num(item.count))}</span></a>`).join('')}</div>`;

  const { seg, table } = bookingsView(c, view, tab, rows, counts, { date });

  const manual = req.query.new ? `<form class="card" method="post" action="/clinic/bookings">
      <div class="card-h"><h3>حجز يدوي</h3><span class="sub">يُسجَّل بحالة مؤكد ويحجب الموعد في البوت</span></div>
      <div class="card-b"><div class="row2">
        <div class="fld"><label>اسم المريض</label><input class="in" name="patient_name" required></div>
        <div class="fld"><label>رقم الجوال</label><input class="in" name="patient_phone" required placeholder="05xxxxxxxx"></div>
        <div class="fld"><label>الخدمة</label><select class="in" name="service_id">${platform.services(db, biz.id).filter((row) => row.active).map((row) => `<option value="${e(String(row.id))}">${e(row.name)}</option>`).join('')}</select></div>
        <div class="fld"><label>الطبيب</label><select class="in" name="doctor_id">${db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(biz.id).map((row) => `<option value="${e(String(row.id))}">${e(row.name)}</option>`).join('')}</select></div>
        <div class="fld"><label>التاريخ</label>${dateAr('date', today)}</div>
        <div class="fld"><label>الوقت</label>${timeAr('time', '18:00')}</div>
      </div></div>
      <div class="pager"><button class="btn btn-sm" type="submit">حفظ الحجز</button><a class="btn btn-sm btn-ghost" href="/clinic/bookings">إلغاء</a></div>
    </form>` : '';

  const body = manual + `<section class="card fill">
      ${tabs}
      <div class="toolbar">${seg}<span style="margin-inline-start:auto;font-size:11.5px;color:var(--muted)">${e(num(todayCount))} ${e(i18n.arNoun(todayCount, 'booking'))} اليوم · ${e(num(weekCount))} هذا الأسبوع</span></div>
      <div class="fill-body">${table}</div>
    </section>`;

  res.send(page(c, {
    active: 'bookings',
    title: 'الحجوزات',
    subtitle: `${num(todayCount)} ${i18n.arNoun(todayCount, 'booking')} اليوم · ${num(weekCount)} هذا الأسبوع`,
    actions: `<a class="btn btn-sm" href="/clinic/bookings?new=1">حجز يدوي</a>`,
    body: flash(req) + body,
  }));
});

router.post('/bookings', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const name = String(req.body.patient_name || '').trim();
  const phone = String(req.body.patient_phone || '').trim();
  const date = String(req.body.date || '');
  const time = String(req.body.time || '');
  const service = db.prepare('SELECT * FROM services WHERE id = ? AND business_id = ?').get(Number(req.body.service_id), biz.id);
  const doctor = db.prepare('SELECT * FROM doctors WHERE id = ? AND business_id = ?').get(Number(req.body.doctor_id), biz.id);
  const fail = (message) => res.redirect('/clinic/bookings?new=1&err=' + encodeURIComponent(message));
  if (!name || !phone) return fail('اسم المريض ورقمه مطلوبان.');
  if (!service || !doctor) return fail('اختر خدمة وطبيبًا من القائمة.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return fail('التاريخ والوقت غير صحيحين.');
  const startAt = date + ' ' + time;
  const endAt = fromMinutes(toMinutes(time) + Number(service.duration_minutes || 30));
  const clash = db.prepare("SELECT id FROM bookings WHERE doctor_id = ? AND start_at = ? AND status = 'confirmed'").get(doctor.id, startAt);
  if (clash) return fail('هذا الموعد محجوز عند نفس الطبيب. اختر وقتًا آخر.');
  const made = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', 'manual')`
  ).run(biz.id, doctor.id, service.id, name, phone, startAt, date + ' ' + endAt);
  // The same first line every other creation writes, so a booking made at the
  // desk is not the one appointment with no history.
  bookingLib.logEvent(db, {
    businessId: biz.id, bookingId: made.lastInsertRowid, kind: 'created',
    actor: c.scope.name || 'الاستقبال',
    detail: `${service.name} مع ${doctor.name} · ${startAt.slice(0, 10)} ${startAt.slice(11, 16)} · مؤكد من أول لحظة · المصدر: إدخال يدوي من العيادة`,
  });
  res.redirect('/clinic/bookings?ok=' + encodeURIComponent('سُجّل الحجز وأصبح الموعد محجوزًا في البوت.'));
});

// One tap closes a hold here too, through the same path as every other screen:
// the row is confirmed first, the patient is told second, and a slot the doctor
// no longer covers is refused instead of promised.
router.post('/bookings/:id/confirm', async (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  const row = db.prepare('SELECT * FROM bookings WHERE id = ? AND business_id = ?').get(Number(req.params.id), biz.id);
  if (!row) return res.redirect('/clinic/bookings?err=' + encodeURIComponent('الحجز غير موجود.'));
  const out = await bookingLib.confirmBooking(db, {
    id: row.id, businessId: biz.id, staffName: scope.name, staffId: scope.staffId,
  });
  if (!out.ok) {
    const why = out.error === 'closed' ? 'هذا الحجز ملغى أو انتهى، ما ينفع تأكيده.'
      : out.error === 'outside_hours' ? 'وقت الحجز صار خارج ساعات دوام الطبيب. انقله لوقت متاح قبل التأكيد.'
      : out.error === 'day_off' ? 'هذا اليوم صار إجازة للطبيب. انقل الحجز قبل التأكيد.'
      : out.error === 'doctor_inactive' ? 'الطبيب موقوف، فما ينفع تأكيد حجوزاته.'
      : 'ما قدرنا نأكد الحجز.';
    return res.redirect('/clinic/bookings?tab=pending&err=' + encodeURIComponent(why));
  }
  db.prepare("INSERT INTO channel_events (business_id, kind, detail, created_at) VALUES (?, 'booking', ?, datetime('now'))")
    .run(biz.id, 'تأكيد يدوي للحجز ' + row.id);
  let said = 'تم تأكيد الحجز.';
  if (out.sent && out.sent.ok) said += ' ووصل المريض التأكيد على الواتساب.';
  else said += ' لكن ما وصل المريض تأكيد — راجعه من المحادثة.';
  res.redirect('/clinic/bookings?tab=pending&ok=' + encodeURIComponent(said));
});

// The clinic's own policy for a hold nobody confirmed: how long it waits, when
// the desk hears about it, and whether the slot frees itself after the patient
// has been told. Zero hours means it never frees itself.

/* --------------------------- history and restore -------------------------- */
// What changed, by whom, with the old value next to the new one, and one way
// back: a bot version shown field by field before anything is restored.

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

// 2026-12-08 11:49 reads as August in an Arabic line; «8 ديسمبر 2026، 11:49»
// cannot be misread.
function stampAr(value) {
  const raw = String(value || '').trim();
  const hit = /^(\d{4})-(\d{2})-(\d{2})[ T]?(\d{2}:\d{2})?/.exec(raw);
  if (!hit) return raw;
  const day = Number(hit[3]);
  const month = AR_MONTHS[Number(hit[2]) - 1] || '';
  return day + ' ' + month + ' ' + hit[1] + (hit[4] ? '، ' + hit[4] : '');
}

const HISTORY_LABELS = {
  botName: 'اسم البوت', greeting: 'رسالة الترحيب', notes: 'ملاحظات البوت', abilities: 'القدرات',
  tone: 'الأسلوب', dialect: 'اللهجة', replyLength: 'طول الرد', useEmoji: 'الإيموجي',
  afterHours: 'خارج الدوام', silenceMinutes: 'مدة الصمت', handoffAfter: 'التحويل بعد',
  personaId: 'الشخصية', botEnabled: 'تشغيل البوت',
};

router.get('/history', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  const audit = require('../lib/audit');
  const botconfig = require('../lib/botconfig');
  const area = String(req.query.area || '');
  const rows = audit.recent(db, biz.id, { area: area || undefined, limit: 100 });
  const areas = Object.keys(audit.AREAS).map((key) =>
    `<option value="${e(key)}"${key === area ? ' selected' : ''}>${e(audit.AREAS[key])}</option>`).join('');

  const body = rows.length
    ? rows.map((row) => `<tr>
        <td>${e(stampAr(row.created_at))}</td>
        <td>${e(row.actor || '')}</td>
        <td>${e(row.areaLabel)}</td>
        <td>${e(row.field)}</td>
        <td>${row.old_value ? e(row.old_value) : '<span class="muted">—</span>'}</td>
        <td>${row.new_value ? e(row.new_value) : '<span class="muted">—</span>'}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" class="muted">ما فيه تغييرات مسجّلة بعد.</td></tr>';

  const versions = botconfig.versions(db, biz.id).map((v) => `<tr>
      <td>${e(stampAr(v.created_at))}</td>
      <td>${e(v.created_by || '')}</td>
      <td>${e(v.summary || '')}</td>
      <td><a class="btn btn-sm btn-ghost" href="/clinic/history/restore/${e(String(v.id))}">شوف النسخة</a></td>
    </tr>`).join('');

  res.send(page(c, {
    title: 'سجل التغييرات',
    subtitle: 'مين غيّر إيه، والقيمة القديمة جنب الجديدة',
    active: 'settings',
    body: `${flash(req)}
    <section class="card"><div class="card-h"><h3>التغييرات</h3>
      <form method="get" action="/clinic/history" class="btn-row">
        <select class="input" name="area" onchange="this.form.submit()"><option value="">كل الأنواع</option>${areas}</select>
      </form></div>
      <div class="card-b"><div class="table-scroll"><table class="table">
        <thead><tr><th>الوقت</th><th>مين</th><th>النوع</th><th>الحقل</th><th>قبل</th><th>بعد</th></tr></thead>
        <tbody>${body}</tbody></table></div></div></section>
    <section class="card"><div class="card-h"><h3>نسخ إعدادات البوت</h3></div>
      <div class="card-b">${versions ? `<div class="table-scroll"><table class="table">
        <thead><tr><th>الوقت</th><th>مين</th><th>الملخص</th><th></th></tr></thead>
        <tbody>${versions}</tbody></table></div>` : '<div class="empty">ما فيه نسخ محفوظة بعد.</div>'}</div></section>`,
  }));
});

// Step one of the restore: show what going back would change, field by field.
router.get('/history/restore/:id', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const botconfig = require('../lib/botconfig');
  const audit = require('../lib/audit');
  const version = botconfig.getVersion(db, Number(req.params.id));
  if (!version || version.business_id !== biz.id) return res.redirect('/clinic/history?err=' + encodeURIComponent('ما لقينا النسخة.'));
  const snapshot = JSON.parse(version.snapshot || '{}');
  const current = botconfig.getConfig(db, biz.id);
  const entries = audit.diff(
    Object.keys(HISTORY_LABELS).reduce((out, key) => Object.assign(out, { [key]: current[key] }), {}),
    snapshot,
    HISTORY_LABELS
  );
  const rows = entries.length
    ? entries.map((entry) => `<tr><td>${e(entry.field)}</td><td>${e(String(entry.old))}</td><td>${e(String(entry.new))}</td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">الإعدادات الحالية هي نفسها في هذي النسخة، فالرجوع ما راح يغيّر شي.</td></tr>';
  res.send(page(c, {
    title: 'الرجوع لنسخة',
    subtitle: 'شوف الفرق قبل ما ترجع',
    active: 'settings',
    body: `${flash(req)}
    <section class="card"><div class="card-h"><h3>النسخة ${e(stampAr(version.created_at))}</h3></div>
      <div class="card-b">
        <p class="muted">${e(version.summary || '')} — كتبها ${e(version.created_by || '')}.</p>
        <div class="table-scroll"><table class="table">
          <thead><tr><th>الحقل</th><th>الحالي</th><th>اللي راح يصير</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        <div class="btn-row" style="margin-top:12px">
          <form method="post" action="/clinic/history/restore/${e(String(version.id))}">
            <button class="btn" type="submit"${entries.length ? '' : ' disabled'}>رجّع هذي النسخة</button>
          </form>
          <a class="btn btn-ghost" href="/clinic/history">إلغاء</a>
        </div>
      </div></section>`,
  }));
});

// Step two: the restore itself. Nothing happens until this is posted.
router.post('/history/restore/:id', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  const botconfig = require('../lib/botconfig');
  const audit = require('../lib/audit');
  const version = botconfig.getVersion(db, Number(req.params.id));
  if (!version || version.business_id !== biz.id) return res.redirect('/clinic/history?err=' + encodeURIComponent('ما لقينا النسخة.'));
  const before = botconfig.getConfig(db, biz.id);
  const out = botconfig.restoreVersion(db, version.id, biz.id, scope.name);
  const after = botconfig.getConfig(db, biz.id);
  audit.record(db, biz.id, 'bot', audit.diff(
    Object.keys(HISTORY_LABELS).reduce((o, key) => Object.assign(o, { [key]: before[key] }), {}),
    Object.keys(HISTORY_LABELS).reduce((o, key) => Object.assign(o, { [key]: after[key] }), {}),
    HISTORY_LABELS
  ), scope.name);
  res.redirect('/clinic/history?ok=' + encodeURIComponent(out ? 'رجعنا الإعدادات لنسخة ' + stampAr(version.created_at) + '.' : 'ما قدرنا نرجع النسخة.'));
});

router.post('/hold-policy', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  const audit = require('../lib/audit');
  const before = db.prepare('SELECT * FROM businesses WHERE id = ?').get(biz.id);
  const hours = Math.max(0, Math.min(72, Number(req.body.hold_release_hours) || 0));
  const warn = Math.max(0, Math.min(72, Number(req.body.hold_warn_hours) || 0));
  const policy = String(req.body.hold_release_policy) === 'manual' ? 'manual' : 'auto';
  db.prepare('UPDATE businesses SET hold_release_hours = ?, hold_warn_hours = ?, hold_release_policy = ? WHERE id = ?')
    .run(hours, hours ? Math.min(warn, hours) : warn, policy, biz.id);
  const after = db.prepare('SELECT * FROM businesses WHERE id = ?').get(biz.id);
  audit.recordRowDiff(db, biz.id, 'settings', before, after, audit.SETTINGS_LABELS, scope.name);
  res.redirect('/clinic/settings?ok=' + encodeURIComponent('انحفظت سياسة الحجز الليلي.'));
});

/* -------------------------------- revenue ------------------------------- */

function barChart(series) {
  const max = Math.max(1, ...series.map((point) => Number(point.value) || 0));
  return '<div class="colchart">' + series.map((point) => {
    const value = Number(point.value) || 0;
    const height = value ? Math.max(4, Math.round((value / max) * 88)) : 0;
    return '<span class="col"><span class="col-track">' +
      '<i style="height:' + height + '%"></i></span>' +
      '<small>' + e(point.label) + '</small></span>';
  }).join('') + '</div>';
}

router.get('/revenue', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, today } = c;

  const monthFrom = platform.monthStart(today);
  const monthRows = bookingsBetween(db, biz.id, monthFrom, today);
  const monthLive = monthRows.filter((row) => !platform.isCanceled(row.status));
  const monthRevenue = monthLive.reduce((total, row) => total + Number(row.price || 0), 0);

  const prevEnd = addDays(monthFrom, -1);
  const prevStart = prevEnd.slice(0, 8) + '01';
  const prevRows = bookingsBetween(db, biz.id, prevStart, prevEnd);
  const prevLive = prevRows.filter((row) => !platform.isCanceled(row.status));
  const prevRevenue = prevLive.reduce((total, row) => total + Number(row.price || 0), 0);

  const cancelRate = monthRows.length ? (monthRows.length - monthLive.length) / monthRows.length * 100 : 0;
  const prevCancel = prevRows.length ? (prevRows.length - prevLive.length) / prevRows.length * 100 : 0;
  const avg = monthLive.length ? monthRevenue / monthLive.length : 0;

  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const end = addDays(today, -7 * i);
    const start = addDays(end, -6);
    const rows = bookingsBetween(db, biz.id, start, end).filter((row) => !platform.isCanceled(row.status));
    weeks.push({ label: start.slice(8, 10) + '/' + start.slice(5, 7), value: rows.reduce((total, row) => total + Number(row.price || 0), 0) });
  }

  const byService = new Map();
  const byDoctor = new Map();
  for (const row of monthLive) {
    const service = byService.get(row.service_name) || { name: row.service_name, count: 0, revenue: 0 };
    service.count += 1; service.revenue += Number(row.price || 0);
    byService.set(row.service_name, service);
    const doctor = byDoctor.get(row.doctor_name) || { name: row.doctor_name, count: 0, revenue: 0 };
    doctor.count += 1; doctor.revenue += Number(row.price || 0);
    byDoctor.set(row.doctor_name, doctor);
  }
  const services = [...byService.values()].sort((a, b) => b.revenue - a.revenue);
  const doctors = [...byDoctor.values()].sort((a, b) => b.revenue - a.revenue);
  const maxService = Math.max(1, ...services.map((row) => row.revenue));

  const days = [];
  for (let day = monthFrom; day <= today; day = addDays(day, 1)) {
    const rows = monthLive.filter((row) => row.start_at.slice(0, 10) === day);
    days.push({ day, count: rows.length, value: rows.reduce((total, row) => total + Number(row.price || 0), 0) });
  }
  const busiest = days.slice().sort((a, b) => b.value - a.value)[0];

  const kpis = readings([
    { label: 'الإيراد المتوقع', value: num(monthRevenue), unit: curLabel(biz), delta: pctOf(monthRevenue, prevRevenue) },
    { label: 'حجوزات الشهر', value: num(monthLive.length), delta: chipOf(monthLive.length, prevLive.length) },
    { label: 'متوسط قيمة الحجز', value: num(avg), unit: curLabel(biz) },
    { label: 'نسبة الإلغاء', value: cancelRate.toFixed(1), unit: '%', delta: prevRows.length ? { text: (cancelRate - prevCancel >= 0 ? '+' : '') + (cancelRate - prevCancel).toFixed(1), tone: cancelRate > prevCancel ? 'bad' : 'good' } : null },
  ]);

  const weekly = `<section class="card">
    <div class="card-h"><h3>الإيراد الأسبوعي</h3><span class="sub">${e(curLabel(biz))} · ثمانية أسابيع</span></div>
    <div class="card-b">${barChart(weeks)}</div>
  </section>`;

  const serviceCard = `<section class="card">
    <div class="card-h"><h3>الإيراد بالخدمة</h3><span class="sub">هذا الشهر</span></div>
    <div class="card-b">${services.length
      ? `<div class="panel-list">${services.map((row) => `<div class="panel-row"><b>${e(row.name)}</b>
          <div class="hbar wide"><span class="bar"><i style="width:${Math.round((row.revenue / maxService) * 100)}%"></i></span><span>${e(num(row.count))}</span></div>
          <span class="v">${e(money(row.revenue, biz))}</span></div>`).join('')}</div>`
      : '<div class="empty"><b>لا إيراد هذا الشهر بعد</b><p>حين تُسجَّل حجوزات مؤكدة، يظهر هنا إيراد كل خدمة.</p></div>'}</div>
  </section>`;

  const doctorCard = `<section class="card">
    <div class="card-h"><h3>الإيراد لكل طبيب</h3><span class="sub">هذا الشهر</span></div>
    <div class="card-b">${doctors.length
      ? `<div class="panel-list">${doctors.map((row) => `<div class="panel-row"><b>${e(row.name)}</b><span class="v">${e(num(row.count))} حجزًا</span><span class="v">${e(money(row.revenue, biz))}</span></div>`).join('')}</div>`
      : '<div class="empty"><b>لا بيانات بعد</b></div>'}</div>
  </section>`;

  const dailyRows = days.slice().reverse().slice(0, 14).map((row) => `<tr>
      <td>${e(formatDateAr(row.day))}</td>
      <td class="num">${e(num(row.count))}</td>
      <td class="num">${e(money(row.value, biz))}</td>
    </tr>`).join('');

  const daily = `<section class="card fill">
    <div class="card-h"><h3>الإيراد اليومي</h3><span class="sub">آخر ${e(num(Math.min(14, days.length)))} ${e(i18n.arNoun(Math.min(14, days.length), 'day'))}</span></div>
    <div class="fill-body"><table class="tbl"><thead><tr><th>اليوم</th><th>حجوزات</th><th>الإيراد</th></tr></thead><tbody>${dailyRows}</tbody></table></div>
    <div class="pager"><span>${busiest && busiest.value ? 'أفضل يوم: ' + e(formatDateAr(busiest.day)) + ' · ' + e(money(busiest.value, biz)) : 'لا إيراد مسجّل بعد'}</span></div>
  </section>`;

  const body = kpis + `<div class="row2 side-340">${weekly}<section class="card">
      <div class="card-h"><h3>ملخص الشهر</h3><span class="sub">${e(formatDateAr(monthFrom))} – ${e(formatDateAr(today))}</span></div>
      <div class="card-b"><div class="panel-list">
        <div class="panel-row"><b>حجوزات مؤكدة</b><span class="v">${e(num(monthLive.length))}</span></div>
        <div class="panel-row"><b>حجوزات ملغاة</b><span class="v">${e(num(monthRows.length - monthLive.length))}</span></div>
        <div class="panel-row"><b>أعلى خدمة إيرادًا</b><span class="v">${e(services[0] ? services[0].name : '—')}</span></div>
        <div class="panel-row"><b>الشهر السابق</b><span class="v">${e(money(prevRevenue, biz))}</span></div>
      </div></div>
    </section></div>
  <div class="row2">${serviceCard}${doctorCard}</div>
  ${daily}`;

  res.send(page(c, {
    active: 'revenue',
    title: 'الإيرادات والإحصاءات',
    subtitle: 'الإيراد المتوقع من الحجوزات المؤكدة · ' + formatDateAr(today),
    body: flash(req) + body,
  }));
});

/* ------------------------------- support -------------------------------- */

router.get('/support', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz } = c;
  const list = db.prepare(
    `SELECT t.*, (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS messages
       FROM tickets t WHERE t.business_id = ? ORDER BY t.id DESC`
  ).all(biz.id);

  // With no tickets yet, the space goes to the questions the bot could not
  // answer: that is what a clinic would have opened a ticket about.
  const gaps = db.prepare(
    `SELECT kind, topic, created_at FROM insight_events
      WHERE business_id = ? AND kind IN ('unsure', 'unmet_service', 'unmet_insurance', 'unknown_doctor')
      ORDER BY id DESC LIMIT 6`
  ).all(biz.id);
  const GAP_LABEL = {
    unsure: 'سؤال ما عرف يجاوبه',
    unmet_service: 'خدمة مو موجودة',
    unmet_insurance: 'سؤال عن التأمين',
    unknown_doctor: 'طبيب غير موجود',
  };

  const rows = list.length
    ? `<div class="panel-list">${list.map((row) => `<div class="att-row">
        <div class="att-tx"><b>${e(row.subject)}</b><span>${e(row.code)} · ${e(row.created_at)} · ${e(num(row.messages))} ${e(i18n.arNoun(row.messages, 'message'))}</span></div>
        <span class="chip ${row.status === 'closed' ? 'neu' : row.status === 'open' ? 'acc' : 'warn'}">${e(row.status === 'closed' ? 'مغلق' : row.status === 'open' ? 'مفتوح' : 'قيد المتابعة')}</span>
      </div>`).join('')}</div>`
    : `<div class="panel-list">
        <div class="att-row"><div class="att-tx"><b>ما فتحت تذاكر بعد</b><span>لو صار شي، افتح تذكرة من النموذج ويسير هنا.</span></div></div>
        ${gaps.length ? gaps.map((row) => `<div class="att-row">
          <div class="att-tx"><b>${e(String(row.topic || '').slice(0, 70))}</b><span>${e(GAP_LABEL[row.kind] || row.kind)} · ${e(staff.agoLabel(row.created_at))}</span></div>
          <span class="chip warn">يفتح تذكرة؟</span>
        </div>`).join('') : ''}
      </div>`;

  const needs = db.prepare("SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'needs'").get(biz.id).c;
  const openHandoffs = db.prepare("SELECT COUNT(*) c FROM handoffs WHERE business_id = ? AND status = 'open'").get(biz.id).c;
  const openTickets = list.filter((row) => row.status !== 'closed').length;
  const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(biz.id);
  const subscription = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(biz.id);
  const recentHandoffs = db.prepare(
    `SELECT customer_name, customer_phone, reason, created_at FROM handoffs
      WHERE business_id = ? ORDER BY id DESC LIMIT 4`
  ).all(biz.id);

  const handoffRows = recentHandoffs.length
    ? recentHandoffs.map((row) => `<div class="att-row">
        <div class="att-tx"><b>${e(row.customer_name || row.customer_phone || 'زائر')}</b><span>${e(row.reason || 'طلب موظف')}</span></div>
        <span class="chip warn">${e(staff.agoLabel(row.created_at))}</span>
      </div>`).join('')
    : '<div class="empty"><b>ما فيه تحويلات</b><p>لو البوت ما عرف يجاوب، تظهر المحادثة هنا ومعها السبب.</p></div>';

  const body = `<div class="row2 side-340">
    <section class="card${list.length ? '' : ' fill'}"><div class="card-h"><h3>تذاكرك</h3><span class="sub">${e(num(list.length))} تذكرة · ${e(num(openTickets))} مفتوحة</span></div>
      <div class="card-b"${list.length ? '' : ' style="justify-content:center;flex:1"'}>${rows}</div>
      <div class="pager"><span>الدعم يرد على التذاكر من منصة بوت ستوديو</span></div>
    </section>
    <div class="sidecards">
      <form class="card" method="post" action="/clinic/support">
        <div class="card-h"><h3>تذكرة جديدة</h3></div>
        <div class="card-b">
          <div class="fld"><label>الموضوع</label><input class="in" name="subject" required placeholder="مثال: البوت لا يذكر خدمة الزراعة"></div>
          <div class="fld" style="margin-top:10px"><label>التفاصيل</label><textarea class="in" name="body" rows="5" required placeholder="ماذا حدث، ومتى، ومع أي مريض؟"></textarea></div>
        </div>
        <div class="pager"><button class="btn btn-sm" type="submit">إرسال التذكرة</button></div>
      </form>
      <section class="card"><div class="card-h"><h3>حالة النظام</h3></div>
        <div class="card-b"><div class="panel-list">
          <div class="panel-row"><b>قناة واتساب</b>${channel && channel.status === 'connected' ? '<span class="chip ok">متصلة</span>' : '<span class="chip warn">غير متصلة</span>'}</div>
          <div class="panel-row"><b>الخطة</b><span class="v">${e(subscription ? planAr(subscription.plan_key) : '—')} · ${e(subscription ? subStatusAr(subscription.status) : '—')}</span></div>
          <div class="panel-row"><b>محادثات تحتاج تدخل</b><span class="v">${e(num(needs))}</span></div>
          <div class="panel-row"><b>تحويلات مفتوحة</b><span class="v">${e(num(openHandoffs))}</span></div>
        </div></div>
        <div class="card-f"><a href="/clinic/settings">الإعدادات والاشتراك</a></div>
      </section>
    </div>
  </div>
  <div class="row2">
    <section class="card"><div class="card-h"><h3>يحتاج تدخل الآن</h3><span class="sub">آخر ${e(num(recentHandoffs.length))} تحويل</span></div>
      <div class="card-b">${handoffRows}</div>
      <div class="card-f"><a href="/inbox?status=needs">افتح المحادثات</a></div>
    </section>
    <section class="card"><div class="card-h"><h3>قبل ما تفتح تذكرة</h3><span class="sub">أغلب المشاكل تنحل من هنا</span></div>
      <div class="card-b"><div class="panel-list">
        <div class="panel-row"><b>البوت ما يذكر خدمة أو سعر</b><a href="/clinic/services">أضف الخدمة وسعرها</a></div>
        <div class="panel-row"><b>يسأل عن التأمين ويحوّل</b><a href="/bot?tab=knows">اكتب التأمين المقبول</a></div>
        <div class="panel-row"><b>مواعيد مو موجودة أو غلط</b><a href="/clinic/hours">راجع الدوام والإجازات</a></div>
        <div class="panel-row"><b>يرد بأسلوب ما يناسبك</b><a href="/bot?tab=style">اضبط الأسلوب واللهجة</a></div>
      </div></div>
      <div class="card-f"><a href="/bot">محرر البوت</a></div>
    </section>
  </div>`;

  res.send(page(c, {
    active: 'support',
    title: 'الدعم الفني',
    subtitle: 'تذاكرك مع منصة بوت ستوديو',
    body: flash(req) + body,
  }));
});

router.post('/support', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  const subject = String(req.body.subject || '').trim();
  const text = String(req.body.body || '').trim();
  if (!subject || !text) return res.redirect('/clinic/support?err=' + encodeURIComponent('الموضوع والتفاصيل مطلوبان.'));
  const code = 'T-' + String(Date.now()).slice(-6);
  const create = db.transaction(() => {
    const id = db.prepare("INSERT INTO tickets (code, business_id, subject, status, priority, opened_by) VALUES (?, ?, ?, 'open', 'normal', ?)")
      .run(code, biz.id, subject, scope.name).lastInsertRowid;
    db.prepare("INSERT INTO ticket_messages (ticket_id, role, author, body) VALUES (?, 'in', ?, ?)").run(id, scope.name, text);
    return id;
  });
  create();
  res.redirect('/clinic/support?ok=' + encodeURIComponent('فتحنا التذكرة ' + code + '.'));
});

/* ------------------------------- settings ------------------------------- */

router.get('/settings', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, lang } = c;
  const T = (text) => i18n.t(lang, text);
  const clock = (v) => (lang === 'en' ? i18n.timeEn(v) : formatTimeAr(v));
  const subscription = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(biz.id);
  const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(biz.id);

  const hourRows = db.prepare(
    'SELECT weekday, is_open, start_time, end_time FROM business_hours WHERE business_id = ? ORDER BY weekday'
  ).all(biz.id);
  const hoursPanel = hourRows.length
    ? hourRows.map((row) => `<div class="panel-row"><b>${e(T(AR_WEEKDAYS[row.weekday]))}</b><span class="v mono">${row.is_open ? e(clock(row.start_time)) + ' - ' + e(clock(row.end_time)) : e(T('إجازة'))}</span></div>`).join('')
    : '<div class="empty"><b>' + e(T('الدوام ما انحدد')) + '</b><p>' + e(T('اضبط ساعات العيادة ليحجز البوت في الأوقات الصح.')) + '</p></div>';
  const lastHandoff = db.prepare(
    'SELECT customer_name, customer_phone, reason, created_at FROM handoffs WHERE business_id = ? ORDER BY id DESC LIMIT 1'
  ).get(biz.id);
  const lastBooking = db.prepare(
    'SELECT patient_name, start_at FROM bookings WHERE business_id = ? ORDER BY id DESC LIMIT 1'
  ).get(biz.id);
  const teamCount = db.prepare('SELECT COUNT(*) c FROM doctors WHERE business_id = ? AND active = 1').get(biz.id).c;

  const body = `<div class="row2 side-340">
    <div class="sidecards">
    <section class="card">
      <div class="card-h"><h3>${e(T('بيانات المنشأة'))}</h3></div>
      <div class="card-b"><div class="panel-list">
        <div class="panel-row"><b>${e(T('الاسم'))}</b><span class="v">${e(biz.name)}</span></div>
        <div class="panel-row"><b>${e(T('الرقم التسلسلي'))}</b><span class="v mono">${e(biz.serial)}</span></div>
        <div class="panel-row"><b>${e(T('المدينة'))}</b><span class="v">${e(biz.city || '—')}</span></div>
        <div class="panel-row"><b>${e(T('رقم واتساب المنشأة'))}</b><span class="v mono">${e(biz.whatsapp || '—')}</span></div>
        <div class="panel-row"><b>${e(T('المنطقة الزمنية'))}</b><span class="v">${e(biz.timezone)}</span></div>
        <div class="panel-row"><b>${e(T('اسم البوت'))}</b><span class="v">${e(biz.bot_name)}</span></div>
      </div></div>
      <div class="card-f"><a href="/portal">${e(T('فتح بوابة العيادة القديمة'))}</a></div>
    </section>
    <form class="card" method="post" action="/clinic/settings">
      <div class="card-h"><h3>${e(T('التأمين والملاحظات ورسالة التأكيد'))}</h3><span class="sub">${e(T('البوت يجاوب منها حرفيًا'))}</span></div>
      <div class="card-b">
        <div class="fld"><label>${e(T('شركات التأمين المقبولة'))}</label>
          <textarea class="in" name="insurance_info" rows="3" placeholder="${e(T('مثال: نتعامل مع بوبا وتكافل الراجحي وتعاونية. ميدغلف وملاذ ما نتعامل معهم.'))}">${e(biz.insurance_info || '')}</textarea>
          <span class="hint">${e(T('لو تركته فاضي، البوت يقول إنه ما عنده علم ويحوّل المريض للاستقبال بدل ما يخمّن.'))}</span></div>
        <div class="fld" style="margin-top:10px"><label>${e(T('ملاحظات العيادة'))}</label>
          <textarea class="in" name="bot_notes" rows="3" placeholder="${e(T('مثال: ما نحجز لأطفال أقل من 6 سنوات بدون موافقة ولي الأمر.'))}">${e(biz.bot_notes || '')}</textarea></div>
        <div class="fld" style="margin-top:10px"><label>${e(T('الحضور قبل الموعد (دقيقة)'))}</label>
          <input class="in" name="arrive_minutes" dir="ltr" inputmode="numeric" value="${biz.arrive_minutes ? e(String(biz.arrive_minutes)) : ''}" placeholder="${e(T('مثال: 10'))}">
          <span class="hint">${e(T('يظهر في رسالة التأكيد. لو تركته فاضي، التأكيد ما يذكر وقت الحضور.'))}</span></div>
        <div class="fld" style="margin-top:10px"><label>${e(T('اللي يجهزه المريض'))}</label>
          <input class="in" name="bring_note" value="${e(biz.bring_note || '')}" placeholder="${e(T('مثال: بطاقتك وتقرير طبي سابق'))}">
          <span class="hint">${e(T('سطر واحد في رسالة التأكيد. لو تركته فاضي، التأكيد ما يذكر شي.'))}</span></div>
        <div class="fld" style="margin-top:10px"><label>${e(T('آخر وقت يسمح للمريض يغيّر موعده من الرابط (دقيقة قبل الموعد)'))}</label>
          <input class="in" name="change_cutoff_minutes" dir="ltr" inputmode="numeric" value="${biz.change_cutoff_minutes ? e(String(biz.change_cutoff_minutes)) : ''}" placeholder="${e(T('فاضي = لين حتى يبدأ الموعد'))}">
          <span class="hint">${e(T('لو تركته فاضي، رابط المريض يقدر يلغي أو يأجل لحد ما يبدأ الموعد. حط رقم لو تبي يقفل التغيير قبل الموعد بمدة.'))}</span></div>
      </div>
      <div class="pager"><button class="btn btn-sm" type="submit">${e(T('حفظ'))}</button></div>
    </form>
    <section class="card"><div class="card-h"><h3>${e(T('تغيير البيانات الأساسية'))}</h3></div><div class="card-b">
      <p class="muted" style="font-size:12px;margin:0">${e(T('الاسم والرقم التسلسلي ورقم واتساب المنشأة تتغير من المنصة، لأن الرقم هو ما يُربط به البوت. افتح تذكرة من الدعم الفني وسيُحدَّث من هناك. التأمين والملاحظات فوق تقدر تعدّلها بنفسك.'))}</p>
    </div><div class="card-f"><a href="/clinic/support">${e(T('الدعم الفني'))}</a></div></section>
    </div>
    <div class="sidecards">
      <section class="card"><div class="card-h"><h3>${e(T('دوام العيادة'))}</h3><span class="sub">${e(lang === 'en' ? teamCount + (teamCount === 1 ? ' doctor' : ' doctors') : T('{n} طبيبًا').replace('{n}', num(teamCount)))}</span></div>
        <div class="card-b"><div class="panel-list">${hoursPanel}</div></div>
        <div class="card-f"><a href="/clinic/hours">${e(T('تعديل الساعات والخدمات'))}</a></div>
      </section>
      <form class="card" method="post" action="/clinic/hold-policy">
        <div class="card-h"><h3>${e(T('سياسة الحجز الليلي'))}</h3><span class="sub">${e(T('قبل ما ينفك حجز معلّق'))}</span></div>
        <div class="card-b">
          <div class="fld"><label>${e(T('مهلة انتظار تأكيد الحجز (ساعات)'))}</label>
            <input class="in" type="number" min="0" max="72" name="hold_release_hours" value="${e(String(Number(biz.hold_release_hours) || 0))}">
            <span class="hint">${e(T('صفر يعني الحجز ما ينفك تلقائيًا أبدًا.'))}</span></div>
          <div class="fld" style="margin-top:10px"><label>${e(T('تنبيه الاستقبال قبل انتهاء المهلة (ساعات)'))}</label>
            <input class="in" type="number" min="0" max="72" name="hold_warn_hours" value="${e(String(Number(biz.hold_warn_hours) || 0))}"></div>
          <div class="fld" style="margin-top:10px"><label>${e(T('عند انتهاء المهلة'))}</label>
            <select class="in" name="hold_release_policy">
              <option value="auto"${String(biz.hold_release_policy || 'auto') === 'auto' ? ' selected' : ''}>${e(T('ينفك تلقائيًا بعد تنبيه الاستقبال وإبلاغ المريض'))}</option>
              <option value="manual"${String(biz.hold_release_policy) === 'manual' ? ' selected' : ''}>${e(T('يبقى محفوظًا لين يقرر الاستقبال'))}</option>
            </select></div>
          <p class="hint" style="margin-top:8px">${e(T('في الحالتين: الحجز المؤكد ما ينلمس، والمريض يوصل له خبر قبل أي تحرير.'))}</p>
        </div>
        <div class="pager"><button class="btn btn-sm" type="submit">${e(T('حفظ السياسة'))}</button></div>
      </form>
      <section class="card"><div class="card-h"><h3>${e(T('آخر نشاط'))}</h3></div><div class="card-b"><div class="panel-list">
        <div class="panel-row"><b>${e(T('آخر حجز'))}</b><span class="v">${lastBooking ? e(lastBooking.patient_name) + ' · ' + e(lang === 'en' ? i18n.dateEn(lastBooking.start_at.slice(0, 10), true) + ' · ' + i18n.timeEn(lastBooking.start_at.slice(11, 16)) : formatDateAr(lastBooking.start_at.slice(0, 10)) + ' ' + formatTimeAr(lastBooking.start_at.slice(11, 16))) : '—'}</span></div>
        <div class="panel-row"><b>${e(T('آخر تحويل'))}</b><span class="v">${lastHandoff ? e(lastHandoff.reason || T('طلب موظف')) : '—'}</span></div>
        <div class="panel-row"><b>${e(T('المحادثات'))}</b><a href="/inbox">${e(T('افتح صندوق المحادثات'))}</a></div>
      </div></div></section>
      <section class="card"><div class="card-h"><h3>${e(T('الأمان'))}</h3></div><div class="card-b"><div class="panel-list">
        <div class="panel-row"><b>${e(T('الخطوة الثانية عند الدخول'))}</b><span class="v">${e(c.scope.staffId && mfa.status(db, c.scope.staffId).enrolled ? T('مفعّلة') : T('غير مفعّلة'))}</span></div>
      </div></div><div class="card-f"><a href="/clinic/security">${e(T('إعدادات الأمان'))}</a></div></section>
      <section class="card"><div class="card-h"><h3>${e(T('الاشتراك'))}</h3></div><div class="card-b"><div class="panel-list">
        <div class="panel-row"><b>${e(T('الخطة'))}</b><span class="v">${e(subscription ? planIn(subscription.plan_key, lang) : '—')}</span></div>
        <div class="panel-row"><b>${e(T('الحالة'))}</b><span class="v">${e(subscription ? subStatusIn(subscription.status, lang) : '—')}</span></div>
        <div class="panel-row"><b>${e(T('القناة'))}</b>${channel && channel.status === 'connected' ? '<span class="chip ok">' + e(T('متصلة')) + '</span>' : '<span class="chip warn">' + e(T('غير متصلة')) + '</span>'}</div>
      </div></div>
      <div class="card-f"><a href="/billing">${e(T('الفواتير والخطة'))}</a></div></section>
    </div>
  </div>`;

  res.send(page(c, {
    active: 'settings',
    title: 'الإعدادات',
    subtitle: 'بيانات العيادة والاشتراك',
    body: flash(req) + body,
  }));
});


router.post('/settings', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  const result = botconfig.saveConfig(db, biz.id, {
    insurance_info: req.body.insurance_info,
    bot_notes: req.body.bot_notes,
    arrive_minutes: req.body.arrive_minutes,
    bring_note: req.body.bring_note,
    change_cutoff_minutes: req.body.change_cutoff_minutes,
  }, scope.name);
  const message = result ? 'تم الحفظ: ' + result.summary : 'ما قدرنا نحفظ';
  res.redirect('/clinic/settings?ok=' + encodeURIComponent(message));
});

/* --------------------------- two-step sign-in --------------------------- */
// Offered, never forced: a clinic that never turns it on signs in exactly as
// before. The owner turns it on here, and the way out (ten recovery codes) is
// printed once, on its own step, before anything else on the screen.

const SECURITY_T = (c) => (text) => i18n.t(c.lang || 'ar', text);

function securityShell(c, req, body) {
  const T = SECURITY_T(c);
  return page(c, {
    active: 'settings',
    title: 'الأمان',
    subtitle: 'الدخول بحساب العيادة',
    body: flash(req) + body,
  });
}

router.get('/security', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, scope } = c;
  if (!scope.isOwner) return res.redirect('/clinic');
  const T = SECURITY_T(c);
  const st = scope.staffId ? mfa.status(db, scope.staffId) : { enrolled: false, pending: false, recoveryLeft: 0, enrolledAt: null };
  const body = `<section class="card">
    <div class="card-h"><h3>${e(T('الخطوة الثانية عند الدخول'))}</h3><span class="sub">${e(st.enrolled ? T('مفعّلة') : T('غير مفعّلة'))}</span></div>
    <div class="card-b">
      <p class="hint">${e(T('كود من تطبيق المصادقة على جوالك، بعد كلمة السر. اختيارية: لو ما فعّلتها، الدخول زي ما هو.'))}</p>
      ${st.enrolled
        ? `<div class="panel-list">
             <div class="panel-row"><b>${e(T('أكواد الاسترجاع الباقية'))}</b><span class="v mono">${st.recoveryLeft}</span></div>
           </div>
           <form method="post" action="/clinic/security/disable" style="margin-top:12px">
             <div class="fld"><label>${e(T('كلمة السر'))}</label><input class="in" type="password" name="password" autocomplete="current-password" required></div>
             <div class="fld" style="margin-top:8px"><label>${e(T('كود من التطبيق الحين'))}</label><input class="in mono" name="code" inputmode="numeric" placeholder="123456" required></div>
             <p class="hint">${e(T('الإيقاف يحتاج كلمة السر وكود حالي، عشان جلسة مسروقة ما تقدر تقفّل عليك حسابك.'))}</p>
             <div class="pager"><button class="btn btn-sm btn-ghost" type="submit">${e(T('إيقاف الخطوة الثانية'))}</button></div>
           </form>`
        : `<form method="post" action="/clinic/security/enrol"><div class="pager"><button class="btn" type="submit">${e(T('تفعيل الخطوة الثانية'))}</button></div></form>`}
    </div>
  </section>`;
  res.send(securityShell(c, req, body));
});

// Step one: the QR, and under it the text secret for a phone that cannot scan.
router.post('/security/enrol', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  if (!scope.isOwner || !scope.staffId) return res.redirect('/clinic');
  const T = SECURITY_T(c);
  const start = mfa.begin(db, scope.staffId, biz.serial);
  if (!start) return res.redirect('/clinic/security?err=' + encodeURIComponent(T('ما قدرنا نبدأ التفعيل.')));
  const body = `<section class="card">
    <div class="card-h"><h3>${e(T('امسح الكود'))}</h3></div>
    <div class="card-b" style="text-align:center">
      <div style="display:inline-block;background:#fff;padding:14px;border-radius:14px">${qr.svg(start.uri, { width: 220 })}</div>
      <p class="hint">${e(T('افتح تطبيق المصادقة على جوالك وامسح الكود.'))}</p>
      <p class="hint" style="margin-top:14px"><b>${e(T('ما قدرت تمسح؟ اكتب هذا السر في التطبيق بدل المسح:'))}</b></p>
      <div class="mono" dir="ltr" style="font-size:18px;letter-spacing:2px;margin:8px 0">${e(start.secret)}</div>
      <p class="hint">${e(T('هذا السر يظهر مرة وحدة، هنا. لا تنشره ولا تصوّره مع شيء يبان فيه حسابك.'))}</p>
    </div>
  </section>
  <form class="card" method="post" action="/clinic/security/confirm">
    <div class="card-h"><h3>${e(T('أكّد الكود'))}</h3></div>
    <div class="card-b">
      <div class="fld"><label>${e(T('الكود اللي يظهر في التطبيق الحين'))}</label><input class="in mono" name="code" inputmode="numeric" placeholder="123456" autocomplete="one-time-code" required autofocus></div>
      <p class="hint">${e(T('ما تنفعّل إلا بعد كود صحيح، عشان ما تقفّل نفسك برا الحساب.'))}</p>
      <div class="pager"><button class="btn" type="submit">${e(T('تفعيل'))}</button></div>
    </div>
  </form>`;
  res.send(securityShell(c, req, body));
});

// Step two: the codes. Their own screen, the save line above them, and a copy
// button beside them, not somewhere below where they scroll past.
router.post('/security/confirm', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, scope } = c;
  if (!scope.isOwner || !scope.staffId) return res.redirect('/clinic');
  const T = SECURITY_T(c);
  const out = mfa.confirm(db, scope.staffId, req.body.code);
  if (!out.ok) return res.redirect('/clinic/security?err=' + encodeURIComponent(T('الكود ما طابق. جرّب الكود اللي يظهر الحين في التطبيق.')));
  const list = out.recoveryCodes.map((code) => `<div class="mono" dir="ltr" style="font-size:16px;letter-spacing:1px">${e(code)}</div>`).join('');
  const body = `<section class="card">
    <div class="card-h"><h3>${e(T('أكواد الاسترجاع'))}</h3><span class="sub">${e(T('تظهر مرة وحدة'))}</span></div>
    <div class="card-b">
      <div class="notice notice-warn" style="margin-bottom:12px"><b>${e(T('احفظها الحين. ما تنعرض مرة ثانية.'))}</b>
        <p>${e(T('اطبعها أو حطها في مكان آمن برا الجوال. كل كود ينفع مرة وحدة لو الجوال ضاع أو التطبيق ما فتح.'))}</p></div>
      <div class="panel-list">${list}</div>
      <div class="pager" style="margin-top:12px">
        <button class="btn btn-sm" type="button" data-copy="${e(out.recoveryCodes.join('\n'))}" data-idle="${e(T('انسخ الأكواد'))}" data-copied="${e(T('تم النسخ'))}">${e(T('انسخ الأكواد'))}</button>
        <a class="btn btn-sm btn-ghost" href="/clinic/security">${e(T('خلصت، رجوع'))}</a>
      </div>
      <p class="hint">${e(T('الخطوة الثانية مفعّلة الآن. الدخول صار كلمة السر وكود.'))}</p>
      <script>
        document.querySelectorAll('[data-copy]').forEach(function (b) {
          b.addEventListener('click', function () {
            navigator.clipboard.writeText(b.getAttribute('data-copy'));
            b.textContent = b.getAttribute('data-copied');
            setTimeout(function () { b.textContent = b.getAttribute('data-idle'); }, 1400);
          });
        });
      </script>
    </div>
  </section>`;
  res.send(securityShell(c, req, body));
});

// Off needs the password and a live code: a stolen session cannot switch it off.
router.post('/security/disable', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  if (!scope.isOwner || !scope.staffId) return res.redirect('/clinic');
  const T = SECURITY_T(c);
  const proven = staff.loginWithPassword(db, biz.serial, String(req.body.password || ''));
  if (!proven.ok || Number(proven.staffId) !== Number(scope.staffId)) {
    return res.redirect('/clinic/security?err=' + encodeURIComponent(T('كلمة السر ما طابت.')));
  }
  const out = mfa.disable(db, scope.staffId, req.body.code);
  if (!out.ok) return res.redirect('/clinic/security?err=' + encodeURIComponent(T('ما انطفت: الكود ما طابق.')));
  res.redirect('/clinic/security?ok=' + encodeURIComponent(T('انطفت الخطوة الثانية، والدخول رجع بكلمة السر بس.')));
});

/* --------------------------- integrations ------------------------------- */
// What this clinic has connected to the outside world, and whether it works.
// The screen never claims more than the product knows: mail is one of three
// states, and the calendar says which route it is on and what it needs next.

function stateChip(state, error) {
  const map = {
    working: ['ok', 'يعمل'],
    unverified: ['warn', 'مضبوط، ما جرّبناه بعد'],
    not_configured: ['', 'غير مضبوط'],
    failing: ['err', 'فيه خطأ'],
    connected: ['ok', 'متصل'],
    error: ['err', 'خطأ'],
    off: ['', 'غير متصل'],
    pending: ['warn', 'قيد الإرسال'],
  };
  const pair = map[state] || ['', state];
  const title = error ? ` title="${e(String(error).slice(0, 200))}"` : '';
  return `<span class="chip ${pair[0]}"${title}>${e(pair[1])}</span>`;
}

router.get('/integrations', (req, res) => {
  const c = ctx(req, res); if (!c) return;
  const { db, biz, scope } = c;
  if (!scope.isOwner) return res.redirect('/clinic');

  const mailRow = integrations.connectable(db, biz.id, 'email', 'smtp');
  const mailState = mail.status(db, biz.id);
  const conf = mailEvents.settings(db, biz.id);
  const calRow = integrations.active(db, biz.id, 'calendar');
  const googleReady = calendar.configured();
  const testing = String(process.env.GOOGLE_OAUTH_TESTING || '') === 'true';
  const secret = (mailRow && mailRow.secret) || {};
  const calSecret = (calRow && calRow.secret) || {};

  const mailCard = `<section class="card">
    <div class="card-h"><h3>البريد الإلكتروني</h3><span class="sub">التأكيد والتذكير والإلغاء، من بريد العيادة</span>
      <div class="r">${stateChip(mailState.state, mailState.last_error)}</div></div>
    <div class="card-b">
      ${mailState.state === 'working' ? `<div class="banner ok" style="margin-bottom:10px"><div>آخر رسالة وصلت بنجاح من هذا العنوان:<span class="step-code">${e(mailState.sender ? mailState.sender.from : '')}</span></div></div>` : ''}
      ${mailState.state === 'failing' ? `<div class="banner err" style="margin-bottom:10px"><span>!</span><div>آخر محاولة فشلت، والحجوزات ما تأثرت — الرسالة بس ما طلعت. ردّ الخادم:<span class="step-code">${e(String(mailState.last_error || '').slice(0, 160))}</span></div></div>` : ''}
      ${mailState.state === 'unverified' ? '<div class="banner info" style="margin-bottom:10px"><div>الإعدادات محفوظة، وما أرسلنا رسالة فعلية بعد. جرّب الإرسال تحت.</div></div>' : ''}
      <form method="post" action="/clinic/integrations/email" class="form-grid" style="align-items:end">
        <label class="field"><span class="field-label">خادم SMTP</span><input class="input input-ltr" name="host" dir="ltr" value="${e(secret.host || '')}" placeholder="smtp.provider.com"></label>
        <label class="field"><span class="field-label">المنفذ</span><input class="input input-ltr" name="port" dir="ltr" value="${e(String(secret.port || 587))}"></label>
        <label class="field"><span class="field-label">المستخدم</span><input class="input input-ltr" name="user" dir="ltr" value="${e(secret.user || '')}" autocomplete="off"></label>
        <label class="field"><span class="field-label">كلمة المرور</span><input class="input input-ltr" name="pass" type="password" dir="ltr" placeholder="${secret.pass ? 'محفوظة — اتركها فاضية لتبقى' : ''}" autocomplete="new-password"></label>
        <label class="field"><span class="field-label">اسم المرسل</span><input class="input" name="from_name" value="${e(secret.from_name || biz.name)}"></label>
        <label class="field"><span class="field-label">بريد المرسل</span><input class="input input-ltr" name="from_address" dir="ltr" value="${e(secret.from_address || '')}" placeholder="clinic@example.com"></label>
        <label class="field"><span class="field-label">التذكير قبل الموعد (ساعات)</span><input class="input input-ltr" name="reminder_hours" dir="ltr" value="${e(String(conf.reminder_hours || 24))}"></label>
        <label class="field"><span class="field-label">بريد استقبال إشعارات الحجز</span><input class="input input-ltr" name="notify_address" dir="ltr" value="${e((mailRow && mailRow.meta && mailRow.meta.notify_address) || '')}" placeholder="front-desk@example.com"></label>
        <label class="field" style="grid-column:1/-1;display:flex;align-items:center;gap:8px;flex-direction:row"><input type="checkbox" name="notify" value="1" ${conf.notify ? 'checked' : ''}><span class="field-label" style="margin:0">أرسل إشعار حجز جديد لهذا البريد</span></label>
        <button class="btn btn-primary" type="submit" style="justify-self:start">حفظ إعدادات البريد</button>
      </form>
      <div class="row-actions" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <form method="post" action="/clinic/integrations/email/test"><input type="hidden" name="to" value="${e((mailRow && mailRow.account) || secret.from_address || '')}">
          <button class="btn btn-sm" type="submit">إرسال رسالة تجريبية</button></form>
        <form method="post" action="/clinic/integrations/email/disconnect"><button class="btn btn-sm btn-ghost" type="submit">فصل البريد</button></form>
      </div>
      <div class="hint-box" style="margin-top:10px">كلمة المرور تنحفظ مشفّرة، وما تُعرض على أي شاشة بعد الحفظ. البريد رسالة إضافية للتأكيد والتذكير، وتأكيد واتساب يبقى الأساسي.</div>
    </div></section>`;

  const saCard = `<section class="card">
    <div class="card-h"><h3>تقويم جوجل — مسار التجربة</h3><span class="sub">حساب خدمة تشاركه العيادة معنا، بدون موافقة أو مراجعة</span>
      <div class="r">${calRow && calRow.provider === 'google-service' ? stateChip(calRow.status, calRow.last_error) : stateChip('off')}</div></div>
    <div class="card-b">
      <ol class="steps" style="margin:0 0 12px;padding-inline-start:18px;font-size:12.5px;line-height:1.9">
        <li>افتح لوحة جوجل كلاود، وأنشئ مشروعًا جديدًا.
          <span class="step-code">Google Cloud Console</span></li>
        <li>من مكتبة الواجهات في المشروع، فعّل واجهة التقويم.
          <span class="step-code">Google Calendar API</span></li>
        <li>أنشئ حساب خدمة داخل المشروع، ثم أنشئ له مفتاحًا، ونزّل ملف المفتاح.
          <span class="step-code">JSON</span></li>
        <li>افتح ملف المفتاح وانسخ منه بريد حساب الخدمة، والصقه في خانة «بريد حساب الخدمة» أسفل الصفحة.
          <span class="step-code">client_email</span></li>
        <li>افتح إعدادات التقويم في تقويم جوجل، وأضف بريد حساب الخدمة نفسه بصلاحية التعديل على الأحداث.
          <span class="step-path">الإعدادات ← المشاركة ← إضافة أشخاص</span>
          <span class="step-code">client_email</span>
          <span class="step-path">الصلاحية المطلوبة: إجراء تغييرات على الأحداث</span></li>
        <li>ارجع لهذه الصفحة واضغط زر «اختبار التقويم». إذا رجع اسم التقويم، فالربط شغال.</li>
      </ol>
      <form method="post" action="/clinic/integrations/calendar/service" class="form-grid" style="align-items:end">
        <label class="field"><span class="field-label">بريد حساب الخدمة</span><input class="input input-ltr" name="client_email" dir="ltr" value="${e(calSecret.client_email || '')}" placeholder="bot@project.iam.gserviceaccount.com"></label>
        <label class="field"><span class="field-label">معرّف التقويم</span><input class="input input-ltr" name="calendar_id" dir="ltr" value="${e(calSecret.calendar_id || '')}" placeholder="clinic@group.calendar.google.com"></label>
        <label class="field" style="grid-column:1/-1"><span class="field-label">المفتاح الخاص (من ملف JSON)</span>
          <textarea class="input input-ltr" name="private_key" dir="ltr" rows="4" placeholder="${calSecret.private_key ? 'محفوظ — اتركه فاضيًا ليبقى' : '-----BEGIN PRIVATE KEY-----'}"></textarea></label>
        <button class="btn btn-primary" type="submit" style="justify-self:start">حفظ حساب الخدمة</button>
      </form>
      <div class="row-actions" style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
        <form method="post" action="/clinic/integrations/calendar/test"><button class="btn btn-sm" type="submit">اختبار التقويم</button></form>
        <form method="post" action="/clinic/integrations/calendar/disconnect"><button class="btn btn-sm btn-ghost" type="submit">فصل التقويم</button></form>
      </div>
      <div class="hint-box" style="margin-top:10px">هذا مسار تجريبي: يشتغل لعميل واحد أو عشرة بدون انتظار مراجعة. مسار OAuth تحت يحل محله بعد مراجعة جوجل، وبنفس السلوك من ناحية الحجز.</div>
    </div></section>`;

  const oauthCard = `<section class="card">
    <div class="card-h"><h3>تقويم جوجل — OAuth</h3><span class="sub">كل عيادة تربط حسابها بزر، بعد مراجعة جوجل</span>
      <div class="r">${calRow && calRow.provider === 'google' ? stateChip(calRow.status, calRow.last_error) : stateChip('off')}</div></div>
    <div class="card-b">
      ${testing ? '<div class="banner warn" style="margin-bottom:10px"><div>التطبيق في وضع الاختبار عند جوجل: الحساب لازم يكون في قائمة المستخدمين التجريبيين، وإلا راح ترفض جوجل الربط. صلاحية التقويم تحتاج مراجعة قبل الاستخدام التجاري.</div></div>' : ''}
      ${googleReady ? '<form method="get" action="/clinic/integrations/google/connect"><button class="btn btn-primary" type="submit">ربط حساب جوجل</button></form>'
        : '<div class="banner info"><div>غير مضبوط على هذه النسخة. المسار جاهز في الكود، ويحتاج مفتاحي مشروع جوجل في متغيرات البيئة:<span class="step-code">GOOGLE_CLIENT_ID</span><span class="step-code">GOOGLE_CLIENT_SECRET</span></div></div>'}
      <div class="hint-box" style="margin-top:10px">الفصل يلغي التفويض عند جوجل ويمسح التوكن من عندنا، وما يبقى أي أثر له في السجلات.</div>
    </div></section>`;

  const recent = mail.recent(db, biz.id, 6);
  const logCard = `<section class="card">
    <div class="card-h"><h3>آخر الرسائل</h3><span class="sub">كل محاولة، ونتيجتها كما رجّعها المزوّد</span></div>
    <div class="fill-body"><table class="tbl"><thead><tr><th>النوع</th><th>إلى</th><th>الحالة</th><th>الوقت</th></tr></thead>
      <tbody>${recent.length ? recent.map((r) => `<tr>
        <td>${e(r.kind)}</td><td class="code">${e(r.recipient)}</td>
        <td>${r.state === 'sent' ? '<span class="chip ok">تم</span>' : r.state === 'skipped' ? '<span class="chip">لا مرسل</span>' : `<span class="chip err">فشل</span> <small class="muted">${e(String(r.error || '').slice(0, 60))}</small>`}</td>
        <td class="num">${e(String(r.created_at || ''))}</td></tr>`).join('') : '<tr><td colspan="4" class="muted">ما أرسلنا شي بعد.</td></tr>'}</tbody></table></div></section>`;

  const body = `<div style="display:flex;flex-direction:column;gap:14px;flex:1;min-height:0">${mailCard}${saCard}${oauthCard}${logCard}</div>`;

  res.send(page(c, { active: 'integrations', title: 'الربط والتكاملات', subtitle: 'البريد الإلكتروني وتقويم جوجل لهذي العيادة', body: flash(req) + body }));
});

function ownerOnly(req, res) {
  const c = ctx(req, res);
  if (!c) return null;
  if (!c.scope.isOwner) { res.redirect('/clinic'); return null; }
  return c;
}

router.post('/integrations/email', (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  const { db, biz } = c;
  const current = integrations.connectable(db, biz.id, 'email', 'smtp');
  const secret = Object.assign({}, (current && current.secret) || {});
  secret.host = String(req.body.host || '').trim();
  secret.port = Number(req.body.port || 587);
  secret.user = String(req.body.user || '').trim();
  if (String(req.body.pass || '').length) secret.pass = String(req.body.pass);
  secret.from_name = String(req.body.from_name || biz.name).trim();
  secret.from_address = String(req.body.from_address || '').trim().toLowerCase();
  const hours = Number(req.body.reminder_hours);
  const ready = secret.host && secret.from_address;
  integrations.save(db, biz.id, 'email', 'smtp', {
    status: ready ? 'connected' : 'off',
    account: secret.from_address || null,
    secret,
    meta: {
      reminder_hours: Number.isFinite(hours) && hours > 0 ? hours : 24,
      notify: String(req.body.notify || '') === '1',
      notify_address: String(req.body.notify_address || '').trim() || secret.from_address || null,
    },
    last_error: ready ? null : 'الإعدادات ناقصة',
  });
  res.redirect('/clinic/integrations?ok=' + encodeURIComponent('تم حفظ إعدادات البريد.'));
});

router.post('/integrations/email/test', async (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  const { db, biz } = c;
  const to = String(req.body.to || '').trim();
  if (!to) return res.redirect('/clinic/integrations?err=' + encodeURIComponent('حدد بريدًا للاختبار.'));
  const result = await mail.sendTest(db, biz.id, to);
  const message = result.ok
    ? 'الرسالة التجريبية طلعت. تحقق من الصندوق.'
    : 'فشلت الرسالة: ' + String(result.error || '').slice(0, 120);
  res.redirect('/clinic/integrations?' + (result.ok ? 'ok=' : 'err=') + encodeURIComponent(message));
});

router.post('/integrations/email/disconnect', (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  integrations.remove(c.db, c.biz.id, 'email', 'smtp');
  res.redirect('/clinic/integrations?ok=' + encodeURIComponent('فصلنا البريد. الحجوزات ما تأثرت.'));
});

router.post('/integrations/calendar/service', (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  const { db, biz } = c;
  const current = integrations.connectable(db, biz.id, 'calendar', 'google-service');
  const secret = Object.assign({}, (current && current.secret) || {});
  secret.client_email = String(req.body.client_email || '').trim();
  secret.calendar_id = String(req.body.calendar_id || '').trim();
  if (String(req.body.private_key || '').trim()) secret.private_key = String(req.body.private_key).trim();
  const ready = secret.client_email && secret.calendar_id && secret.private_key;
  integrations.save(db, biz.id, 'calendar', 'google-service', {
    status: ready ? 'connected' : 'off',
    account: secret.calendar_id || null,
    secret,
    last_error: ready ? null : 'الإعدادات ناقصة',
  });
  res.redirect('/clinic/integrations?ok=' + encodeURIComponent('تم حفظ حساب الخدمة. اضغط «اختبار التقويم».'));
});

router.post('/integrations/calendar/test', async (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  const result = await calendar.test(c.db, c.biz.id);
  const message = result.ok
    ? 'التقويم متاح' + (result.account ? ': ' + result.account : '') + '.'
    : 'ما قدرنا نوصل التقويم: ' + String(result.error || '').slice(0, 140);
  res.redirect('/clinic/integrations?' + (result.ok ? 'ok=' : 'err=') + encodeURIComponent(message));
});

router.post('/integrations/calendar/disconnect', async (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  const row = integrations.active(c.db, c.biz.id, 'calendar');
  // Revoking is best effort: the local row goes either way, so nothing is left
  // behind that could still reach the clinic's calendar from here.
  if (row && row.provider === 'google' && row.secret && row.secret.refresh_token) {
    try {
      await require('../lib/calendar/google').revoke(row.secret.refresh_token);
    } catch (err) {
      console.error('[calendar] revoke failed:', err.message);
    }
  }
  integrations.remove(c.db, c.biz.id, 'calendar', row ? row.provider : 'google');
  integrations.remove(c.db, c.biz.id, 'calendar', 'google-service');
  res.redirect('/clinic/integrations?ok=' + encodeURIComponent('فصلنا التقويم ومسحنا المفاتيح.'));
});

router.get('/integrations/google/connect', (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  if (!calendar.configured()) return res.redirect('/clinic/integrations?err=' + encodeURIComponent('OAuth غير مضبوط على هذه النسخة.'));
  const google = require('../lib/calendar/google');
  const creds = calendar.credentials();
  const redirectUri = String(req.protocol || 'http') + '://' + String(req.get('host')) + '/clinic/integrations/google/callback';
  const state = require('crypto').randomBytes(16).toString('hex');
  req.session.googleState = { state, businessId: c.biz.id };
  res.redirect(google.authorizeUrl({ clientId: creds.clientId, redirectUri, state }));
});

router.get('/integrations/google/callback', async (req, res) => {
  const c = ownerOnly(req, res); if (!c) return;
  const stored = req.session.googleState || {};
  const fail = (message) => res.redirect('/clinic/integrations?err=' + encodeURIComponent(message));
  if (!stored.state || stored.state !== String(req.query.state || '')) return fail('الطلب ما يطابق الجلسة. ابدأ الربط من جديد.');
  if (stored.businessId !== c.biz.id) return fail('الجلسة لعيادة ثانية.');
  if (req.query.error) return fail('جوجل رفضت الربط: ' + String(req.query.error).slice(0, 80));
  const google = require('../lib/calendar/google');
  const creds = calendar.credentials();
  const redirectUri = String(req.protocol || 'http') + '://' + String(req.get('host')) + '/clinic/integrations/google/callback';
  const out = await google.exchangeCode({ clientId: creds.clientId, clientSecret: creds.clientSecret, redirectUri, code: String(req.query.code || '') });
  delete req.session.googleState;
  if (!out.ok) return fail('تبادل الكود فشل: ' + String(out.error || '').slice(0, 120));
  integrations.save(c.db, c.biz.id, 'calendar', 'google', {
    status: 'connected',
    account: String(req.query.email || '') || null,
    secret: {
      refresh_token: out.refresh_token,
      access_token: out.access_token,
      expires_at: Date.now() + out.expires_in * 1000,
      calendar_id: 'primary',
    },
  });
  res.redirect('/clinic/integrations?ok=' + encodeURIComponent('تم ربط حساب جوجل. اضغط «اختبار التقويم».'));
});

module.exports = router;
