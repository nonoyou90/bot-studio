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
const i18n = require('../lib/i18n');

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
function overlapBand(conflicts, href, lang) {
  if (!conflicts || !conflicts.open) return '';
  const n = conflicts.open;
  if (lang === 'en') {
    return `<a class="overlap-band" href="${e(href)}">
      <span class="ob-ic">!</span>
      <span class="ob-txt"><b>${e(String(n))} ${n === 1 ? 'booking conflict' : 'booking conflicts'}</b> — two bookings for one doctor at the same time. Review them and decide.</span>
      <span class="ob-go">Review</span>
    </a>`;
  }
  return `<a class="overlap-band" href="${e(href)}">
      <span class="ob-ic">!</span>
      <span class="ob-txt"><b>${e(String(n))} ${n === 1 ? 'تعارض في المواعيد' : 'تعارضات في المواعيد'}</b> — حجزان لطبيب واحد في نفس الوقت. راجعهما وقرر.</span>
      <span class="ob-go">راجعها</span>
    </a>`;
}


// The trial, said on the page the clinic lands on: how many days are left and
// how many messages it has sent against its allowance, so nobody is surprised.
function trialLine(db, scope, lang) {
  if (!scope.businessId) return '';
  const plans = require('../lib/plans');
  const state = plans.state(db, scope.businessId);
  if (state.status !== 'trial') return '';
  const en = lang === 'en';
  const used = state.used.messages;
  if (en) {
    const allowance = state.messageAllowance == null ? 'no limit set yet' : 'of ' + String(state.messageAllowance);
    return `<div class="flash flash-ok">Trial — ${e(String(state.trialDaysLeft))} ${state.trialDaysLeft === 1 ? 'day' : 'days'} left, and ${e(String(used))} messages this month ${e(allowance)}.</div>`;
  }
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

  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const clock = (hhmm) => (lang === 'en' ? i18n.timeEn(hhmm) : formatTimeAr(hhmm));
  const dayName = (iso) => (lang === 'en' ? i18n.dateEn(iso, true).split(',')[0].slice(0, 3) : AR_WEEKDAYS[weekdayOf(iso)]);
  const shortDate = (iso) => { const full = i18n.dateEn(iso, false).split(' '); return full[0] + ' ' + String(full[1] || '').slice(0, 3); };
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
    { label: T('البوت جاهز', 'Bot ready'), done: Boolean(biz.bot_enabled), href: '/bot', action: T('افتح محرر البوت', 'Open the bot editor') },
    { label: T('قناة واتساب', 'WhatsApp channel'), done: Boolean(connected), href: '/channels', action: T('اربط واتساب', 'Connect WhatsApp') },
    { label: T('قاعدة معرفة', 'Knowledge base'), done: state.used.knowledge > 0, href: '/knowledge', action: T('أضف معلومة', 'Add an entry') },
    { label: T('خطة مفعّلة', 'Active plan'), done: state.status === 'active', href: '/billing', action: T('اختر خطة', 'Choose a plan') },
  ];
  const left = setupSteps.filter((step) => !step.done);

  const doneCount = setupSteps.filter((s) => s.done).length;
  const hero = `<div class="hero-main">
      <div class="hero-ring" style="--pct:${doneCount * 25}">
        <span>${e(String(doneCount * 25))}%</span>
        <small>${T('جاهز', 'ready')}</small>
      </div>
      <div class="hero-text">
        <div class="eyebrow">${left.length ? T('باقي خطوة وتكتمل', 'One step to go') : T('كل شي جاهز', 'Everything is ready')}</div>
        <h2>${left.length ? T('باقي ', '') + e(String(left.length)) + T(' خطوة', left.length === 1 ? ' step left' : ' steps left') : T('البوت شغال بالكامل', 'The bot is fully running')}</h2>
        <p>${left.length ? T('أكمل: ', 'Finish: ') + e(left.map((s) => s.label).join(T('، ', ', '))) + '.' : T('يرد ويحجز ويحوّل لك اللي يحتاج تدخل.', 'It replies, books, and hands you whatever needs a person.')}</p>
      </div>
    </div>
    <div class="btn-row" style="margin-top:10px">
      ${connected ? '' : `<a class="btn btn-sm btn-primary" href="${e(pages.link('/channels', scope))}">${T('اربط واتساب', 'Connect WhatsApp')}</a>`}
      ${state.status === 'active' ? '' : `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">${T('اختر خطة', 'Choose a plan')}</a>`}
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">${T('افتح المحادثات', 'Open the conversations')}</a>
    </div>`;

  // The two decisions worth the most right now, straight on the home screen.
  const decisionModel = decisions.build(db, scope.businessId, { lang });
  const topCards = decisionModel.cards.slice(0, 2);
  const decisionBlock = topCards.length ? `<section class="stack">
    <div class="section-head">
      <div><h2>${T('قرارات تستاهل انتباهك', 'Decisions worth your attention')}</h2>
        <p class="muted">${T('محسوبة من أرقام آخر ٣٠ يوم — كل واحدة فيها الرقم والسبب والحل.', 'Worked out from the last 30 days, each with the number, the reason and the fix.')}</p></div>
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/reports', scope, { tab: 'decisions' }))}">${T('كل القرارات', 'All decisions')}</a>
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
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/reports', scope, { tab: 'decisions' }))}">${T('التفاصيل', 'Details')}</a>
      </div>
    </article>`).join('')}</div>
  </section>` : '';

  // Only a row that needs a person carries a word; "تم" on every line is a column
  // of identical chips that says nothing.
  const statusOf = (row) => (row.status === 'needs' ? badge(T('يحتاج تدخلك', 'Needs you'), 'warn') : '');

  const recentList = recent.slice(0, 5).map((row) => `<a class="mini-row" href="${e(pages.link('/inbox', scope, { session: row.id }))}">
    <span class="mini-main">
      <strong>${e(row.customer_name || (row.channel === 'whatsapp' ? T('زائر واتساب', 'WhatsApp visitor') : T('زائر الموقع', 'Website visitor')))}</strong>
      <span class="muted">${row.customer_name ? e(row.channel === 'whatsapp' ? T('واتساب', 'WhatsApp') : T('الموقع', 'Website')) + ' · ' : ''}<bdi dir="ltr">${e(String(row.updated_at || '').slice(11, 16))}</bdi></span>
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
    const time = clock(startAt.slice(11, 16));
    if (lang === 'en') {
      if (day === today) return 'Today ' + time;
      if (day === addDays(today, 1)) return 'Tomorrow ' + time;
      return i18n.dateEn(day, false) + ' · ' + time;
    }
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
    if (!prev && !last) return { text: T('بلا تغيير', 'no change'), tone: 'flat' };
    if (!prev) return { text: T('أول يوم فيه نشاط', 'first day with activity'), tone: 'good' };
    const pct = Math.round(((last - prev) / prev) * 100);
    if (!pct) return { text: T('مثل أمس', 'same as yesterday'), tone: 'flat' };
    return { text: (pct > 0 ? '+' : '') + pct + '%', tone: pct > 0 ? 'good' : 'bad' };
  };

  const pendingBookings = upcoming.filter((row) => row.status === 'pending').length;

  const attnRows = [];
  if (live.needs > 0) {
    attnRows.push({
      n: live.needs,
      title: T('محادثات تنتظر موظف', 'Conversations waiting for staff'),
      why: T('العميل ينتظر رد، والبوت وقف عند هذي النقطة.', 'The customer is waiting for a reply and the bot stopped there.'),
      href: pages.link('/inbox', scope),
    });
  }
  if (pendingBookings > 0) {
    attnRows.push({
      n: pendingBookings,
      title: T('حجوزات بانتظار التأكيد', 'Bookings waiting for confirmation'),
      why: T('التأكيد يقلل الإلغاء ويخلي الموعد ثابت.', 'Confirming cuts cancellations and holds the slot.'),
      href: '/clinic/bookings',
    });
  }
  if (left.length > 0) {
    attnRows.push({
      n: left.length,
      title: T('خطوات تشغيل ناقصة', 'Setup steps left'),
      why: T('باقي: ', 'Still missing: ') + left.map((step) => step.label).join(T('، ', ', ')) + '.',
      href: connected ? pages.link('/billing', scope) : pages.link('/channels', scope),
    });
  }

  const attentionCard = `<section class="card">
    <div class="card-h"><h3>${T('يحتاج انتباهك', 'Needs your attention')}</h3><span class="sub">${attnRows.length ? e(String(attnRows.length)) + T(' بنود', attnRows.length === 1 ? ' item' : ' items') : T('ما فيه شي معلّق', 'Nothing is waiting')}</span></div>
    ${attention(attnRows)}
  </section>`;

  const chartSeg = `<div class="seg">${[[7, T('٧ أيام', '7 days')], [14, T('١٤ يوم', '14 days')]].map(([n, label]) => (
    n === chartDays ? `<b class="on">${label}</b>` : `<a href="${e(pages.link('/dashboard', scope, { days: n }))}">${label}</a>`
  )).join('')}</div>`;
  const chartCard = `<section class="card">
    <div class="card-h"><h3>${T('الحجوزات اليومية', 'Daily bookings')}</h3><span class="sub">${T('آخر ', 'last ')}${chartDays}${T(' يوم', ' days')}</span>
      <div class="r">${chartSeg}<a class="btn btn-sm btn-ghost" href="${e(pages.link('/analytics', scope))}">${T('التحليلات', 'Analytics')}</a></div></div>
    <div class="card-b">${areaChart(bookSeries, { label: T('عدد الحجوزات في اليوم', 'Bookings per day'), lang })}</div>
  </section>`;

  // The strongest single decision, with the action that acts on it.
  const lead = topCards[0];
  const decisionCard = lead ? `<section class="card">
    <div class="card-h"><h3>${T('قرار الأسبوع', 'Decision of the week')}</h3><span class="sub">${T('محسوب من أرقام آخر ٣٠ يوم', 'Worked out from the last 30 days')}</span></div>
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
          <a class="btn btn-sm btn-ghost" href="${e(pages.link('/reports', scope, { tab: 'decisions' }))}">${T('كل القرارات', 'All decisions')}</a>
        </div>
      </div>
    </div>
  </section>` : '';

  const upcomingRows = upcoming.map((row) => ({
    icon: 'book',
    title: row.patient_name + ' · ' + row.service_name,
    sub: whenLabel(row.start_at) + ' · ' + row.doctor_name,
    pill: row.status === 'pending' ? { text: T('بانتظار التأكيد', 'Waiting for confirmation'), tone: 'warn' } : null,
    href: '/clinic/bookings',
  }));
  const upcomingCard = `<section class="card">
    <div class="card-h"><h3>${T('الحجوزات القادمة', 'Upcoming bookings')}</h3><span class="sub">${e(String(upcoming.length))} ${T('موعد', upcoming.length === 1 ? 'appointment' : 'appointments')}</span>
      <div class="r"><a class="btn btn-sm btn-ghost" href="/clinic/bookings">${T('كل الحجوزات', 'All bookings')}</a></div></div>
    <div class="card-b">${upcoming.length
      ? activity(upcomingRows)
      : `<div class="empty"><b>${T('لا مواعيد قادمة', 'No upcoming appointments')}</b><p>${T('أول ما يحجز مريض عبر البوت أو من الاستقبال، يظهر موعده هنا.', 'As soon as a patient books through the bot or at the desk, the appointment shows here.')}</p></div>`}</div>
  </section>`;

  const serviceRows = db.prepare(
    `SELECT COALESCE(s.name, 'غير محدد') AS label, COUNT(*) AS value
       FROM bookings b LEFT JOIN services s ON s.id = b.service_id
      WHERE b.business_id = ? AND b.start_at >= ?
        AND b.status NOT IN ('cancelled','canceled','no_show','noshow')
      GROUP BY COALESCE(s.name, 'غير محدد') ORDER BY value DESC LIMIT 5`
  ).all(scope.businessId, addDays(today, -30)).map((row) => ({ label: row.label === 'غير محدد' ? T('غير محدد', 'Not set') : row.label, value: row.value }));
  const servicesCard = `<section class="card">
    <div class="card-h"><h3>${T('الخدمات الأكثر طلباً', 'Most booked services')}</h3><span class="sub">${T('آخر ٣٠ يوم', 'last 30 days')}</span></div>
    <div class="card-b">${bars(serviceRows)}</div>
  </section>`;

  const recentRows = recent.map((row) => ({
    icon: 'chat',
    title: row.customer_name || (row.channel === 'whatsapp' ? T('زائر واتساب', 'WhatsApp visitor') : T('زائر الموقع', 'Website visitor')),
    sub: row.channel === 'whatsapp' ? T('واتساب', 'WhatsApp') : T('الموقع', 'Website'),
    pill: row.status === 'needs' ? { text: T('يحتاج تدخلك', 'Needs you'), tone: 'warn' } : null,
    time: String(row.updated_at || '').slice(11, 16),
    href: pages.link('/inbox', scope, { session: row.id }),
  }));
  const recentCard = `<section class="card">
    <div class="card-h"><h3>${T('أحدث المحادثات', 'Latest conversations')}</h3><span class="sub"></span>
      <div class="r"><a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">${T('كل المحادثات', 'All conversations')}</a></div></div>
    <div class="card-b">${recent.length ? activity(recentRows) : `<div class="empty">${T('ما فيه محادثات بعد.', 'No conversations yet.')}</div>`}</div>
  </section>`;

  const usageCard = card({
    title: T('الاشتراك والاستخدام', 'Subscription and usage'),
    desc: i18n.t(lang, state.plan.name) + ' · ' + i18n.t(lang, state.label),
    body: `<div class="usage-line">
      <div class="usage-bar"><span style="width:${usedPct}%"></span></div>
      <div class="usage-text">${allowance == null
        ? e(String(state.used.messages)) + T(' رسالة هذا الشهر — الحد ما تحدد', ' messages this month — no monthly limit on your plan')
        : e(String(state.used.messages)) + T(' من ', ' of ') + e(String(allowance)) + T(' رسالة هذا الشهر', ' messages this month')}</div>
    </div>
    <div class="usage-line">
      <div class="usage-text">${e(String(state.used.conversations))} ${T('محادثة', 'conversations')}${convLimit == null ? T(' — الحد ما تحدد', ' — no monthly limit on your plan') : T(' من ', ' of ') + e(String(convLimit))}</div>
    </div>
    <p class="muted">${state.status === 'trial'
      ? T('باقي ', '') + e(String(state.trialDaysLeft)) + T(' يوم في التجربة، بدون بطاقة.', state.trialDaysLeft === 1 ? ' day left in the trial, no card needed.' : ' days left in the trial, no card needed.')
      : (state.periodEnd ? T('التجديد ', 'Renews ') + e(lang === 'en' ? i18n.dateEn(String(state.periodEnd).slice(0, 10)) : String(state.periodEnd).slice(0, 10)) : '')}</p>`,
    actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">${T('الاشتراك', 'Subscription')}</a>`,
  });

  // Every step with its own state, and the door to walk through for the one
  // that is missing: a header that says "3 of 4" and lists nothing is a riddle.
  const setupList = setupSteps.map((step) => `<li class="setup-step${step.done ? ' is-done' : ''}">
      <span class="setup-state">${step.done ? '✓' : '○'}</span>
      <span class="setup-name">${e(step.label)}</span>
      ${step.done
        ? `<span class="muted">${T('جاهز', 'done')}</span>`
        : `<a class="btn btn-sm btn-ghost" href="${e(pages.link(step.href, scope))}">${e(step.action)}</a>`}
    </li>`).join('');
  const setupPanel = card({
    title: T('خطوات التشغيل', 'Setup steps'),
    desc: `${doneCount} ${T('من', 'of')} ${setupSteps.length} ${T('جاهزة', 'done')}`,
    body: `${hero}<ul class="setup-list">${setupList}</ul>`,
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
    <span class="day-when"><b>${e(dayName(row.day))}</b><small dir="ltr">${e(lang === 'en' ? shortDate(row.day) : row.day.slice(8, 10) + '/' + row.day.slice(5, 7))}</small></span>
    <span class="day-state${row.closed ? ' is-closed' : ''}">${row.closed ? T('إجازة', 'Closed') : e(String(row.count)) + T(' موعد', row.count === 1 ? ' appointment' : ' appointments')}</span>
  </a>`).join('');
  const aheadCard = `<section class="card">
    <div class="card-h"><h3>${T('الأيام السبعة القادمة', 'The next seven days')}</h3><span class="sub">${T('من اليوم', 'from today')}</span></div>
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
    ? T('من ', 'from ') + clock(shut.startWall.time) + T(' إلى ', ' to ') + (shut.openNow ? clock(shut.endWall.time) : T('الآن', 'now')) + ' · ' + String(hoursOf) + T(' ساعة', hoursOf === 1 ? ' hour' : ' hours')
    : '';
  const overnightBlock = night ? `<section class="card overnight-card">
    <div class="card-h"><h3>${shut.openNow ? T('الليلة', 'Tonight') : T('بعد ما قفلت', 'Since the clinic closed')}</h3><span class="sub">${e(windowText)}</span>
      <div class="r">${held ? `<a class="btn btn-sm btn-primary" href="/bookings?status=pending">${T('راجع ', 'Review ')}${e(String(held))} ${T('بحاجة تأكيد', 'waiting for confirmation')}</a>` : (night.needs ? `<a class="btn btn-sm" href="${e(pages.link('/inbox', scope))}">${T('افتح المحادثات', 'Open the conversations')}</a>` : '')}</div></div>
    <div class="card-b">
      ${band([
        { label: T('محادثات', 'Conversations'), value: String(night.conversations) },
        { label: T('حجوزات', 'Bookings'), value: String(night.bookings) },
        { label: T('يحتاجون موظف', 'Need staff'), value: String(night.needs) },
        held ? { label: T('بحاجة تأكيد', 'Need confirming'), value: String(held) } : null,
      ])}
      <p class="muted" style="margin-top:10px">${held
        ? T('في ', 'There ') + String(held) + T(' حجز محفوظ من الليل ينتظر موظف يثبته للمريض.', held === 1 ? 'booking was held overnight and needs someone to confirm it with the patient.' : 'bookings were held overnight and need someone to confirm them with the patient.')
        : night.conversations || night.bookings
        ? (night.needs ? T('في ناس ردّ عليهم البوت وهم ينتظرون موظف من ذاك الوقت.', 'The bot replied to some people and they have been waiting for staff since then.') : T('كل اللي دخل انحجز أو انرد عليه، وما فيه أحد ينتظر.', 'Everything that came in was booked or answered, and nobody is waiting.'))
        : T('ما دخل ولا رسالة والعيادة مقفلة.', 'Nothing came in while the clinic was closed.')}</p>
    </div>
  </section>` : '';

  // «أم عبدالله» هو اسم، مش كلمة: التحية بالاسم كامل أحسن من قطعه لكلمة تقرأ غلط.
  const staffName = String(scope.name || '').trim();
  // A greeting is the person's name, not their title: «د. ريم» greets as «ريم».
  const plainName = staffName.replace(/^(د\.?|dr\.?|الدكتور|الدكتورة)\s+/i, '').trim() || staffName;
  const nameParts = plainName.split(/\s+/).filter(Boolean);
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
    if (!diff) return { text: T('مثل أمس', 'same as yesterday'), tone: 'flat' };
    return { text: (diff > 0 ? '+' : '') + diff, tone: diff > 0 ? 'good' : 'bad' };
  };
  const reading = (label, value, key, delta) => `<span class="reading"><span class="reading-label">${e(label)}</span>` +
    `<b data-live="${e(key)}">${e(String(value))}</b>` +
    (delta ? `<span class="reading-delta is-${e(delta.tone)}">${e(delta.text)}</span>` : '') +
    '</span>';
  const readings = [
    reading(T('محادثات اليوم', 'Conversations today'), report.conversations, 'conversations', change(convByDay[6], convByDay[5])),
    reading(T('يحتاج تدخلك', 'Needs you'), live.needs, 'needs', live.needs > 0 ? { text: T('بانتظار رد', 'waiting for a reply'), tone: 'bad' } : { text: T('صفر', 'zero'), tone: 'good' }),
    reading(T('مفتوحة الآن', 'Open now'), live.open_sessions, 'open_sessions', null),
    reading(T('حجوزات اليوم', 'Bookings today'), report.bookings.confirmed, 'confirmed', change(bookByDay[6], bookByDay[5])),
  ].join('');

  res.send(shell({
    lang,
    title: T('أهلاً ', 'Hello ') + firstName,
    subtitleHtml: readings,
    active: 'dashboard',
    nav: pages.nav(scope, 'dashboard'),
    userName: scope.name,
    live: { from: today, to: today },
    roleLabel: T('فريق العيادة', 'Clinic team'),
    actions: `<a class="btn btn-ghost btn-sm" href="${e(pages.link('/reports', scope))}">${T('التقارير', 'Reports')}</a>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/dashboard')}
    ${trialLine(db, scope, lang)}
    ${overlapBand(booking.conflictSummary(db, scope.businessId), pages.link('/bookings/conflicts', scope), lang)}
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
