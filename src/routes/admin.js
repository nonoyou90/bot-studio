'use strict';
const express = require('express');
const i18n = require('../lib/i18n');
const { getDb } = require('../store');
const { makeSerial, slugify } = require('../db');
const { e, shell, authShell, card, stat, badge, field, input, textarea, select, checkbox, timeAr, table, flash, navLink, ICON, statCard, areaChart, attention, activity, bars, cols, whenAr, dateAr } = require('../views/layout');
const { AR_WEEKDAYS, formatDateAr, formatTimeAr } = require('../lib/time');
const llm = require('../lib/llm');
const bookingLib = require('../lib/booking');
const platform = require('../lib/platform');

const security = require('../lib/security');

const router = express.Router();

const ADMIN_NAV = (active) => [
  navLink('/admin', 'لوحة التحكم', active === 'home', ICON.grid),
  navLink('/search', 'بحث شامل', active === 'search', ICON.search),
  navLink('/inbox', 'المحادثات', active === 'inbox', ICON.chat),
  navLink('/customers', 'المرضى', active === 'customers', ICON.grid),
  navLink('/bot', 'محرر البوت', active === 'bot', ICON.bot),
  navLink('/knowledge', 'قواعد المعرفة', active === 'knowledge', ICON.book),
  navLink('/personas', 'الشخصيات', active === 'personas', ICON.spark),
  navLink('/channels', 'القنوات', active === 'channels', ICON.plug),
  navLink('/automations', 'الأتمتة', active === 'automations', ICON.bolt),
  navLink('/campaigns', 'الحملات', active === 'campaigns', ICON.mail),
  navLink('/billing', 'الاشتراك', active === 'billing', ICON.card),
  navLink('/reports', 'التقارير', active === 'reports', ICON.chart),
  navLink('/admin/plans', 'الخطط والاشتراكات', active === 'plans', ICON.card),
  navLink('/admin/backup', 'النسخ الاحتياطي', active === 'backup', ICON.panel),
  navLink('/onboarding', 'تهيئة من موقعك', active === 'onboarding', ICON.plus),
  navLink('/admin/clinics/new', 'إضافة عيادة', active === 'new', ICON.plus),
  navLink('/portal', 'بوابة العميل', false, ICON.panel),
  navLink('/chat', 'تجربة المحادثة', false, ICON.chat),
].join('');

const TIMEZONES = [
  { value: 'Asia/Riyadh', label: 'الرياض (السعودية)' },
  { value: 'Asia/Jeddah', label: 'جدة (السعودية)' },
  { value: 'Asia/Dubai', label: 'دبي (الإمارات)' },
  { value: 'Asia/Kuwait', label: 'الكويت' },
  { value: 'Asia/Qatar', label: 'قطر' },
  { value: 'Asia/Bahrain', label: 'البحرين' },
  { value: 'Asia/Muscat', label: 'مسقط (عمان)' },
  { value: 'Africa/Cairo', label: 'القاهرة (مصر)' },
];
const CURRENCIES = ['SAR', 'AED', 'KWD', 'QAR', 'BHD', 'OMR'];

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  res.redirect('/admin/login');
}

function bookingsFor(db, businessId, limit) {
  return db.prepare(
    `SELECT b.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings b
       JOIN services s ON s.id = b.service_id
       JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ?
      ORDER BY b.start_at DESC LIMIT ?`
  ).all(businessId, limit || 25);
}

function hoursOf(db, doctorId) {
  return db.prepare('SELECT * FROM doctor_hours WHERE doctor_id = ? ORDER BY weekday').all(doctorId);
}

function hoursEditor(doctorId, hours) {
  const rows = [];
  for (let wd = 0; wd < 7; wd++) {
    const ranges = hours.filter((h) => h.weekday === wd);
    const a = ranges[0] || { start_time: '09:00', end_time: '17:00' };
    const b = ranges[1] || { start_time: '', end_time: '' };
    rows.push(`<div class="hours-row">
      <label class="check"><input type="checkbox" name="on_${wd}" value="1"${ranges.length ? ' checked' : ''}><span class="day">${AR_WEEKDAYS[wd]}</span></label>
      ${timeAr('start_' + wd, a.start_time)}
      ${timeAr('end_' + wd, a.end_time)}
      ${timeAr('start2_' + wd, b.start_time)}
      ${timeAr('end2_' + wd, b.end_time)}
    </div>`);
  }
  return `<div class="hours-grid">
    <div class="hours-row hours-head"><span></span><span>من</span><span>إلى</span><span>فترة ثانية من</span><span>إلى</span></div>
    ${rows.join('')}</div>`;
}

function saveHours(db, doctorId, body) {
  db.prepare('DELETE FROM doctor_hours WHERE doctor_id = ?').run(doctorId);
  const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) {
    if (!body[`on_${wd}`]) continue;
    const start = body[`start_${wd}`] || '09:00';
    const end = body[`end_${wd}`] || '17:00';
    if (start < end) ins.run(doctorId, wd, start, end);
    const start2 = body[`start2_${wd}`];
    const end2 = body[`end2_${wd}`];
    if (start2 && end2 && start2 < end2) ins.run(doctorId, wd, start2, end2);
  }
}

/* ---------------- auth ---------------- */

router.get('/login', (req, res) => {
  // The panel beside the form carries the platform's own numbers, read from the
  // database at request time. It is the same figures the dashboard opens with.
  const db = getDb();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const shift = (iso, n) => {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const one = (sql, ...params) => db.prepare(sql).get(...params).c;
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(shift(today, -i));
  const series = days.map((day) => one('SELECT COUNT(*) c FROM chat_sessions WHERE substr(updated_at, 1, 10) = ?', day));
  const last7 = series.slice(7).reduce((sum, n) => sum + n, 0);
  const prev7 = series.slice(0, 7).reduce((sum, n) => sum + n, 0);
  const chip = prev7 ? (last7 >= prev7 ? '+' : '') + (((last7 - prev7) / prev7) * 100).toFixed(1) + '%' : '';
  const clinics = one('SELECT COUNT(*) c FROM businesses');
  const healthy = one(
    `SELECT COUNT(*) c FROM businesses b WHERE b.bot_enabled = 1
       AND EXISTS (SELECT 1 FROM channels ch WHERE ch.business_id = b.id AND ch.kind = 'whatsapp' AND ch.status = 'connected')`
  );
  const healthPct = clinics ? Math.round((healthy / clinics) * 1000) / 10 : 0;
  const convToday = series[series.length - 1];
  const bookToday = one(
    "SELECT COUNT(*) c FROM bookings WHERE substr(start_at, 1, 10) = ? AND status NOT IN ('cancelled','canceled','no_show','noshow')",
    today
  );
  const channels = one("SELECT COUNT(*) c FROM channels WHERE kind = 'whatsapp' AND status = 'connected'");

  // A count and its noun have to agree: «5 محادثة» reads as a mistake on the
  // first screen anyone sees, and it is the most-read line in the product.
  // The reading prints the number in its own <b>, so the label is the noun
  // alone, in the form that number takes. This page's own text is Arabic (it
  // has no language switch), so the label follows the page and not the cookie:
  // an English noun under an Arabic heading is a worse read than either.
  const loginLang = 'ar';
  const noun = (count, key, en) => (loginLang === 'en'
    ? en[Math.abs(Number(count) || 0) === 1 ? 0 : 1]
    : i18n.arNoun(count, key));
  const todayLabel = (count, key, en) => noun(count, key, en) + (loginLang === 'en' ? ' today' : ' اليوم');
  const liveLabel = (count, key, en) => noun(count, key, en) + (loginLang === 'en' ? '' : ' متصلة');

  const ownerPassword = require('../lib/ownerPassword');
  const demoStrip = require('../lib/demoStrip');
  // On the demo the password is published on purpose, so the line names that
  // one. On a live install the line appears only while the password is still
  // admin123, and disappears the moment the owner sets their own.
  const hint = demoStrip.isDemo()
    ? `<div class="hint-box">${demoStrip.consoleLine('ar')}</div>`
    : (ownerPassword.isDefault(getDb())
      ? '<div class="hint-box">كلمة المرور الافتراضية <span class="mono">admin123</span> — غيّرها من الإعدادات أو من ملف <span class="mono">.env</span> قبل الاستخدام الحقيقي.</div>'
      : '');
  res.send(authShell({
    demo: true,
    title: 'دخول المالك',
    subtitle: 'لوحة تحكم Bot Studio',
    aside: {
      headline: 'كل منشأة على الواتساب، تحت إدارتك من شاشة واحدة.',
      lead: 'تابع المحادثات والحجوزات، وتدخّل بنفسك عند الحاجة.',
      version: 'لوحة الإدارة',
      health: { label: 'صحة المنصة', period: 'آخر ١٤ يوم', value: healthPct, unit: '%', chip, series },
      readings: [
        { value: convToday, label: todayLabel(convToday, 'conversation', ['conversation', 'conversations']) },
        { value: bookToday, label: todayLabel(bookToday, 'booking', ['booking', 'bookings']) },
        { value: channels, label: liveLabel(channels, 'channel', ['connected channel', 'connected channels']) },
      ],
      quote: {
        text: 'كل العيادات في مكان واحد، وكل عيادة معزولة عن التانية ببياناتها.',
      },
    },
    body: `<form class="auth-form" method="post" action="/admin/login">
      ${field('كلمة المرور', input('password', '', { type: 'password', required: true }))}
      <button class="btn" type="submit">دخول</button>
      <p style="text-align:center;margin-top:10px"><a href="/reset" style="color:var(--accent);font-weight:600;font-size:12.5px">نسيت كلمة المرور؟</a></p>
      ${hint}
    </form>`,
  }));
});

// A password guess costs time: ten tries per fifteen minutes per address, and
// the comparison is constant time so a wrong password reveals nothing about how
// wrong it was.
const loginLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 10 });

router.post('/login', loginLimit, (req, res) => {
  // A password changed from the app lives as a scrypt hash in this database;
  // until one is set, the environment value is what the owner signs in with.
  const ownerPassword = require('../lib/ownerPassword');
  if (ownerPassword.verify(getDb(), req.body.password || '')) {
    req.session.admin = true;
    return res.redirect('/admin');
  }
  res.redirect('/admin/login?err=' + encodeURIComponent('كلمة المرور غلط'));
});

router.post('/logout', (req, res) => {
  req.session.admin = false;
  res.redirect('/admin/login');
});

router.use(requireAdmin);

/* ---------------- dashboard ---------------- */

router.get('/', (req, res) => {
  const db = getDb();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const shift = (iso, n) => {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const span = (n) => {
    const out = [];
    for (let i = n - 1; i >= 0; i--) out.push(shift(today, -i));
    return out;
  };
  const days = [7, 14, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 14;
  const week = span(7);
  const range = span(days);
  const one = (sql, ...params) => db.prepare(sql).get(...params).c;

  const clinics = db.prepare(
    `SELECT b.*,
       (SELECT COUNT(*) FROM services s WHERE s.business_id = b.id) AS services_count,
       (SELECT COUNT(*) FROM doctors d WHERE d.business_id = b.id) AS doctors_count,
       (SELECT COUNT(*) FROM bookings bk WHERE bk.business_id = b.id) AS bookings_count
     FROM businesses b ORDER BY b.id DESC`
  ).all();

  // «نشطة» means one thing on every screen: the plan is live. The clinics list
  // counts it that way, so this card reads the same count instead of its own
  // reading of bot_enabled, which made a trial clinic look active here and
  // تجريبية one click away.
  const platformCounts = platform.listBusinesses(db, { today }).counts;
  const activeClinics = platformCounts.active;
  const newThisWeek = clinics.filter((c) => String(c.created_at || '').slice(0, 10) > shift(today, -7)).length;

  const convOn = (day) => one('SELECT COUNT(*) c FROM chat_sessions WHERE substr(updated_at, 1, 10) = ?', day);
  const bookOn = (day) => one(
    "SELECT COUNT(*) c FROM bookings WHERE substr(start_at, 1, 10) = ? AND status NOT IN ('cancelled','canceled','no_show','noshow')",
    day
  );
  const convWeek = week.map(convOn);
  const bookWeek = week.map(bookOn);
  const convToday = convWeek[convWeek.length - 1];
  const bookToday = bookWeek[bookWeek.length - 1];
  const convSeries = range.map((day) => ({ day, value: convOn(day) }));

  const revenueToday = db.prepare(
    `SELECT COALESCE(SUM(s.price), 0) AS v FROM bookings b JOIN services s ON s.id = b.service_id
      WHERE substr(b.start_at, 1, 10) = ? AND b.status NOT IN ('cancelled','canceled','no_show','noshow')`
  ).get(today).v;

  const connectedIds = new Set(db.prepare(
    "SELECT DISTINCT business_id FROM channels WHERE kind = 'whatsapp' AND status = 'connected'"
  ).all().map((row) => row.business_id));
  const healthy = clinics.filter((c) => c.bot_enabled && connectedIds.has(c.id)).length;
  const healthPct = clinics.length ? Math.round((healthy / clinics.length) * 1000) / 10 : 0;
  // «تحتاج مراجعة» is the list's «تحتاج انتباه», counted once.
  const unhealthy = platformCounts.attention;

  const needsSessions = one("SELECT COUNT(*) c FROM chat_sessions WHERE status = 'needs'");
  const openTickets = one("SELECT COUNT(*) c FROM tickets WHERE status = 'open'");
  const pendingReview = one("SELECT COUNT(*) c FROM review_requests WHERE status = 'pending'");
  const openHandoffs = one("SELECT COUNT(*) c FROM handoffs WHERE status = 'open'");

  // A delta is drawn only when there is a yesterday to compare against.
  const deltaOf = (series) => {
    const last = series[series.length - 1] || 0;
    const prev = series[series.length - 2] || 0;
    if (!prev && !last) return { text: 'بلا تغيير', tone: 'flat' };
    if (!prev) return { text: 'أول يوم فيه نشاط', tone: 'good' };
    const pct = Math.round(((last - prev) / prev) * 100);
    if (!pct) return { text: 'مثل أمس', tone: 'flat' };
    return { text: (pct > 0 ? '+' : '') + pct + '%', tone: pct > 0 ? 'good' : 'bad' };
  };
  const money = (n) => new Intl.NumberFormat('en-US').format(Math.round(Number(n) || 0));

  // ---- what just happened, across every clinic ------------------------------
  const feed = [];
  db.prepare(
    `SELECT b.created_at AS ts, b.patient_name AS who, bk.name AS clinic, s.name AS svc, b.status AS st
       FROM bookings b JOIN businesses bk ON bk.id = b.business_id
       LEFT JOIN services s ON s.id = b.service_id
      ORDER BY b.created_at DESC LIMIT 5`
  ).all().forEach((row) => feed.push({
    ts: row.ts,
    icon: 'book',
    title: 'حجز جديد · ' + row.clinic,
    sub: (row.who || 'مريض') + (row.svc ? ' · ' + row.svc : ''),
    pill: row.st === 'pending' ? { text: 'بانتظار التأكيد', tone: 'warn' }
      : row.st === 'cancelled' || row.st === 'canceled' ? { text: 'ملغى', tone: 'danger' }
        : { text: 'مؤكد', tone: 'ok' },
    href: '/bookings',
  }));
  db.prepare(
    `SELECT h.created_at AS ts, h.customer_name AS who, bk.name AS clinic, h.status AS st
       FROM handoffs h JOIN businesses bk ON bk.id = h.business_id
      ORDER BY h.created_at DESC LIMIT 4`
  ).all().forEach((row) => feed.push({
    ts: row.ts,
    icon: 'users',
    title: 'تحويل لموظف · ' + row.clinic,
    sub: row.who || 'عميل طلب موظف',
    pill: row.st === 'open' ? { text: 'مفتوح', tone: 'warn' } : { text: 'مغلق', tone: 'muted' },
    href: '/tickets',
  }));
  db.prepare(
    `SELECT t.created_at AS ts, t.subject AS who, bk.name AS clinic, t.status AS st
       FROM tickets t JOIN businesses bk ON bk.id = t.business_id
      ORDER BY t.created_at DESC LIMIT 4`
  ).all().forEach((row) => feed.push({
    ts: row.ts,
    icon: 'mail',
    title: 'تذكرة دعم · ' + row.clinic,
    sub: row.who || 'بدون عنوان',
    pill: row.st === 'open' ? { text: 'جديدة', tone: 'info' } : { text: 'مغلقة', tone: 'muted' },
    href: '/tickets',
  }));
  const activityRows = feed
    .filter((row) => row.ts)
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
    .slice(0, 7)
    .map((row) => Object.assign({}, row, { time: String(row.ts).slice(11, 16) }));

  // ---- the clinics that carry the platform ---------------------------------
  const topClinics = db.prepare(
    `SELECT bk.name AS name, bk.city AS city, COUNT(*) AS c
       FROM chat_sessions s JOIN businesses bk ON bk.id = s.business_id
      WHERE substr(s.updated_at, 1, 10) >= ?
      GROUP BY s.business_id ORDER BY c DESC LIMIT 5`
  ).all(shift(today, -(days - 1))).map((row) => ({
    label: row.name,
    value: row.c,
    note: row.city || '',
  }));

  const attnRows = [
    needsSessions ? {
      n: needsSessions,
      title: 'محادثات بانتظار موظف',
      why: 'عميل ينتظر رداً، والبوت وقف عند هذه النقطة.',
      href: '/inbox',
    } : null,
    openHandoffs ? {
      n: openHandoffs,
      title: 'طلبات تحويل مفتوحة',
      why: 'طلب العميل موظفاً، والطلب ما زال مفتوحاً.',
      href: '/tickets',
    } : null,
    openTickets ? {
      n: openTickets,
      title: 'تذاكر دعم جديدة',
      why: 'تذاكر لم يُرد عليها بعد.',
      href: '/tickets',
    } : null,
    pendingReview ? {
      n: pendingReview,
      title: 'طلبات تخصيص الردود',
      why: 'بانتظار موافقتك قبل أن تصل إلى البوت.',
      href: '/review',
    } : null,
    unhealthy ? {
      n: unhealthy,
      title: 'عيادات بلا قناة متصلة',
      why: 'البوت مفعّل، لكن واتساب غير مربوط — لا تصله رسائل.',
      href: '/businesses',
    } : null,
  ].filter(Boolean);

  const lang = i18n.langOf(req);
  const seg = `<div class="seg">${[[7, '٧ أيام'], [14, '١٤ يوم'], [30, '٣٠ يوم']].map(([n, label]) => (
    n === days ? `<b class="on">${label}</b>` : `<a href="/admin?days=${n}">${label}</a>`
  )).join('')}</div>`;

  const cards = `<div class="stat-cards">
    ${statCard({
      label: 'المنشآت النشطة',
      value: activeClinics,
      icon: 'home',
      delta: newThisWeek ? { text: '+' + newThisWeek + ' هذا الأسبوع', tone: 'good' } : null,
      note: 'من أصل ' + clinics.length + ' منشأة مسجلة',
    })}
    ${statCard({
      label: 'محادثات اليوم',
      value: convToday,
      icon: 'chat',
      liveKey: 'conversations',
      delta: deltaOf(convWeek),
      note: 'عبر ' + connectedIds.size + ' قناة متصلة',
      series: convWeek,
    })}
    ${statCard({
      label: 'حجوزات اليوم',
      value: bookToday,
      icon: 'book',
      liveKey: 'confirmed',
      delta: deltaOf(bookWeek),
      note: 'إيراد متوقع ' + money(revenueToday) + ' ر.س',
      series: bookWeek,
    })}
    ${statCard({
      label: 'صحة البوت',
      value: healthPct,
      unit: '%',
      icon: 'bolt',
      note: unhealthy ? unhealthy + ' منشأة تحتاج مراجعة' : 'كل المنشآت مربوطة وتعمل',
    })}
  </div>`;

  const chartCard = `<section class="card">
    <div class="card-h"><h3>حجم المحادثات</h3><span class="sub">رسائل واردة يومياً</span>
      <div class="r">${seg}</div></div>
    <div class="card-b">${areaChart(convSeries, { label: 'المحادثات في اليوم' })}</div>
  </section>`;

  const activityCard = `<section class="card">
    <div class="card-h"><h3>أحدث النشاط</h3><span class="sub">عبر كل المنشآت</span>
      <div class="r"><a class="btn btn-sm btn-ghost" href="/bookings">كل الحجوزات</a></div></div>
    <div class="card-b">${activity(activityRows)}</div>
  </section>`;

  const attentionCard = `<section class="card">
    <div class="card-h"><h3>يحتاج انتباهك</h3><span class="sub">${attnRows.length ? e(i18n.counted(lang, attnRows.length, 'item', ['item', 'items'])) : 'ما فيه شي معلّق'}</span></div>
    ${attention(attnRows)}
    <div class="card-b"><a class="btn btn-sm btn-ghost" href="/pages">فتح قائمة المهام التشغيلية</a></div>
  </section>`;

  const topCard = `<section class="card">
    <div class="card-h"><h3>المنشآت الأكثر نشاطاً</h3><span class="sub">آخر ${days} ${i18n.arNoun(days, 'day')}</span></div>
    <div class="card-b">${bars(topClinics, { note: true })}</div>
  </section>`;

  // The database is the whole business, so its last copy belongs on the front
  // page of the platform owner, with its failure in red when there is one.
  const backupLib = require('../lib/backup');
  const lastBackup = backupLib.lastOk(db);
  const lastFailure = backupLib.lastFailed(db);
  const backupLine = lastBackup
    ? `آخر نسخة سليمة: ${e(whenAr(lastBackup.finished_at || lastBackup.started_at))} · ${Math.round((lastBackup.bytes || 0) / 1024)} كيلوبايت · ${e(String(lastBackup.businesses == null ? '—' : lastBackup.businesses))} عيادة · ${e(String(lastBackup.bookings == null ? '—' : lastBackup.bookings))} حجز`
    : 'ما فيه نسخة احتياطية بعد.';
  const backupCard = `<section class="card">
    <div class="card-h"><h3>النسخ الاحتياطي</h3><span class="sub">${lastBackup ? 'آخر نسخة سليمة' : 'ما بدأ بعد'}</span></div>
    <div class="card-b">
      <p>${backupLine}</p>
      ${lastFailure ? `<p class="chip danger" style="display:inline-block">فشلت آخر محاولة: ${e(backupLib.reasonAr(lastFailure.error))}</p>` : ''}
      <div class="btn-row">
        <form method="post" action="/admin/backup"><button class="btn btn-sm" type="submit">خذ نسخة الآن</button></form>
        <a class="btn btn-sm btn-ghost" href="/admin/backup">النسخ والاستعادة</a>
      </div>
    </div>
  </section>`;

  const rows = clinics.map((c) => `<tr>
    <td><strong>${e(c.name)}</strong><div class="muted">${e(c.city || '')}</div></td>
    <td><span class="mono">${e(c.serial)}</span></td>
    <td>${c.services_count}</td>
    <td>${c.doctors_count}</td>
    <td>${c.bookings_count}</td>
    <td>${c.bot_enabled ? badge('يعمل', 'ok') : badge('متوقف', 'danger')}</td>
    <td class="btn-row">
      <a class="btn btn-sm" href="/admin/clinics/${c.id}">إدارة</a>
      <a class="btn btn-sm btn-ghost" href="/chat?b=${encodeURIComponent(c.slug)}">تجربة</a>
    </td>
  </tr>`).join('');

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'لوحة التحكم',
    subtitle: 'كل العيادات المسجلة في المنصة',
    active: 'admin',
    owner: true,
    nav: ADMIN_NAV('home'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    actions: `<form class="head-search" method="get" action="/search">
        <input class="input input-sm" type="search" name="q" placeholder="ابحث عن منشأة، محادثة أو رقم جوال…" aria-label="بحث">
      </form>
      <span class="badge ${llm.getConfig().configured ? 'badge-ok' : 'badge-muted'}">المحرك: ${e(llm.statusLabel())}</span>
      <a class="btn btn-ghost" href="/onboarding">تهيئة من موقع عيادة</a>
      <a class="btn" href="/admin/clinics/new">＋ إضافة عيادة</a>`,
    body: `${flash(req)}
    ${cards}
    ${backupCard}
    ${cols(
      `${chartCard}${activityCard}`,
      `${attentionCard}${topCard}`
    )}
    ${card({
      title: 'العيادات',
      desc: 'اضغط إدارة لتعديل الخدمات والدكاترة والأوقات',
      actions: `<a class="btn btn-sm btn-ghost" href="/businesses">كل المنشآت (${clinics.length})</a>`,
      body: table(['العيادة', 'الرقم التسلسلي', 'الخدمات', 'الدكاترة', 'الحجوزات', 'البوت', ''], [rows.slice(0, 8)], 'ما فيه عيادات بعد. ابدأ بإضافة عيادة.'),
    })}`,
  }));
});

/* ---------------- create clinic ---------------- */


/* ------------------------------------------------- plans and subscriptions -- */
// The plans are rows the platform owner edits, because what a clinic pays is his
// decision. Nothing here charges anyone: the status of a clinic is set by hand
// until he chooses how clinics will pay.

router.get('/plans', (req, res) => {
  const db = getDb();
  const plansLib = require('../lib/plans');
  const rows = plansLib.planRows(db);
  const clinics = plansLib.overview(db);
  const money = (v) => (v == null ? '<span class="muted">ما تحدد</span>' : Number(v).toLocaleString('en-US'));
  const num = (v) => (v == null ? '<span class="muted">—</span>' : Number(v).toLocaleString('en-US'));

  const planRow = (row) => `<form method="post" action="/admin/plans/${e(row.key)}" class="plan-row" style="display:grid;grid-template-columns:minmax(150px,2fr) repeat(3,minmax(110px,1fr)) auto;gap:10px;align-items:end;padding:12px 0;border-bottom:1px solid #eef0f5">
      <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">الاسم</span><input class="input" name="name" value="${e(row.name)}" required></div>
      <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">السعر الشهري</span><input class="input" type="number" min="0" step="1" dir="ltr" name="price_monthly" value="${row.price_monthly == null ? '' : e(String(row.price_monthly))}" placeholder="ما تحدد"></div>
      <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">حد الرسائل شهريًا</span><input class="input" type="number" min="0" step="1" dir="ltr" name="message_allowance" value="${row.message_allowance == null ? '' : e(String(row.message_allowance))}" placeholder="ما تحدد"></div>
      <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">طول التجربة (يوم)</span><input class="input" type="number" min="0" step="1" dir="ltr" name="trial_days" value="${e(String(row.trial_days))}"></div>
      <div class="plan-cell plan-cell-action" style="display:flex;align-items:end"><button class="btn btn-sm" type="submit">احفظ</button></div>
    </form>`;

  const planOptions = (selected) => rows.map((row) =>
    `<option value="${e(row.key)}"${row.key === selected ? ' selected' : ''}>${e(row.name)}</option>`).join('');
  const statusOptions = (selected) => [['trial', 'تجربة'], ['active', 'نشط'], ['expired', 'منتهي'], ['suspended', 'موقوف']]
    .map(([value, label]) => `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`).join('');

  const clinicRows = clinics.map((c) => `<tr>
      <td>${e(c.business.name)}</td>
      <td>${badge(c.label, c.status === 'active' ? 'ok' : c.status === 'trial' ? 'warn' : 'danger')}</td>
      <td class="mono" dir="ltr">${c.trialEndsAt ? e(String(c.trialEndsAt).slice(0, 10)) : '—'}</td>
      <td class="mono">${e(String(c.trialDaysLeft))} ${e(i18n.arNoun(c.trialDaysLeft, 'day'))}</td>
      <td class="mono" dir="ltr">${e(String(c.used.messages))}${c.messageAllowance == null ? ' / —' : ' / ' + e(String(c.messageAllowance))}</td>
      <td>
        <form method="post" action="/admin/clinics/${e(String(c.business.id))}/subscription" class="inline-form" style="display:flex;gap:6px;margin:0 0 6px">
          <select class="input" name="plan_key">${planOptions(c.planKey)}</select>
          <button class="btn btn-sm btn-ghost" type="submit" name="act" value="plan">انقل للخطة</button>
        </form>
        <form method="post" action="/admin/clinics/${e(String(c.business.id))}/subscription" class="inline-form" style="display:flex;gap:6px;margin:0 0 6px">
          <input class="input" type="number" min="1" step="1" dir="ltr" name="days" value="14" style="width:80px">
          <button class="btn btn-sm btn-ghost" type="submit" name="act" value="trial">مدّ التجربة</button>
        </form>
        <form method="post" action="/admin/clinics/${e(String(c.business.id))}/subscription" class="inline-form" style="display:flex;gap:6px;margin:0 0 6px">
          <select class="input" name="status">${statusOptions(c.status)}</select>
          <button class="btn btn-sm btn-ghost" type="submit" name="act" value="status">غيّر الحالة</button>
        </form>
      </td>
    </tr>`).join('');

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'الخطط والاشتراكات',
    subtitle: 'الأسعار والحدود بيدك، والحالة تتغير يدوي لحد ما تحدد طريقة الدفع',
    active: 'plans',
    owner: true,
    nav: ADMIN_NAV('plans'),
    userName: req.session && req.session.adminUser ? req.session.adminUser : '',
    body: `${flash(req)}
    ${card({
      title: 'الخطط',
      desc: 'السعر وحد الرسائل وطول التجربة. اللي تتركه فاضي يظهر للعيادة على إنه ما تحدد بعد، وما تتطلع فاتورة على خطة بدون سعر.',
      body: `${rows.map(planRow).join('')}
        <form method="post" action="/admin/plans" class="plan-row" style="display:grid;grid-template-columns:minmax(150px,2fr) repeat(3,minmax(110px,1fr)) auto;gap:10px;align-items:end;padding:12px 0;border-bottom:1px solid #eef0f5">
          <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">مفتاح الخطة</span><input class="input" name="key" dir="ltr" placeholder="basic" required></div>
          <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">الاسم</span><input class="input" name="name" required></div>
          <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">السعر الشهري</span><input class="input" type="number" min="0" step="1" dir="ltr" name="price_monthly"></div>
          <div class="plan-cell" style="display:flex;flex-direction:column;gap:4px"><span class="muted">حد الرسائل</span><input class="input" type="number" min="0" step="1" dir="ltr" name="message_allowance"></div>
          <div class="plan-cell plan-cell-action" style="display:flex;align-items:end"><button class="btn btn-sm btn-ghost" type="submit">أضف خطة</button></div>
        </form>`,
    })}
    ${card({
      title: 'العيادات',
      desc: 'كل عيادة وخططتها وتجربتها ورسائلها هذا الشهر مقابل الحد.',
      body: table(['العيادة', 'الحالة', 'نهاية التجربة', 'باقي', 'الرسائل هذا الشهر', 'إجراء'], clinicRows, 'ما فيه عيادات.'),
    })}`,
  }));
});

router.post('/plans', (req, res) => {
  const db = getDb();
  const plansLib = require('../lib/plans');
  const key = String(req.body.key || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
  if (!key) return res.redirect('/admin/plans?err=' + encodeURIComponent('مفتاح الخطة لازم حروف إنجليزية أو أرقام.'));
  const out = plansLib.savePlan(db, key, req.body, 'admin');
  if (!out.ok) return res.redirect('/admin/plans?err=' + encodeURIComponent('ما حفظنا الخطة: ' + out.error));
  res.redirect('/admin/plans?ok=' + encodeURIComponent('أضفنا خطة ' + out.plan.name + '.'));
});

router.post('/plans/:key', (req, res) => {
  const db = getDb();
  const plansLib = require('../lib/plans');
  const out = plansLib.savePlan(db, String(req.params.key), req.body, 'admin');
  if (!out.ok) return res.redirect('/admin/plans?err=' + encodeURIComponent('ما حفظنا الخطة: ' + out.error));
  res.redirect('/admin/plans?ok=' + encodeURIComponent('حفظنا خطة ' + out.plan.name + '.'));
});

router.post('/clinics/:id/subscription', (req, res) => {
  const db = getDb();
  const plansLib = require('../lib/plans');
  const id = Number(req.params.id);
  const act = String(req.body.act || '');
  const back = (note, bad) => res.redirect('/admin/plans?' + (bad ? 'err=' : 'ok=') + encodeURIComponent(note));
  if (act === 'plan') {
    const out = plansLib.setPlan(db, id, String(req.body.plan_key || ''), 'admin');
    if (!out) return back('الخطة ما اتغيرت.', true);
    return back('العيادة صارت على خطة ' + out.plan.name + (out.invoice ? '، وفاتورة ' + out.invoice.number + ' صدرت.' : '، وما صدرت فاتورة لأن سعر الخطة ما تحدد.'));
  }
  if (act === 'trial') {
    const out = plansLib.extendTrial(db, id, Number(req.body.days || 0), 'admin');
    if (!out) return back('عدد الأيام لازم يكون أكبر من صفر.', true);
    return back('التجربة صارت تنتهي في ' + String(out.trialEndsAt).slice(0, 10) + '.');
  }
  if (act === 'status') {
    const out = plansLib.setStatus(db, id, String(req.body.status || ''), 'admin');
    if (!out) return back('الحالة ما اتغيرت.', true);
    return back('حالة العيادة صارت ' + out.label + '.');
  }
  return back('ما عرفنا الإجراء.', true);
});

router.get('/clinics/new', (req, res) => {
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'إضافة عيادة',
    subtitle: 'أنشئ عيادة جديدة وابدأ إعداد البوت',
    active: 'new',
    owner: true,
    nav: ADMIN_NAV('new'),
    userName: 'مالك المنصة',
    body: `${flash(req)}
    ${card({
      title: 'بيانات العيادة',
      body: `<form method="post" action="/admin/clinics">
        <div class="grid grid-2">
          ${field('اسم العيادة *', input('name', '', { required: true, placeholder: 'عيادة الابتسامة' }))}
          ${field('المدينة', input('city', '', { placeholder: 'الرياض' }))}
          ${field('العنوان', input('address', '', { placeholder: 'حي النخيل، شارع الأمير' }))}
          ${field('رقم العيادة', input('phone', '', { placeholder: '0112345678' }))}
          ${field('رقم الواتساب', input('whatsapp', '', { placeholder: '9665xxxxxxxx' }))}
          ${field('المنطقة الزمنية', select('timezone', TIMEZONES, 'Asia/Riyadh'))}
          ${field('العملة', select('currency', CURRENCIES, 'SAR'))}
          ${field('اسم البوت', input('bot_name', 'سارة', { placeholder: 'سارة' }))}
          ${field('اسم موظف الاستقبال', input('staff_name', '', { placeholder: 'أم عبدالله' }))}
          ${field('جوال موظف الاستقبال', input('staff_phone', '', { placeholder: '0551234567' }))}
        </div>
        <div class="btn-row" style="margin-top:16px">
          <button class="btn" type="submit">إنشاء العيادة</button>
          <a class="btn btn-ghost" href="/admin">إلغاء</a>
        </div>
      </form>`,
    })}`,
  }));
});

router.post('/clinics', (req, res) => {
  const db = getDb();
  const b = req.body;
  const name = String(b.name || '').trim();
  if (!name) return res.redirect('/admin/clinics/new?err=' + encodeURIComponent('اسم العيادة مطلوب'));
  let slug = slugify(name);
  if (db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(slug)) slug = slug + '-' + Math.floor(Math.random() * 900 + 100);
  const serial = makeSerial(db);
  const info = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    name, slug, b.city || null, b.address || null, b.phone || null, b.whatsapp || null,
    b.timezone || 'Asia/Riyadh', b.currency || 'SAR', serial, b.bot_name || 'سارة', null
  );
  const id = info.lastInsertRowid;
  if (b.staff_name && b.staff_phone) {
    db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(id, b.staff_name, b.staff_phone);
  }
  res.redirect(`/admin/clinics/${id}?ok=` + encodeURIComponent(`تم إنشاء العيادة. الرقم التسلسلي ${serial}`));
});

/* ---------------- clinic page ---------------- */

router.get('/clinics/:id', (req, res) => {
  const db = getDb();
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.params.id);
  if (!biz) return res.redirect('/admin?err=' + encodeURIComponent('العيادة غير موجودة'));

  const services = db.prepare('SELECT * FROM services WHERE business_id = ? ORDER BY sort, id').all(biz.id);
  const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ? ORDER BY id').all(biz.id);
  const staff = db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? ORDER BY id').all(biz.id);
  const daysOff = db.prepare(
    `SELECT o.*, d.name AS doctor_name FROM days_off o LEFT JOIN doctors d ON d.id = o.doctor_id
      WHERE o.business_id = ? ORDER BY o.date DESC LIMIT 20`
  ).all(biz.id);
  const bookings = bookingsFor(db, biz.id, 30);
  const handoffs = db.prepare("SELECT * FROM handoffs WHERE business_id = ? ORDER BY id DESC LIMIT 20").all(biz.id);

  const settingsForm = `<form method="post" action="/admin/clinics/${biz.id}/settings">
    <div class="grid grid-2">
      ${field('اسم العيادة', input('name', biz.name, { required: true }))}
      ${field('الرقم التسلسلي', `<input class="input mono" value="${e(biz.serial)}" disabled>`)}
      ${field('المدينة', input('city', biz.city))}
      ${field('العنوان', input('address', biz.address))}
      ${field('رقم العيادة', input('phone', biz.phone))}
      ${field('رقم الواتساب', input('whatsapp', biz.whatsapp))}
      ${field('المنطقة الزمنية', select('timezone', TIMEZONES, biz.timezone))}
      ${field('العملة', select('currency', CURRENCIES, biz.currency))}
      ${field('اسم البوت', input('bot_name', biz.bot_name))}
    </div>
    <div class="grid" style="margin-top:12px">
      ${field('رسالة الترحيب', textarea('greeting', biz.greeting, { rows: 2, placeholder: 'اتركها فاضية لاستخدام الترحيب الافتراضي' }))}
      ${checkbox('bot_enabled', biz.bot_enabled, 'البوت شغال لهذه العيادة')}
      ${checkbox('customization_open', biz.customization_open, 'السماح للعميل بتعديل ردود البوت (فتح التخصيص الكامل)')}
    </div>
    <div class="btn-row" style="margin-top:14px"><button class="btn" type="submit">حفظ البيانات</button></div>
  </form>`;

  const serviceForms = services.map((s) => `<form id="svc-${s.id}" method="post" action="/admin/services/${s.id}"></form>`).join('');
  const servicesBody = `
    ${serviceForms}
    ${table(['الخدمة', 'السعر', 'المدة (دقيقة)', 'الحالة', ''], services.map((s) => `<tr>
      <td><input class="input" form="svc-${s.id}" name="name" value="${e(s.name)}" style="min-width:170px"></td>
      <td><input class="input" form="svc-${s.id}" name="price" type="number" step="0.01" min="0" value="${e(s.price ? s.price : '')}" placeholder="غير محدد" style="width:100px"></td>
      <td><input class="input" form="svc-${s.id}" name="duration_minutes" type="number" min="5" step="5" value="${e(s.duration_minutes)}" style="width:90px"></td>
      <td><label class="check"><input form="svc-${s.id}" type="checkbox" name="active" value="1"${s.active ? ' checked' : ''}><span>مفعّلة</span></label></td>
      <td class="btn-row">
        <button class="btn btn-sm" form="svc-${s.id}" type="submit">حفظ</button>
        <form method="post" action="/admin/services/${s.id}/delete"><button class="btn btn-sm btn-danger" type="submit">حذف</button></form>
      </td>
    </tr>`), 'ما فيه خدمات بعد.')}
    <form method="post" action="/admin/clinics/${biz.id}/services" class="grid grid-4" style="margin-top:14px">
      ${field('خدمة جديدة', input('name', '', { placeholder: 'تنظيف الأسنان', required: true }))}
      ${field('السعر', input('price', '0', { type: 'number', step: '0.01', min: '0' }))}
      ${field('المدة', input('duration_minutes', '30', { type: 'number', min: '5', step: '5' }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">إضافة خدمة</button></div>
    </form>`;

  const doctorsBody = doctors.map((d) => `
    <div class="card" style="box-shadow:none">
      <div class="card-head">
        <div><h2>${e(d.name)}</h2><p>${e(d.specialty || 'بدون تخصص محدد')}</p></div>
        <div class="btn-row">
          <form method="post" action="/admin/doctors/${d.id}/update" class="btn-row">
            <input class="input" name="name" value="${e(d.name)}" style="width:150px">
            <input class="input" name="specialty" value="${e(d.specialty || '')}" style="width:150px" placeholder="التخصص">
            <button class="btn btn-sm" type="submit">حفظ</button>
          </form>
          <form method="post" action="/admin/doctors/${d.id}/delete"><button class="btn btn-sm btn-danger" type="submit">حذف</button></form>
        </div>
      </div>
      <div class="card-body">
        <details class="doc-fold">
          <summary>تعديل أوقات الدوام</summary>
          <form method="post" action="/admin/doctors/${d.id}/hours">
            ${hoursEditor(d.id, hoursOf(db, d.id))}
            <div class="btn-row" style="margin-top:12px"><button class="btn btn-sm" type="submit">حفظ الأوقات</button></div>
          </form>
        </details>
      </div>
    </div>`).join('');

  const daysOffBody = `
    ${table(['التاريخ', 'الدكتور', 'السبب', ''], daysOff.map((d) => `<tr>
      <td>${e(formatDateAr(d.date))}</td>
      <td>${e(d.doctor_name || 'كل العيادة')}</td>
      <td>${e(d.reason || '')}</td>
      <td><form method="post" action="/admin/daysoff/${d.id}/delete"><button class="btn btn-sm btn-danger" type="submit">حذف</button></form></td>
    </tr>`), 'ما فيه أيام إجازة مسجلة.')}
    <form method="post" action="/admin/clinics/${biz.id}/daysoff" class="grid grid-4" style="margin-top:14px">
      ${field('تاريخ الإجازة', dateAr('date', ''))}
      ${field('الدكتور (اختياري)', select('doctor_id', [{ value: '', label: 'كل العيادة' }].concat(doctors.map((d) => ({ value: d.id, label: d.name }))), ''))}
      ${field('السبب', input('reason', '', { placeholder: 'عيد وطني' }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">إضافة إجازة</button></div>
    </form>`;

  const staffBody = `
    ${table(['الاسم', 'الجوال', ''], staff.map((s) => `<tr>
      <td>${e(s.name)}</td><td><span class="mono">${e(s.phone)}</span></td>
      <td><form method="post" action="/admin/staff/${s.id}/delete"><button class="btn btn-sm btn-danger" type="submit">حذف</button></form></td>
    </tr>`), 'ما فيه أرقام استقبال.')}
    <form method="post" action="/admin/clinics/${biz.id}/staff" class="grid grid-3" style="margin-top:14px">
      ${field('الاسم', input('name', '', { placeholder: 'أم عبدالله', required: true }))}
      ${field('الجوال', input('phone', '', { placeholder: '0551234567', required: true }))}
      <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">إضافة رقم</button></div>
    </form>`;

  const bookingsBody = table(
    ['#', 'الموعد', 'العميل', 'الخدمة', 'الدكتور', 'الحالة', ''],
    bookings.map((b) => `<tr>
      <td class="mono">${b.id}</td>
      <td>${e(formatDateAr(b.start_at.slice(0, 10)))}<div class="muted">${e(formatTimeAr(b.start_at.slice(11, 16)))}</div></td>
      <td>${e(b.patient_name)}<div class="muted"><span class="mono">${e(b.patient_phone)}</span></div></td>
      <td>${e(b.service_name)}</td>
      <td>${e(b.doctor_name)}</td>
      <td>${b.status === 'confirmed' ? badge('مؤكد', 'ok') : badge('ملغي', 'muted')}</td>
      <td>${b.status === 'confirmed' ? `<form method="post" action="/admin/bookings/${b.id}/cancel"><button class="btn btn-sm btn-danger" type="submit">إلغاء</button></form>` : ''}</td>
    </tr>`), 'ما فيه حجوزات بعد. جرّب تحجز من صفحة المحادثة.');

  const handoffsBody = handoffs.length ? handoffs.map((h) => `<details class="card" style="box-shadow:none">
      <summary style="padding:12px 16px;cursor:pointer">
        <strong>${e(h.question || 'طلب موظف')}</strong>
        <span class="muted"> — ${e(h.customer_name || 'عميل')} ${e(h.customer_phone || '')} · ${e(formatDateAr(h.created_at.slice(0, 10)))} ${e(formatTimeAr(h.created_at.slice(11, 16)))}</span>
      </summary>
      <div class="card-body"><pre class="muted" style="white-space:pre-wrap;margin:0">${e(h.context || '')}</pre></div>
    </details>`).join('') : '<div class="empty">ما فيه طلبات تحويل.</div>';

  res.send(shell({
    lang: i18n.langOf(req),
    title: biz.name,
    subtitle: `الرقم التسلسلي ${biz.serial} · ${biz.city || ''}`,
    active: 'admin',
    owner: true,
    nav: ADMIN_NAV('home'),
    userName: 'مالك المنصة',
    actions: `<a class="btn btn-ghost" href="/chat?b=${encodeURIComponent(biz.slug)}">تجربة البوت</a>
      <a class="btn btn-ghost" href="/portal?serial=${encodeURIComponent(biz.serial)}">بوابة العميل</a>`,
    body: `${flash(req)}
    <div class="stats">
      ${stat('الخدمات', services.length)}
      ${stat('الدكاترة', doctors.length)}
      ${stat('الحجوزات', bookings.length, 'آخر 30')}
      ${stat('البوت', biz.bot_enabled ? 'يعمل' : 'متوقف')}
    </div>
    <div class="row2">
      <div class="stackcol">
        ${card({ title: 'بيانات العيادة', body: settingsForm })}
      </div>
      <div class="stackcol">
        ${card({ title: 'أرقام الاستقبال', desc: 'تظهر للعميل عند التحويل لموظف', body: staffBody })}
        ${card({ title: 'أيام الإجازة', desc: 'توقف الحجز في هذا اليوم', body: daysOffBody })}
      </div>
    </div>
    ${card({ title: 'الدكاترة وأوقات الدوام', desc: 'المواعيد المتاحة تتحسب من هنا', body: doctorsBody + `
      <form method="post" action="/admin/clinics/${biz.id}/doctors" class="grid grid-3" style="margin-top:14px">
        ${field('دكتور جديد', input('name', '', { placeholder: 'د. نورة العتيبي', required: true }))}
        ${field('التخصص', input('specialty', '', { placeholder: 'تقويم أسنان' }))}
        <div style="display:flex;align-items:flex-end"><button class="btn" type="submit">إضافة دكتور</button></div>
      </form>` })}
    ${card({ title: 'الخدمات والأسعار', desc: 'الأسعار هنا هي اللي يجاوب بها البوت', body: servicesBody })}
    ${card({ title: 'الحجوزات', body: `<div class="table-scroll">${bookingsBody}</div>` })}
    ${card({ title: 'طلبات التحويل لموظف', body: handoffsBody })}`,
  }));
});

router.post('/clinics/:id/settings', (req, res) => {
  const db = getDb();
  const audit = require('../lib/audit');
  const b = req.body;
  const before = db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.params.id);
  db.prepare(
    `UPDATE businesses SET name = ?, city = ?, address = ?, phone = ?, whatsapp = ?, timezone = ?,
       currency = ?, bot_name = ?, greeting = ?, bot_enabled = ?, customization_open = ? WHERE id = ?`
  ).run(
    b.name || 'بدون اسم', b.city || null, b.address || null, b.phone || null, b.whatsapp || null,
    b.timezone || 'Asia/Riyadh', b.currency || 'SAR', b.bot_name || 'سارة', b.greeting || null,
    b.bot_enabled ? 1 : 0, b.customization_open ? 1 : 0, req.params.id
  );
  const after = db.prepare('SELECT * FROM businesses WHERE id = ?').get(req.params.id);
  audit.recordRowDiff(db, Number(req.params.id), 'settings', before, after, audit.SETTINGS_LABELS,
    (req.session && req.session.adminUser) || 'مالك المنصة');
  res.redirect(`/admin/clinics/${req.params.id}?ok=` + encodeURIComponent('تم الحفظ'));
});

router.post('/clinics/:id/services', (req, res) => {
  const db = getDb();
  const b = req.body;
  if (b.name) {
    db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
      .run(req.params.id, b.name, Number(b.price) || 0, Number(b.duration_minutes) || 30);
  }
  res.redirect(`/admin/clinics/${req.params.id}?ok=` + encodeURIComponent('تمت إضافة الخدمة'));
});

router.post('/services/:id', (req, res) => {
  const db = getDb();
  const s = db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!s) return res.redirect('/admin');
  db.prepare('UPDATE services SET name = ?, price = ?, duration_minutes = ?, active = ? WHERE id = ?')
    .run(req.body.name || s.name, Number(req.body.price) || 0, Number(req.body.duration_minutes) || s.duration_minutes, req.body.active ? 1 : 0, s.id);
  res.redirect(`/admin/clinics/${s.business_id}?ok=` + encodeURIComponent('تم تحديث الخدمة'));
});

router.post('/services/:id/delete', (req, res) => {
  const db = getDb();
  const s = db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (s) {
    const used = db.prepare('SELECT COUNT(*) c FROM bookings WHERE service_id = ?').get(s.id).c;
    if (used) {
      db.prepare('UPDATE services SET active = 0 WHERE id = ?').run(s.id);
    } else {
      db.prepare('DELETE FROM services WHERE id = ?').run(s.id);
    }
  }
  res.redirect(`/admin/clinics/${s.business_id}?ok=` + encodeURIComponent('تم حذف الخدمة'));
});

router.post('/clinics/:id/doctors', (req, res) => {
  const db = getDb();
  if (req.body.name) {
    const info = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
      .run(req.params.id, req.body.name, req.body.specialty || null);
    const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (let wd = 0; wd <= 4; wd++) ins.run(info.lastInsertRowid, wd, '09:00', '17:00');
  }
  res.redirect(`/admin/clinics/${req.params.id}?ok=` + encodeURIComponent('تمت إضافة الدكتور'));
});

router.post('/doctors/:id/update', (req, res) => {
  const db = getDb();
  const d = db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.params.id);
  if (!d) return res.redirect('/admin');
  db.prepare('UPDATE doctors SET name = ?, specialty = ? WHERE id = ?')
    .run(req.body.name || d.name, req.body.specialty || null, d.id);
  res.redirect(`/admin/clinics/${d.business_id}?ok=` + encodeURIComponent('تم تحديث الدكتور'));
});

router.post('/doctors/:id/hours', (req, res) => {
  const db = getDb();
  const d = db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.params.id);
  if (!d) return res.redirect('/admin');
  saveHours(db, d.id, req.body);
  const warned = bookingLib.warnAffectedBookings(db, d.business_id, d.id, 'outside_hours', { by: 'مالك المنصة' });
  res.redirect(`/admin/clinics/${d.business_id}?ok=` + encodeURIComponent('تم حفظ أوقات الدوام' + (warned.count ? ` — ${warned.count} حجز صار خارج الأوقات الجديدة` : '')));
});

router.post('/doctors/:id/delete', (req, res) => {
  const db = getDb();
  const d = db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.params.id);
  if (d) {
    const used = db.prepare("SELECT COUNT(*) c FROM bookings WHERE doctor_id = ? AND status = 'confirmed'").get(d.id).c;
    if (used) db.prepare('UPDATE doctors SET active = 0 WHERE id = ?').run(d.id);
    else db.prepare('DELETE FROM doctors WHERE id = ?').run(d.id);
    // A doctor switched off still has patients booked with him: the desk is told
    // which ones, and decides. Nothing moves on its own.
    if (used) bookingLib.warnAffectedBookings(db, d.business_id, d.id, 'doctor_inactive', { by: 'مالك المنصة' });
  }
  res.redirect(`/admin/clinics/${d.business_id}?ok=` + encodeURIComponent('تم حذف الدكتور'));
});

router.post('/clinics/:id/daysoff', (req, res) => {
  const db = getDb();
  if (req.body.date) {
    const doctorId = req.body.doctor_id ? Number(req.body.doctor_id) : null;
    db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, ?, ?, ?)')
      .run(req.params.id, doctorId, req.body.date, req.body.reason || null);
    const doctors = doctorId
      ? [doctorId]
      : db.prepare('SELECT id FROM doctors WHERE business_id = ? AND active = 1').all(req.params.id).map((row) => row.id);
    for (const id of doctors) bookingLib.warnAffectedBookings(db, req.params.id, id, 'day_off', { by: 'مالك المنصة' });
  }
  res.redirect(`/admin/clinics/${req.params.id}?ok=` + encodeURIComponent('تمت إضافة الإجازة'));
});

router.post('/daysoff/:id/delete', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT * FROM days_off WHERE id = ?').get(req.params.id);
  if (row) db.prepare('DELETE FROM days_off WHERE id = ?').run(row.id);
  res.redirect(`/admin/clinics/${row ? row.business_id : ''}?ok=` + encodeURIComponent('تم الحذف'));
});

router.post('/clinics/:id/staff', (req, res) => {
  const db = getDb();
  if (req.body.name && req.body.phone) {
    db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
      .run(req.params.id, req.body.name, req.body.phone);
  }
  res.redirect(`/admin/clinics/${req.params.id}?ok=` + encodeURIComponent('تمت إضافة الرقم'));
});

router.post('/staff/:id/delete', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT * FROM staff_contacts WHERE id = ?').get(req.params.id);
  if (row) db.prepare('DELETE FROM staff_contacts WHERE id = ?').run(row.id);
  res.redirect(`/admin/clinics/${row ? row.business_id : ''}?ok=` + encodeURIComponent('تم الحذف'));
});

router.post('/bookings/:id/cancel', async (req, res) => {
  const db = getDb();
  const booking = require('../lib/booking');
  const waitlist = require('../lib/waitlist');
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(req.params.id);
  const result = row ? booking.cancelBooking(db, row.id, row.business_id) : { ok: false };
  const offers = (result.recovery && result.recovery.offers) || [];
  if (offers.length) await waitlist.deliver(db, offers);
  const note = offers.length ? 'تم إلغاء الحجز وعرضه على قائمة الانتظار' : 'تم إلغاء الحجز';
  res.redirect(`/admin/clinics/${row ? row.business_id : ''}?ok=` + encodeURIComponent(note));
});

/* ---------------- backup and restore ---------------- */

function backupFiles(db) {
  const fs = require('fs');
  const dir = require('../lib/backup').dirFor(require('../lib/backup').dbPathOf(db));
  try {
    return fs.readdirSync(dir).filter((name) => /^botstudio-.*\.db(\.enc)?$/.test(name)).sort().reverse()
      .map((name) => ({ name, path: dir + '/' + name, bytes: fs.statSync(dir + '/' + name).size }));
  } catch (err) {
    return [];
  }
}

router.get('/backup', (req, res) => {
  const db = getDb();
  const backup = require('../lib/backup');
  const runs = backup.recent(db, 12);
  const files = backupFiles(db);
  const lastOk = backup.lastOk(db);
  const lastFail = backup.lastFailed(db);
  const offsite = require('../lib/offsite');
  const copies = offsite.recent(db, 8);
  const lastCopy = offsite.lastOk(db);
  const targets = offsite.targets();
  const where = targets.map((t) => (t.kind === 'folder' ? 'مجلد ' + t.to : 'رابط ' + t.to)).join(' و ');
  const copyRow = (c) => `<tr>
    <td>${e(whenAr(c.created_at))}</td>
    <td>${c.kind === 'folder' ? 'مجلد' : 'رابط'}</td>
    <td class="mono" dir="ltr">${e(c.destination)}</td>
    <td>${c.status === 'ok' ? badge('وصلت', 'ok') : badge('فشلت', 'danger')}</td>
    <td>${c.bytes == null ? '—' : Math.round(c.bytes / 1024) + ' ك.ب'}</td>
    <td>${c.error ? `<span class="muted mono" dir="ltr" style="font-size:11px">${e(c.error)}</span>` : '—'}</td>
  </tr>`;
  const row = (r) => `<tr>
    <td>${e(whenAr(r.finished_at || r.started_at))}</td>
    <td>${r.status === 'ok' ? badge('سليمة', 'ok') : badge('فاشلة', 'danger')}</td>
    <td class="mono" dir="ltr">${e(r.path ? r.path.split('/').pop() : '—')}</td>
    <td>${r.bytes == null ? '—' : Math.round(r.bytes / 1024) + ' ك.ب'}</td>
    <td>${r.businesses == null ? '—' : e(String(r.businesses))}</td>
    <td>${r.bookings == null ? '—' : e(String(r.bookings))}</td>
    <td>${r.error ? e(backup.reasonAr(r.error)) + `<div class="muted mono" dir="ltr" style="font-size:11px">${e(r.error)}</div>` : '—'}</td>
    <td>${e(r.trigger_by || '')}</td>
  </tr>`;
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'النسخ الاحتياطي',
    subtitle: 'نسخة من قاعدة البيانات كلها، مفحوصة، وممكن ترجّعها',
    active: 'backup',
    owner: true,
    nav: ADMIN_NAV('backup'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    body: `${flash(req)}
    ${card({
      title: 'الحالة',
      desc: lastOk ? 'آخر نسخة سليمة: ' + whenAr(lastOk.finished_at || lastOk.started_at) : 'ما فيه نسخة سليمة بعد',
      actions: `<form method="post" action="/admin/backup"><button class="btn btn-sm" type="submit">خذ نسخة الآن</button></form>`,
      body: `${lastFail ? `<p class="chip danger" style="display:inline-block">آخر محاولة فاشلة: ${e(backup.reasonAr(lastFail.error))}</p>` : '<p>ما فيه فشل مسجل.</p>'}
        <p class="muted">النسخ تُحفظ داخل مجلد <span class="mono">backups</span> بجانب قاعدة البيانات، ويُحتفظ بآخر ${e(String(require('../lib/backup').KEEP))} نسخة.</p>`,
    })}
    ${card({
      title: 'خارج السيرفر',
      desc: targets.length ? 'النسخة بتتبعت كمان لـ ' + where : 'ما فيه وجهة خارجية مضبوطة',
      body: `${targets.length
        ? `<p>${lastCopy ? 'آخر نسخة وصلت: ' + e(whenAr(lastCopy.created_at)) : 'ما فيه نسخة وصلت بعد.'}</p>
           <p class="muted">الوجهة بتتضبط في إعدادات التشغيل: <span class="mono">OFFSITE_DIR</span> لمجلد مش على قرص السيرفر، أو <span class="mono">OFFSITE_URL</span> لرابط بياخد PUT (ومعه <span class="mono">OFFSITE_TOKEN</span> لو محتاج توكن).</p>`
        : `<p>النسخة دلوقتي بتتحفظ على نفس السيرفر، فلو السيرفر وقع بتضيع معاه. عشان تطلع برة، اضبط <span class="mono">OFFSITE_DIR</span> (مجلد على درايف أو NAS) أو <span class="mono">OFFSITE_URL</span> (رابط بياخد PUT من مساحة سحابية) في التشغيل، وأول نسخة بعدها هتتبعت لوحدها.</p>`}
        ${copies.length ? table(['الوقت', 'النوع', 'الوجهة', 'الحالة', 'الحجم', 'الخطأ'], [copies.map(copyRow)], 'ما فيه محاولات.') : ''}`,
    })}
    ${card({
      title: 'استعادة',
      desc: 'الاستعادة تستبدل قاعدة البيانات الحالية. تُحفظ نسخة من الحالة الحالية قبلها، وتُفحص النسخة بعدها.',
      body: files.length ? `<form method="post" action="/admin/backup/restore" class="form">
        <label class="field"><span class="field-label">كلمة مرور مالك المنصة</span>
          <input class="input" type="password" name="password" required></label>
        <table class="table">
          <thead><tr><th>النسخة</th><th>الحجم</th><th></th></tr></thead>
          <tbody>${files.map((f) => `<tr>
            <td class="mono" dir="ltr">${e(f.name)}</td>
            <td>${Math.round(f.bytes / 1024)} ك.ب</td>
            <td><button class="btn" type="submit" name="file" value="${e(f.path)}">استعادة هذه النسخة</button></td>
          </tr>`).join('')}</tbody>
        </table>
      </form>` : '<p>ما فيه نسخ محفوظة بعد.</p>',
    })}
    ${card({
      title: 'كل المحاولات',
      desc: 'كل نسخة أُخذت أو فشلت، مع سبب الفشل',
      body: table(['الوقت', 'الحالة', 'الملف', 'الحجم', 'عيادات', 'حجوزات', 'السبب', 'كيف'], [runs.map(row)], 'ما فيه محاولات بعد.'),
    })}`,
  }));
});

router.post('/backup', (req, res) => {
  const out = require('../lib/backup').run(getDb(), { trigger: 'manual' });
  const note = out.ok
    ? 'تم أخذ نسخة سليمة: ' + out.file.split('/').pop()
    : 'فشلت النسخة: ' + out.error;
  res.redirect('/admin/backup?' + (out.ok ? 'ok=' : 'err=') + encodeURIComponent(note));
});

router.post('/backup/restore', (req, res) => {
  const db = getDb();
  const backup = require('../lib/backup');
  const ownerPassword = require('../lib/ownerPassword');
  const store = require('../store');
  const file = String(req.body.file || '');
  const known = backupFiles(db).map((f) => f.path);
  if (!known.includes(file)) {
    return res.redirect('/admin/backup?err=' + encodeURIComponent('الملف المطلوب غير موجود.'));
  }
  if (!ownerPassword.verify(db, req.body.password || '')) {
    return res.redirect('/admin/backup?err=' + encodeURIComponent('كلمة المرور غير صحيحة.'));
  }
  const target = backup.dbPathOf(db);
  store.close();
  const out = backup.restoreTo(target, file);
  store.reopen();
  if (!out.ok) {
    return res.redirect('/admin/backup?err=' + encodeURIComponent('فشلت الاستعادة: ' + out.error));
  }
  const counts = out.counts || {};
  const note = 'تمت الاستعادة: ' + (counts.businesses || 0) + ' ' + i18n.arNoun(counts.businesses || 0, 'clinic') + ' و' + (counts.bookings || 0) + ' ' + i18n.arNoun(counts.bookings || 0, 'booking') + '، والنسخة الاحتياطية للحالة السابقة محفوظة.';
  res.redirect('/admin/backup?ok=' + encodeURIComponent(note));
});

module.exports = router;
