'use strict';
// /dashboard — the home screen: what happened today, what needs a human, and
// where the clinic stands with its plan. Every number is a real query.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, table, flash, band, cols, panel, statCard, areaChart, attention, activity, bars } = require('../views/layout');
const staff = require('../lib/staff');
const plans = require('../lib/plans');
const reports = require('../lib/reports');
const booking = require('../lib/booking');
const pages = require('../lib/botpages');
const decisions = require('../lib/decisions');
const metrics = require('../lib/metrics');
const platform = require('../lib/platform');
const overnight = require('../lib/overnight');
const { addDays, weekdayOf, formatTimeAr, AR_WEEKDAYS } = require('../lib/time');

const router = express.Router();
router.use(staff.requireStaff);

function todayIn(timezone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch (err) {
    return new Date().toISOString().slice(0, 10);
  }
}

// A clinic with two bookings on one doctor at the same time has to see it the
// moment it opens the product, not when it thinks to look.
function overlapBand(conflicts, href) {
  if (!conflicts || !conflicts.open) return '';
  const n = conflicts.open;
  return `<a class="overlap-band" href="${e(href)}">
      <span class="ob-ic">!</span>
      <span class="ob-txt"><b>${e(String(n))} ${n === 1 ? 'تعارض في المواعيد' : 'تعارضات في المواعيد'}</b> — حجزان لطبيب واحد في نفس الوقت. راجعهما وقرر.</span>
      <span class="ob-go">راجعها</span>
    </a>`;
}


// The trial, said on the page the clinic lands on: how many days are left and
// how many messages it has sent against its allowance, so nobody is surprised.
function trialLine(db, scope) {
  if (!scope.businessId) return '';
  const plans = require('../lib/plans');
  const state = plans.state(db, scope.businessId);
  if (state.status !== 'trial') return '';
  const used = state.used.messages;
  const allowance = state.messageAllowance == null
    ? 'والحد ما تحدد بعد'
    : 'من ' + String(state.messageAllowance);
  return `<div class="flash flash-ok">تجربة — باقي ${e(String(state.trialDaysLeft))} يوم، والرسائل هذا الشهر ${e(String(used))} ${e(allowance)}.</div>`;
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const today = todayIn(biz.timezone);
  const report = reports.collect(db, scope.businessId, today, today, { compare: false });
  const state = plans.state(db, scope.businessId);

  const live = metrics.now(db, scope.businessId);
  const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(scope.businessId);
  const connected = channel && channel.status === 'connected';

  const recent = db.prepare(
    `SELECT id, customer_name, customer_phone, channel, status, updated_at FROM chat_sessions
      WHERE business_id = ? ORDER BY updated_at DESC LIMIT 6`
  ).all(scope.businessId);

  // The bar and the numbers only mean something once a limit exists. A limit
  // nobody chose is not shown as if it were the deal.
  const allowance = state.messageAllowance;
  const convLimit = allowance == null ? null : state.limits.conversations;
  const usedPct = allowance == null ? 0 : Math.min(100, Math.round((state.used.messages / Math.max(1, allowance)) * 100));

  const setupSteps = [
    { label: 'البوت جاهز', done: Boolean(biz.bot_enabled) },
    { label: 'قناة واتساب', done: Boolean(connected) },
    { label: 'قاعدة معرفة', done: state.used.knowledge > 0 },
    { label: 'خطة مفعّلة', done: state.status === 'active' },
  ];
  const left = setupSteps.filter((step) => !step.done);

  const doneCount = setupSteps.filter((s) => s.done).length;
  const hero = `<div class="hero-main">
      <div class="hero-ring" style="--pct:${doneCount * 25}">
        <span>${e(String(doneCount * 25))}%</span>
        <small>جاهز</small>
      </div>
      <div class="hero-text">
        <div class="eyebrow">${left.length ? 'باقي خطوة وتكتمل' : 'كل شي جاهز'}</div>
        <h2>${left.length ? 'باقي ' + e(String(left.length)) + ' خطوة' : 'البوت شغال بالكامل'}</h2>
        <p>${left.length ? 'أكمل: ' + e(left.map((s) => s.label).join('، ')) + '.' : 'يرد ويحجز ويحوّل لك اللي يحتاج تدخل.'}</p>
      </div>
    </div>
    <div class="btn-row" style="margin-top:10px">
      ${connected ? '' : `<a class="btn btn-sm btn-primary" href="${e(pages.link('/channels', scope))}">اربط واتساب</a>`}
      ${state.status === 'active' ? '' : `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">اختر خطة</a>`}
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">افتح المحادثات</a>
    </div>`;

  // The two decisions worth the most right now, straight on the home screen.
  const decisionModel = decisions.build(db, scope.businessId, {});
  const topCards = decisionModel.cards.slice(0, 2);
  const decisionBlock = topCards.length ? `<section class="stack">
    <div class="section-head">
      <div><h2>قرارات تستاهل انتباهك</h2>
        <p class="muted">محسوبة من أرقام آخر ٣٠ يوم — كل واحدة فيها الرقم والسبب والحل.</p></div>
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/reports', scope, { tab: 'decisions' }))}">كل القرارات</a>
    </div>
    <div class="decision-grid">${topCards.map((card) => `<article class="decision-card is-compact">
      <h3>${e(card.title)}</h3>
      <p class="decision-why">${e(card.why)}</p>
      <div class="btn-row decision-actions">
        ${card.action ? `<form method="post" action="${e(pages.link('/reports/decisions/act', scope))}">
          <input type="hidden" name="key" value="${e(card.action.key || card.key)}">
          <input type="hidden" name="act" value="${e(card.action.act)}">
          <input type="hidden" name="name" value="${e(card.action.name || '')}">
          <input type="hidden" name="hour" value="${e(card.action.hour == null ? '' : String(card.action.hour))}">
          <button class="btn btn-sm" type="submit">${e(card.action.label)}</button>
        </form>` : ''}
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/reports', scope, { tab: 'decisions' }))}">التفاصيل</a>
      </div>
    </article>`).join('')}</div>
  </section>` : '';

  // Only a row that needs a person carries a word; "تم" on every line is a column
  // of identical chips that says nothing.
  const statusOf = (row) => (row.status === 'needs' ? badge('\u064a\u062d\u062a\u0627\u062c \u062a\u062f\u062e\u0644\u0643', 'warn') : '');

  const recentList = recent.slice(0, 5).map((row) => `<a class="mini-row" href="${e(pages.link('/inbox', scope, { session: row.id }))}">
    <span class="mini-main">
      <strong>${e(row.customer_name || (row.channel === 'whatsapp' ? '\u0632\u0627\u0626\u0631 \u0648\u0627\u062a\u0633\u0627\u0628' : '\u0632\u0627\u0626\u0631 \u0627\u0644\u0645\u0648\u0642\u0639'))}</strong>
      <span class="muted">${row.customer_name ? e(row.channel === 'whatsapp' ? '\u0648\u0627\u062a\u0633\u0627\u0628' : '\u0627\u0644\u0645\u0648\u0642\u0639') + ' \u00b7 ' : ''}${e(String(row.updated_at || '').slice(11, 16))}</span>
    </span>
    ${statusOf(row)}
  </a>`).join('');

  // The rail already says where you are, and the switcher already names the
  // clinic. So the page head is the greeting, and its line is today's facts,
  // instead of three labels repeating each other.

  // The home screen has to carry its own weight: the appointments that are
  // actually coming, and the shape of the next week, from the clinic's rows.
  const upcoming = platform.bookingRows(db, scope.businessId, { from: today })
    .filter((row) => !platform.isCanceled(row.status))
    .slice(0, 6);
  const whenLabel = (startAt) => {
    const day = startAt.slice(0, 10);
    const time = formatTimeAr(startAt.slice(11, 16));
    if (day === today) return 'اليوم ' + time;
    if (day === addDays(today, 1)) return 'غداً ' + time;
    return day.slice(8, 10) + '/' + day.slice(5, 7) + ' · ' + time;
  };
  // ---- the numbers that lead the screen -------------------------------------
  const dayRange = (n) => { const out = []; for (let i = n - 1; i >= 0; i--) out.push(addDays(today, -i)); return out; };
  const week = dayRange(7);
  const fortnight = dayRange(14);
  const convOf = (day) => db.prepare(
    "SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND substr(updated_at, 1, 10) = ?"
  ).get(scope.businessId, day).c;
  const bookOf = (day) => db.prepare(
    "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled','canceled','no_show','noshow')"
  ).get(scope.businessId, day + '%').c;
  const needsOf = (day) => db.prepare(
    "SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'needs' AND substr(updated_at, 1, 10) = ?"
  ).get(scope.businessId, day).c;
  const convByDay = week.map(convOf);
  const bookByDay = week.map(bookOf);
  const needsByDay = week.map(needsOf);
  const chartSeries = fortnight.map((day) => ({ day, value: convOf(day) }));
  // The clinic home draws the appointments it books, not the traffic: the same
  // shape the platform dashboard draws for conversations.
  const chartDays = Number(req.query.days) === 7 ? 7 : 14;
  const bookSeries = dayRange(chartDays).map((day) => ({ day, value: bookOf(day) }));

  // A delta is only drawn when there is a yesterday to compare against.
  const deltaOf = (series) => {
    const last = series[series.length - 1] || 0;
    const prev = series[series.length - 2] || 0;
    if (!prev && !last) return { text: 'بلا تغيير', tone: 'flat' };
    if (!prev) return { text: 'أول يوم فيه نشاط', tone: 'good' };
    const pct = Math.round(((last - prev) / prev) * 100);
    if (!pct) return { text: 'مثل أمس', tone: 'flat' };
    return { text: (pct > 0 ? '+' : '') + pct + '%', tone: pct > 0 ? 'good' : 'bad' };
  };

  const pendingBookings = upcoming.filter((row) => row.status === 'pending').length;

  const attnRows = [];
  if (live.needs > 0) {
    attnRows.push({
      n: live.needs,
      title: 'محادثات تنتظر موظف',
      why: 'العميل ينتظر رد، والبوت وقف عند هذي النقطة.',
      href: pages.link('/inbox', scope),
    });
  }
  if (pendingBookings > 0) {
    attnRows.push({
      n: pendingBookings,
      title: 'حجوزات بانتظار التأكيد',
      why: 'التأكيد يقلل الإلغاء ويخلي الموعد ثابت.',
      href: '/clinic/bookings',
    });
  }
  if (left.length > 0) {
    attnRows.push({
      n: left.length,
      title: 'خطوات تشغيل ناقصة',
      why: 'باقي: ' + left.map((step) => step.label).join('، ') + '.',
      href: connected ? pages.link('/billing', scope) : pages.link('/channels', scope),
    });
  }

  const attentionCard = `<section class="card">
    <div class="card-h"><h3>يحتاج انتباهك</h3><span class="sub">${attnRows.length ? e(String(attnRows.length)) + ' بنود' : 'ما فيه شي معلّق'}</span></div>
    ${attention(attnRows)}
  </section>`;

  const chartSeg = `<div class="seg">${[[7, '٧ أيام'], [14, '١٤ يوم']].map(([n, label]) => (
    n === chartDays ? `<b class="on">${label}</b>` : `<a href="${e(pages.link('/dashboard', scope, { days: n }))}">${label}</a>`
  )).join('')}</div>`;
  const chartCard = `<section class="card">
    <div class="card-h"><h3>الحجوزات اليومية</h3><span class="sub">آخر ${chartDays} يوم</span>
      <div class="r">${chartSeg}<a class="btn btn-sm btn-ghost" href="${e(pages.link('/analytics', scope))}">التحليلات</a></div></div>
    <div class="card-b">${areaChart(bookSeries, { label: 'عدد الحجوزات في اليوم' })}</div>
  </section>`;

  // The strongest single decision, with the action that acts on it.
  const lead = topCards[0];
  const decisionCard = lead ? `<section class="card">
    <div class="card-h"><h3>قرار الأسبوع</h3><span class="sub">محسوب من أرقام آخر ٣٠ يوم</span></div>
    <div class="card-b">
      <div class="decision-lead">
        <b>${e(lead.title)}</b>
        <p class="muted">${e(lead.why)}</p>
        <div class="btn-row">
          ${lead.action ? `<form method="post" action="${e(pages.link('/reports/decisions/act', scope))}">
            <input type="hidden" name="key" value="${e(lead.action.key || lead.key)}">
            <input type="hidden" name="act" value="${e(lead.action.act)}">
            <input type="hidden" name="name" value="${e(lead.action.name || '')}">
            <input type="hidden" name="hour" value="${e(lead.action.hour == null ? '' : String(lead.action.hour))}">
            <button class="btn btn-sm" type="submit">${e(lead.action.label)}</button>
          </form>` : ''}
          <a class="btn btn-sm btn-ghost" href="${e(pages.link('/reports', scope, { tab: 'decisions' }))}">كل القرارات</a>
        </div>
      </div>
    </div>
  </section>` : '';

  const upcomingRows = upcoming.map((row) => ({
    icon: 'book',
    title: row.patient_name + ' · ' + row.service_name,
    sub: whenLabel(row.start_at) + ' · ' + row.doctor_name,
    pill: row.status === 'pending' ? { text: 'بانتظار التأكيد', tone: 'warn' } : null,
    href: '/clinic/bookings',
  }));
  const upcomingCard = `<section class="card">
    <div class="card-h"><h3>الحجوزات القادمة</h3><span class="sub">${e(String(upcoming.length))} موعد</span>
      <div class="r"><a class="btn btn-sm btn-ghost" href="/clinic/bookings">كل الحجوزات</a></div></div>
    <div class="card-b">${upcoming.length
      ? activity(upcomingRows)
      : '<div class="empty"><b>لا مواعيد قادمة</b><p>أول ما يحجز مريض عبر البوت أو من الاستقبال، يظهر موعده هنا.</p></div>'}</div>
  </section>`;

  const serviceRows = db.prepare(
    `SELECT COALESCE(s.name, 'غير محدد') AS label, COUNT(*) AS value
       FROM bookings b LEFT JOIN services s ON s.id = b.service_id
      WHERE b.business_id = ? AND b.start_at >= ?
        AND b.status NOT IN ('cancelled','canceled','no_show','noshow')
      GROUP BY COALESCE(s.name, 'غير محدد') ORDER BY value DESC LIMIT 5`
  ).all(scope.businessId, addDays(today, -30)).map((row) => ({ label: row.label, value: row.value }));
  const servicesCard = `<section class="card">
    <div class="card-h"><h3>الخدمات الأكثر طلباً</h3><span class="sub">آخر ٣٠ يوم</span></div>
    <div class="card-b">${bars(serviceRows)}</div>
  </section>`;

  const recentRows = recent.map((row) => ({
    icon: 'chat',
    title: row.customer_name || (row.channel === 'whatsapp' ? 'زائر واتساب' : 'زائر الموقع'),
    sub: row.channel === 'whatsapp' ? 'واتساب' : 'الموقع',
    pill: row.status === 'needs' ? { text: 'يحتاج تدخلك', tone: 'warn' } : null,
    time: String(row.updated_at || '').slice(11, 16),
    href: pages.link('/inbox', scope, { session: row.id }),
  }));
  const recentCard = `<section class="card">
    <div class="card-h"><h3>أحدث المحادثات</h3><span class="sub"></span>
      <div class="r"><a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">كل المحادثات</a></div></div>
    <div class="card-b">${recent.length ? activity(recentRows) : '<div class="empty">ما فيه محادثات بعد.</div>'}</div>
  </section>`;

  const usageCard = card({
    title: 'الاشتراك والاستخدام',
    desc: state.plan.name + ' · ' + state.label,
    body: `<div class="usage-line">
      <div class="usage-bar"><span style="width:${usedPct}%"></span></div>
      <div class="usage-text">${e(String(state.used.messages))} من ${allowance == null ? 'ما تحدد' : e(String(allowance))} رسالة هذا الشهر</div>
    </div>
    <div class="usage-line">
      <div class="usage-text">${e(String(state.used.conversations))} محادثة${convLimit == null ? ' — الحد ما تحدد' : ' من ' + e(String(convLimit))}</div>
    </div>
    <p class="muted">${state.status === 'trial' ? 'باقي ' + e(String(state.trialDaysLeft)) + ' يوم في التجربة، بدون بطاقة.' : 'التجديد ' + e(String(state.periodEnd || '').slice(0, 10))}</p>`,
    actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">الاشتراك</a>`,
  });

  const setupPanel = panel({
    key: 'setup',
    title: 'خطوات التشغيل',
    summary: `${doneCount} من ${setupSteps.length} جاهزة`,
    body: hero,
  });

  // The seven days ahead, from the clinic's own calendar: what is booked, and
  // whether the clinic opens that day at all.
  const ahead = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(today, i);
    const wd = weekdayOf(day);
    const open = db.prepare('SELECT is_open FROM business_hours WHERE business_id = ? AND weekday = ?').get(scope.businessId, wd);
    const count = db.prepare(
      "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled','canceled','no_show','noshow')"
    ).get(scope.businessId, day + '%').c;
    ahead.push({ day, wd, count, closed: open ? !open.is_open : false });
  }
  const aheadRows = ahead.map((row) => `<a class="day-row" href="${e(pages.link('/bookings/day', scope, { date: row.day }))}">
    <span class="day-when"><b>${e(AR_WEEKDAYS[row.wd])}</b><small>${e(row.day.slice(8, 10) + '/' + row.day.slice(5, 7))}</small></span>
    <span class="day-state${row.closed ? ' is-closed' : ''}">${row.closed ? 'إجازة' : e(String(row.count)) + ' موعد'}</span>
  </a>`).join('');
  const aheadCard = `<section class="card">
    <div class="card-h"><h3>الأيام السبعة القادمة</h3><span class="sub">من اليوم</span></div>
    <div class="card-b tight"><div class="day-list">${aheadRows}</div></div>
  </section>`;


  // ---- what came in while the doors were shut -------------------------------
  // The first thing a clinic reads in the morning. The window is the last
  // stretch the clinic was closed, taken from its own hours, and the three
  // numbers are queries over exactly that window.
  const shut = overnight.lastClosedWindow(db, scope.businessId, biz.timezone);
  const night = overnight.counts(db, scope.businessId, shut);
  // Bookings the bot took while the doors were shut and nobody has confirmed.
  // Holds that arrived inside the same window the card describes: a hold from
  // last week is the morning list's business, not tonight's card.
  const held = shut ? db.prepare(
    "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND status = 'pending' AND created_at >= ? AND created_at < ?"
  ).get(scope.businessId, shut.start, shut.end).c : 0;
  const hoursOf = shut ? Math.max(1, Math.round((Date.parse(shut.end.replace(' ', 'T') + 'Z') - Date.parse(shut.start.replace(' ', 'T') + 'Z')) / 3600000)) : 0;
  const windowText = shut
    ? 'من ' + formatTimeAr(shut.startWall.time) + ' إلى ' + (shut.openNow ? formatTimeAr(shut.endWall.time) : 'الآن') + ' · ' + String(hoursOf) + ' ساعة'
    : '';
  const overnightBlock = night ? `<section class="card overnight-card">
    <div class="card-h"><h3>${shut.openNow ? 'الليلة' : 'بعد ما قفلت'}</h3><span class="sub">${e(windowText)}</span>
      <div class="r">${held ? `<a class="btn btn-sm btn-primary" href="/bookings?status=pending">راجع ${e(String(held))} بحاجة تأكيد</a>` : (night.needs ? `<a class="btn btn-sm" href="${e(pages.link('/inbox', scope))}">افتح المحادثات</a>` : '')}</div></div>
    <div class="card-b">
      ${band([
        { label: 'محادثات', value: String(night.conversations) },
        { label: 'حجوزات', value: String(night.bookings) },
        { label: 'يحتاجون موظف', value: String(night.needs) },
        held ? { label: 'بحاجة تأكيد', value: String(held) } : null,
      ])}
      <p class="muted" style="margin-top:10px">${held
        ? 'في ' + String(held) + ' حجز محفوظ من الليل ينتظر موظف يثبته للمريض.'
        : night.conversations || night.bookings
        ? (night.needs ? 'في ناس ردّ عليهم البوت وهم ينتظرون موظف من ذاك الوقت.' : 'كل اللي دخل انحجز أو انرد عليه، وما فيه أحد ينتظر.')
        : 'ما دخل ولا رسالة والعيادة مقفلة.'}</p>
    </div>
  </section>` : '';

  // «أم عبدالله» هو اسم، مش كلمة: التحية بالاسم كامل أحسن من قطعه لكلمة تقرأ غلط.
  const staffName = String(scope.name || '').trim();
  const nameParts = staffName.split(/\s+/).filter(Boolean);
  const kunya = ['أم', 'أبو', 'ابو', 'ابن', 'بنت'];
  const firstName = kunya.includes(nameParts[0]) && nameParts[1]
    ? nameParts[0] + ' ' + nameParts[1]
    : (nameParts[0] || '');
  // The head line carries today's facts in one line, the way the reference
  // shows it: four readings, no boxes, nothing to decode.
  // Each reading keeps its data-live key: the head line is still the same number
  // the numbers tab and the decisions board print, and the live refresh still
  // finds it.
  const change = (today, yesterday) => {
    if (!yesterday && !today) return null;
    const diff = today - yesterday;
    if (!diff) return { text: 'مثل أمس', tone: 'flat' };
    return { text: (diff > 0 ? '+' : '') + diff, tone: diff > 0 ? 'good' : 'bad' };
  };
  const reading = (label, value, key, delta) => `<span class="reading"><span class="reading-label">${e(label)}</span>` +
    `<b data-live="${e(key)}">${e(String(value))}</b>` +
    (delta ? `<span class="reading-delta is-${e(delta.tone)}">${e(delta.text)}</span>` : '') +
    '</span>';
  const readings = [
    reading('محادثات اليوم', report.conversations, 'conversations', change(convByDay[6], convByDay[5])),
    reading('يحتاج تدخلك', live.needs, 'needs', live.needs > 0 ? { text: 'بانتظار رد', tone: 'bad' } : { text: 'صفر', tone: 'good' }),
    reading('مفتوحة الآن', live.open_sessions, 'open_sessions', null),
    reading('حجوزات اليوم', report.bookings.confirmed, 'confirmed', change(bookByDay[6], bookByDay[5])),
  ].join('');

  res.send(shell({
    title: 'أهلاً ' + firstName,
    subtitleHtml: readings,
    active: 'dashboard',
    nav: pages.nav(scope, 'dashboard'),
    userName: scope.name,
    live: { from: today, to: today },
    actions: `<a class="btn btn-ghost btn-sm" href="${e(pages.link('/reports', scope))}">التقارير</a>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/dashboard')}
    ${trialLine(db, scope)}
    ${overlapBand(booking.conflictSummary(db, scope.businessId), pages.link('/bookings/conflicts', scope))}
    ${overnightBlock}
    ${cols(
      `${decisionBlock}
      ${upcomingCard}
      ${attentionCard}
      ${chartCard}
      ${servicesCard}`,
      `${usageCard}
      ${recentCard}
      ${aheadCard}
      ${setupPanel}`
    )}`,
  }));
});

module.exports = router;
