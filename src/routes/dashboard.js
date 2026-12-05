'use strict';
// /dashboard — the home screen: what happened today, what needs a human, and
// where the clinic stands with its plan. Every number is a real query.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, table, flash } = require('../views/layout');
const staff = require('../lib/staff');
const plans = require('../lib/plans');
const reports = require('../lib/reports');
const pages = require('../lib/botpages');
const decisions = require('../lib/decisions');
const metrics = require('../lib/metrics');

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

  const hero = `<section class="hero-card">
    <div class="hero-main">
      <div class="hero-ring" style="--pct:${setupSteps.filter((s) => s.done).length * 25}">
        <span>${e(String(setupSteps.filter((s) => s.done).length * 25))}%</span>
        <small>جاهز</small>
      </div>
      <div class="hero-text">
        <div class="eyebrow eyebrow-light">${left.length ? 'باقي خطوة وتكتمل' : 'كل شي جاهز'}</div>
        <h2>${left.length ? 'بوت العيادة جاهز، وباقي ' + e(String(left.length)) + ' خطوة' : 'بوت العيادة شغال بالكامل'}</h2>
        <p>${left.length ? 'أكمل: ' + e(left.map((s) => s.label).join('، ')) + '. ما يستغرق دقيقتين.' : 'يرد ويحجز ويحوّل لك اللي يحتاج تدخل. تابع المحادثات من صندوق الوارد.'}</p>
      </div>
    </div>
    <div class="hero-actions">
      ${connected ? '' : `<a class="btn btn-primary" href="${e(pages.link('/channels', scope))}">اربط واتساب</a>`}
      ${state.status === 'active' ? '' : `<a class="btn btn-ghost" href="${e(pages.link('/billing', scope))}">اختر خطة</a>`}
      <a class="btn btn-ghost" href="${e(pages.link('/inbox', scope))}">افتح المحادثات</a>
    </div>
  </section>`;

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

  const recentRows = recent.map((row) => `<tr>
    <td>${e(row.customer_name || 'بدون اسم')}</td>
    <td class="mono">${e(row.customer_phone || '')}</td>
    <td>${e(row.channel === 'whatsapp' ? 'واتساب' : 'الموقع')}</td>
    <td>${row.status === 'needs' ? badge('يحتاج تدخلك', 'warn') : row.status === 'done' ? badge('تم', 'ok') : badge('مفتوحة', 'muted')}</td>
    <td class="mono">${e(String(row.updated_at || '').slice(0, 16))}</td>
    <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope, { session: row.id }))}">افتح</a></td>
  </tr>`);

  res.send(shell({
    title: 'لوحة التحكم',
    subtitle: biz.name,
    active: 'dashboard',
    nav: pages.nav(scope, 'dashboard'),
    userName: scope.name,
    live: { from: today, to: today },
    actions: `<a class="btn btn-ghost btn-sm" href="${e(pages.link('/reports', scope))}">التقارير</a>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/dashboard')}
    ${hero}
    ${report.conversations === 0
      ? `<div class="flash flash-info">ما فيه محادثات اليوم بعد. أول ما يراسل عميل، اللي يحتاج تدخلك يطلع هنا.</div>`
      : ''}
    <div class="stats">
      ${stat('محادثات اليوم', String(report.conversations), today, 'conversations')}
      ${stat('يحتاج تدخلك', String(live.needs), 'محادثة محوّلة للاستقبال', 'needs')}
      ${stat('مفتوحة الآن', String(live.open_sessions), 'البوت يرد عليها', 'open_sessions')}
      ${stat('حجوزات اليوم', String(report.bookings.confirmed), 'مؤكدة', 'confirmed')}
    </div>
    ${decisionBlock}
    ${card({
      title: 'الاشتراك والاستخدام',
      desc: 'الخطة: ' + state.plan.name + ' — ' + state.label,
      body: `<div class="usage-line">
        <div class="usage-bar"><span style="width:${usedPct}%"></span></div>
        <div class="usage-text">${e(String(state.used.conversations))} من ${e(String(state.limits.conversations))} محادثة</div>
      </div>
      <p class="muted">${state.status === 'trial' ? 'باقي ' + e(String(state.trialDaysLeft)) + ' يوم في التجربة، بدون بطاقة.' : 'التجديد ' + e(String(state.periodEnd || '').slice(0, 10))}</p>`,
      actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">الاشتراك</a>`,
    })}
    ${card({
      title: 'آخر المحادثات',
      desc: 'أحدث ست محادثات على هذي العيادة.',
      actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">كل المحادثات</a>`,
      body: table(['العميل', 'الجوال', 'القناة', 'الحالة', 'آخر تحديث', ''], recentRows, 'ما فيه محادثات بعد.'),
    })}`,
  }));
});

module.exports = router;
