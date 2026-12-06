'use strict';
// /dashboard — the home screen: what happened today, what needs a human, and
// where the clinic stands with its plan. Every number is a real query.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, table, flash, band, cols, panel } = require('../views/layout');
const staff = require('../lib/staff');
const plans = require('../lib/plans');
const reports = require('../lib/reports');
const pages = require('../lib/botpages');
const decisions = require('../lib/decisions');
const metrics = require('../lib/metrics');
const platform = require('../lib/platform');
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

  const usedPct = Math.min(100, Math.round((state.used.conversations / Math.max(1, state.limits.conversations)) * 100));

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
      <div class="decision-number">${e(card.number)}</div>
      <div class="decision-sub">${e(card.numberLabel)}</div>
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

  const statusOf = (row) => (row.status === 'needs' ? badge('\u064a\u062d\u062a\u0627\u062c \u062a\u062f\u062e\u0644\u0643', 'warn')
    : row.status === 'done' ? badge('\u062a\u0645', 'ok') : badge('\u0645\u0641\u062a\u0648\u062d\u0629', 'muted'));

  const recentList = recent.slice(0, 5).map((row) => `<a class="mini-row" href="${e(pages.link('/inbox', scope, { session: row.id }))}">
    <span class="mini-main">
      <strong>${e(row.customer_name || '\u0628\u062f\u0648\u0646 \u0627\u0633\u0645')}</strong>
      <span class="muted">${e(row.channel === 'whatsapp' ? '\u0648\u0627\u062a\u0633\u0627\u0628' : '\u0627\u0644\u0645\u0648\u0642\u0639')} \u00b7 ${e(String(row.updated_at || '').slice(11, 16))}</span>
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
  const upcomingCard = `<section class="card">
    <div class="card-h"><h3>الحجوزات القادمة</h3><span class="sub">${e(String(upcoming.length))} من المواعيد</span>
      <div class="r"><a class="btn btn-sm btn-ghost" href="/clinic/bookings">كل الحجوزات</a></div></div>
    <div class="card-b">${upcoming.length ? `<div class="panel-list">${upcoming.map((row) => `<div class="panel-row">
        <b>${e(row.patient_name)} · ${e(row.service_name)}</b>
        <span class="v">${e(whenLabel(row.start_at))} · ${e(row.doctor_name)}</span>
        ${row.status === 'pending' ? '<span class="chip acc">بانتظار التأكيد</span>' : '<span class="chip ok">مؤكد</span>'}
      </div>`).join('')}</div>`
      : '<div class="empty fill"><b>لا مواعيد قادمة</b><p>أول ما يحجز مريض عبر البوت أو من الاستقبال، يظهر موعده هنا.</p></div>'}</div>
  </section>`;

  const weekRows = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(today, i);
    const count = db.prepare(
      "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled','canceled','no_show','noshow')"
    ).get(scope.businessId, day + '%').c;
    const open = db.prepare('SELECT is_open, start_time, end_time FROM business_hours WHERE business_id = ? AND weekday = ?').get(scope.businessId, weekdayOf(day));
    weekRows.push({ day, count, open });
  }
  const weekCard = `<section class="card">
    <div class="card-h"><h3>الأيام السبعة القادمة</h3><span class="sub">ساعات العمل والحجوزات</span></div>
    <div class="card-b"><div class="panel-list">${weekRows.map((entry) => `<div class="panel-row">
      <b>${e(AR_WEEKDAYS[weekdayOf(entry.day)])} ${e(entry.day.slice(8, 10))}/${e(entry.day.slice(5, 7))}</b>
      ${entry.open && entry.open.is_open
        ? `<div class="rng"><bdi class="v">${e(formatTimeAr(entry.open.start_time))}</bdi><i>إلى</i><bdi class="v">${e(formatTimeAr(entry.open.end_time))}</bdi></div>`
        : '<span class="v">مغلق</span>'}
      <span class="chip neu">${e(String(entry.count))}</span>
    </div>`).join('')}</div></div>
    <div class="card-f"><a href="/clinic/hours">ساعات الأسبوع</a></div>
  </section>`;

  const firstName = String(scope.name || '').split(' ')[0];
  res.send(shell({
    title: 'أهلاً ' + firstName,
    subtitle: `محادثات اليوم: ${report.conversations} · تحتاج تدخلك: ${live.needs}`,
    active: 'dashboard',
    nav: pages.nav(scope, 'dashboard'),
    userName: scope.name,
    live: { from: today, to: today },
    actions: `<a class="btn btn-ghost btn-sm" href="${e(pages.link('/reports', scope))}">التقارير</a>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/dashboard')}
    ${band([
      { label: 'محادثات اليوم', value: String(report.conversations), liveKey: 'conversations' },
      { label: 'يحتاج تدخلك', value: String(live.needs), liveKey: 'needs' },
      { label: 'مفتوحة الآن', value: String(live.open_sessions), liveKey: 'open_sessions' },
      { label: 'حجوزات اليوم', value: String(report.bookings.confirmed), liveKey: 'confirmed' },
    ])}
    ${report.conversations === 0
      ? `<div class="flash flash-info">ما فيه محادثات اليوم بعد. أول ما يراسل عميل، اللي يحتاج تدخلك يطلع هنا.</div>`
      : ''}
    ${cols(
      `${decisionBlock}
      ${panel({
        key: 'setup',
        title: '\u062e\u0637\u0648\u0627\u062a \u0627\u0644\u062a\u0634\u063a\u064a\u0644',
        summary: `${doneCount} \u0645\u0646 ${setupSteps.length} \u062c\u0627\u0647\u0632\u0629`,
        body: hero,
      })}`,
      `${card({
        title: '\u0627\u0644\u0627\u0634\u062a\u0631\u0627\u0643 \u0648\u0627\u0644\u0627\u0633\u062a\u062e\u062f\u0627\u0645',
        desc: state.plan.name + ' \u2014 ' + state.label,
        body: `<div class="usage-line">
        <div class="usage-bar"><span style="width:${usedPct}%"></span></div>
        <div class="usage-text">${e(String(state.used.conversations))} \u0645\u0646 ${e(String(state.limits.conversations))} \u0645\u062d\u0627\u062f\u062b\u0629</div>
      </div>
      <p class="muted">${state.status === 'trial' ? '\u0628\u0627\u0642\u064a ' + e(String(state.trialDaysLeft)) + ' \u064a\u0648\u0645 \u0641\u064a \u0627\u0644\u062a\u062c\u0631\u0628\u0629\u060c \u0628\u062f\u0648\u0646 \u0628\u0637\u0627\u0642\u0629.' : '\u0627\u0644\u062a\u062c\u062f\u064a\u062f ' + e(String(state.periodEnd || '').slice(0, 10))}</p>`,
        actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">\u0627\u0644\u0627\u0634\u062a\u0631\u0627\u0643</a>`,
      })}
      ${card({
        title: '\u0622\u062e\u0631 \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0627\u062a',
        desc: '',
        actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">\u0643\u0644 \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0627\u062a</a>`,
        body: recentList || '<div class="empty">\u0645\u0627 \u0641\u064a\u0647 \u0645\u062d\u0627\u062f\u062b\u0627\u062a \u0628\u0639\u062f.</div>',
      })}`
    )}
    <div class="row2" style="margin-top:var(--s5)">${upcomingCard}${weekCard}</div>`,
  }));
});

module.exports = router;
