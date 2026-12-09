'use strict';
// /reports — the numbers for one clinic inside a date range, all from the
// database. Charts are plain inline SVG so they work offline; the same data is
// also available as a table and as a CSV export.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, kpi, badge, field, input, table, flash, band, cols, panel, topTable, ICON, dateAr } = require('../views/layout');
const staff = require('../lib/staff');
const reports = require('../lib/reports');
const reporting = require('../lib/reporting');
const { addDays } = require('../lib/time');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');
const decisions = require('../lib/decisions');
const metrics = require('../lib/metrics');
const automations = require('../lib/automations');
const campaigns = require('../lib/campaigns');
const lapsed = require('../lib/lapsed');
const exporter = require('../lib/exporter');

const router = express.Router();
router.use(staff.requireStaff);

function pad(n) {
  return String(n).padStart(2, '0');
}

function rangeOf(req) {
  const fallback = reports.defaultRange(30);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : fallback.from;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? String(req.query.to) : fallback.to;
  return from <= to ? { from, to } : { from: to, to: from };
}

function lineChart(days, T = (x) => x) {
  const w = 760;
  const h = 210;
  const pad = 34;
  const max = Math.max(1, ...days.map((d) => d.conversations));
  const step = days.length > 1 ? (w - pad * 2) / (days.length - 1) : 0;
  const points = days.map((d, i) => {
    const x = pad + i * step;
    const y = h - pad - (d.conversations / max) * (h - pad * 2);
    return { x, y, value: d.conversations, date: d.date };
  });
  const path = points.map((p) => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join(' ');
  const labels = points.filter((p, i) => i % Math.max(1, Math.ceil(days.length / 7)) === 0)
    .map((p) => `<text x="${p.x.toFixed(1)}" y="${h - 12}" font-size="10" fill="#8a90a2" text-anchor="middle">${e(p.date.slice(5))}</text>`)
    .join('');
  const dots = points.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#0f766e"><title>${e(p.date)}: ${e(String(p.value))}</title></circle>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="${e(T('المحادثات اليومية'))}">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#e3e6ee"/>
    <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#e3e6ee"/>
    <text x="${pad - 6}" y="${pad + 4}" font-size="10" fill="#8a90a2" text-anchor="end">${e(String(max))}</text>
    <text x="${pad - 6}" y="${h - pad}" font-size="10" fill="#8a90a2" text-anchor="end">0</text>
    <polyline points="${path}" fill="none" stroke="#0f766e" stroke-width="2.2" stroke-linejoin="round"/>
    ${dots}${labels}
  </svg>`;
}

function hourChart(hours, T = (x) => x) {
  const w = 760;
  const h = 190;
  const gap = 28;
  const max = Math.max(1, ...hours);
  const barW = (w - gap * 2) / 24;
  const bars = hours.map((count, hour) => {
    const barH = (count / max) * (h - gap * 2);
    const x = gap + hour * barW + 1;
    return `<rect x="${x.toFixed(1)}" y="${(h - gap - barH).toFixed(1)}" width="${(barW - 3).toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${count ? '#0f766e' : '#e9ecf3'}"><title>${pad(hour)}:00 — ${e(String(count))}</title></rect>
      ${hour % 3 === 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${h - 10}" font-size="9" fill="#8a90a2" text-anchor="middle">${pad(hour)}</text>` : ''}`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="${e(T('أكثر الساعات'))}">${bars}</svg>`;
}

function serviceChart(items, T = (x) => x) {
  if (!items.length) return '<div class="empty">' + e(T('ما فيه حجوزات في هذي الفترة.')) + '</div>';
  const max = Math.max(1, ...items.map((i) => i.count));
  const rows = items.map((item) => `<div class="hbar-row">
    <span class="hbar-label">${e(item.name)}</span>
    <span class="hbar-track"><span class="hbar-fill" style="width:${Math.round((item.count / max) * 100)}%"></span></span>
    <span class="mono hbar-value">${e(String(item.count))}</span>
  </div>`).join('');
  return `<div class="hbars">${rows}</div>`;
}

function reportTabs(scope, range, active, T = (x) => x) {
  const url = (tab) => pages.link('/reports', scope, { from: range.from, to: range.to, tab });
  return [
    { label: T('الأرقام'), href: url(''), active: active === 'reports' },
    { label: T('المحادثات'), href: url('chats'), active: active === 'chats' },
    { label: T('القرارات'), href: url('decisions'), active: active === 'decisions' },
    { label: T('المنقطعين'), href: pages.link('/reports', scope, { tab: 'lapsed' }), active: active === 'lapsed' },
  ];
}

function rangeForm(scope, range, T = (x) => x, lang) {
  return `<form class="inbox-filters" method="get" action="/reports">
    ${scope.isAdmin && scope.businessId ? `<input type="hidden" name="clinic" value="${e(scope.businessId)}">` : ''}
    ${field(T('من'), dateAr('from', range.from, lang))}
    ${field(T('إلى'), dateAr('to', range.to, lang))}
    <div class="filter-actions">
      <button class="btn btn-sm" type="submit">${e(T('اعرض'))}</button>
      <a class="btn btn-sm btn-ghost" href="${e('/reports/export.csv?from=' + range.from + '&to=' + range.to + (scope.isAdmin && scope.businessId ? '&clinic=' + scope.businessId : ''))}">${e(T('تصدير CSV'))}</a>
    </div>
  </form>`;
}

/* ---------------- the numbers board ---------------- */

// Four numbers on top, each with the sentence that says what it counts. The
// sentence is not decoration: a clinic owner reads it and can check the figure
// against the bookings list himself.
function numTile(label, value, note, extra) {
  return `<div class="num-tile">
    <div class="num-label">${e(label)}</div>
    <div class="num-value mono" dir="ltr">${e(String(value))}</div>
    ${extra ? `<div class="num-extra">${e(extra)}</div>` : ''}
    <div class="num-note">${e(note)}</div>
  </div>`;
}

function barsOf(items, opts, T = (x) => x) {
  const options = opts || {};
  if (!items.length) return '<div class="empty">' + e(T('ما فيه حجوزات في هذي الفترة.')) + '</div>';
  const max = Math.max(1, ...items.map((item) => item.count));
  return `<div class="hbars">${items.map((item) => `<div class="hbar-row">
    <span class="hbar-label">${e(T(item.label))}</span>
    <span class="hbar-track"><span class="hbar-fill" style="width:${Math.round((item.count / max) * 100)}%"></span></span>
    <span class="mono hbar-value" dir="ltr">${e(String(item.count))}</span>
  </div>`).join('')}</div>${options.caption ? `<p class="muted">${e(options.caption)}</p>` : ''}`;
}

function presetLink(scope, range, days) {
  const to = reports.defaultRange(1).to;
  const from = days === 'week'
    ? addDays(to, -((new Date(to + 'T00:00:00Z').getUTCDay() + 7) % 7))
    : days === 'month' ? to.slice(0, 8) + '01'
      : addDays(to, -29);
  return pages.link('/reports', scope, { from, to });
}

function numbersBoard(numbers, biz, scope, range, T = (x) => x, lang) {
  const currency = (biz && biz.currency) || 'SAR';
  const money = (value) => Number(value || 0).toLocaleString('en-US') + ' ' + currency;
  const notes = numbers.notes;
  const kpi = numbers.kpi;

  const tiles = [
    numTile(T('حجوزات الفترة'), kpi.bookings, T(notes.bookings)),
    numTile(T('عدم الحضور'), kpi.noShow, T(notes.noShow), kpi.noShowRate + '%'),
    numTile(T('الإلغاء'), kpi.canceled, T(notes.canceled), kpi.cancelRate + '%'),
    numTile(T('مرضى جدد'), kpi.newPatients, T(notes.newPatients)),
  ].join('');

  const hours = numbers.hours
    .map((count, hour) => ({ label: pad(hour) + ':00', count }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
  const days = numbers.weekdays.slice()
    .filter((day) => day.count > 0)
    .sort((a, b) => b.count - a.count || a.key - b.key)
    .map((day) => ({ label: day.label, count: day.count }));

  const serviceRows = numbers.services.map((row) => `<tr>
      <td>${e(row.name)}</td>
      <td class="mono" dir="ltr">${e(String(row.count))}</td>
      <td class="mono" dir="ltr">${e(money(row.revenue))}</td>
    </tr>`).join('');
  const doctorRows = numbers.doctors.map((row) => `<tr>
      <td>${e(row.name)}</td>
      <td class="mono" dir="ltr">${e(String(row.bookings))}</td>
      <td class="mono" dir="ltr">${e(String(row.noShows))}</td>
      <td class="mono" dir="ltr">${e(row.noShowRate + '%')}</td>
      <td class="mono" dir="ltr">${e(row.avgLeadDays == null ? '—' : i18n.counted(lang, row.avgLeadDays, 'day', ['day', 'days']))}</td>
    </tr>`).join('');

  return `<section class="card numbers-board" style="margin-bottom:var(--s4)">
    <div class="card-h">
      <h3>${e(T('أرقام الفترة'))}</h3>
      <span class="sub"><bdi dir="ltr">${e(range.from)}</bdi> ${e(T('إلى'))} <bdi dir="ltr">${e(range.to)}</bdi> · ${e(T('بتوقيت العيادة'))}</span>
      <span class="no-print" style="margin-inline-start:auto;display:flex;gap:6px;align-items:center">
        <a class="btn btn-sm btn-ghost" href="${e(presetLink(scope, range, 'week'))}">${e(T('هذا الأسبوع'))}</a>
        <a class="btn btn-sm btn-ghost" href="${e(presetLink(scope, range, 'month'))}">${e(T('هذا الشهر'))}</a>
        <a class="btn btn-sm btn-ghost" href="${e(presetLink(scope, range, 'days30'))}">${e(T('آخر 30 يوم'))}</a>
        <button class="btn btn-sm" type="button" onclick="window.print()">${e(T('طباعة / حفظ PDF'))}</button>
      </span>
    </div>
    <div class="card-b">
      <div class="num-grid">${tiles}</div>
      <div class="num-cols">
        <div>
          <h4 class="num-h">${e(T('أكثر الساعات حجزاً'))}</h4>
          ${barsOf(hours, {}, T)}
          <p class="num-note">${e(T(notes.hours))}</p>
        </div>
        <div>
          <h4 class="num-h">${e(T('أكثر الأيام حجزاً'))}</h4>
          ${barsOf(days, {}, T)}
          <p class="num-note">${e(T(notes.weekdays))}</p>
        </div>
      </div>
      <h4 class="num-h">${e(T('الخدمات'))}</h4>
      ${table([T('الخدمة'), T('حجوزات'), T('الإيراد')], serviceRows ? [serviceRows] : [], T('ما فيه حجوزات في هذي الفترة.'))}
      <p class="num-note">${e(T(notes.services))}</p>
      <h4 class="num-h">${e(T('طبيب بطبيب'))}</h4>
      ${table([T('الطبيب'), T('حجوزات'), T('لم يحضر'), T('نسبة عدم الحضور'), T('متوسط المدة قبل الموعد')], doctorRows ? [doctorRows] : [], T('ما فيه حجوزات في هذي الفترة.'))}
      <p class="num-note">${e(T(notes.doctors))}</p>
    </div>
  </section>`;
}

/* ---------------- the decisions tab ---------------- */

function actUrl(scope) {
  return pages.link('/reports/decisions/act', scope);
}

function factsHtml(card) {
  return `<div class="decision-facts">${(card.evidence || []).map((item) =>
    `<span><b>${e(item.label)}</b> ${e(item.value)}</span>`).join('')}</div>`;
}

function actionHtml(card, scope, baseId) {
  const action = card.action;
  if (!action) return '';
  if (action.type === 'link') {
    const href = baseId
      ? pages.link('/knowledge/' + baseId, scope, { newq: action.topic || '' })
      : pages.link('/knowledge', scope);
    return `<a class="btn btn-sm" href="${e(href)}">${e(action.label)}</a>`;
  }
  return `<form method="post" action="${e(actUrl(scope))}">
    <input type="hidden" name="key" value="${e(action.key || card.key)}">
    <input type="hidden" name="act" value="${e(action.act)}">
    <input type="hidden" name="name" value="${e(action.name || '')}">
    <input type="hidden" name="hour" value="${e(action.hour == null ? '' : String(action.hour))}">
    <button class="btn btn-sm" type="submit">${e(action.label)}</button>
  </form>`;
}

function doneHtml(card, scope, T = (x) => x) {
  return `<form method="post" action="${e(actUrl(scope))}">
    <input type="hidden" name="key" value="${e(card.key)}">
    <input type="hidden" name="act" value="mark_done">
    <button class="btn btn-sm btn-ghost" type="submit">${e(T('تم'))}</button>
  </form>`;
}

function decisionCard(card, scope, baseId, T = (x) => x) {
  return `<article class="decision-card${card.thin ? ' is-thin' : ''}">
    <h3>${e(card.title)}</h3>
    <div class="decision-number">${e(card.number)}</div>
    <div class="decision-sub">${e(card.numberLabel)}${card.thin ? '' : ' · ' + e(card.period)}</div>
    <p class="decision-why">${e(card.why)}</p>
    ${factsHtml(card)}
    <div class="btn-row decision-actions">${actionHtml(card, scope, baseId)}${card.thin ? '' : doneHtml(card, scope, T)}</div>
  </article>`;
}

function sendDecisions(req, res, db, scope, range) {
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const model = decisions.build(db, scope.businessId, { from: range.from, to: range.to, lang });
  const base = db.prepare('SELECT id FROM knowledge_bases WHERE business_id = ? ORDER BY id LIMIT 1').get(scope.businessId);
  const baseId = base ? base.id : null;
  const doneCount = model.done.length;

  const summary = band([
    { label: T('حجزوا'), value: String(model.summary.booked), liveKey: 'booked' },
    { label: T('مواعيد عدّت'), value: String(model.summary.completed), liveKey: 'passed' },
    { label: T('ألغوا أو غابوا'), value: String(model.summary.cancelled), liveKey: 'canceled_pair' },
    { label: T('متوسط سعر الخدمة'), value: metrics.money(model.avgPrice, biz.currency, lang), liveKey: 'avg_price' },
  ]);

  const empty = model.empty
    ? `<div class="notice notice-warn"><strong>${e(T('ما فيه بيانات كافية بعد.'))}</strong>
        <p>${e(T('أول ما يبدأ البوت يستقبل محادثات وتحجيزات، الصفحة بتطلع لك قرارات مبنية على أرقامك — وش الخدمة اللي تتلغي، وأي ساعة فاضية، ووش يسألون عنه وما هو موجود.'))}</p>
        <p><a class="btn btn-sm" href="${e(pages.link('/channels', scope))}">${e(T('وصّل قناة واتساب'))}</a>
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/chat', scope))}">${e(T('جرّب البوت'))}</a></p></div>`
    : '';

  const shownCards = model.cards.slice(0, 2);
  const restCards = model.cards.slice(2);
  const activeCards = model.cards.length
    ? `<div class="decision-grid">${shownCards.map((card) => decisionCard(card, scope, baseId, T)).join('')}</div>
      ${restCards.length ? panel({
        key: 'more-decisions',
        title: T('بقية القرارات'),
        summary: restCards.length === 1 ? T('قرار واحد أقل أولوية') : T('{n} قرار أقل أولوية').replace('{n}', String(restCards.length)),
        body: `<div class="decision-grid">${restCards.map((card) => decisionCard(card, scope, baseId, T)).join('')}</div>`,
      }) : ''}`
    : (model.empty ? '' : `<div class="empty">${e(T('ما فيه قرار يحتاج تدخلك في هذي الفترة. الأرقام تحت المراقبة.'))}</div>`);

  const thinCards = model.thin.length
    ? panel({
      key: 'thin',
      title: T('محتاج بيانات أكتر'),
      summary: T('{n} قاعدة ما نقدر نحكم فيها من البيانات الحالية').replace('{n}', String(model.thin.length)),
      body: `<p class="muted">${e(T('ما نطلع لك توصية على الفاضي — ننتظر بيانات أكتر.'))}</p>
        <div class="decision-grid">${model.thin.map((card) => decisionCard(card, scope, baseId, T)).join('')}</div>`,
    })
    : '';

  res.send(shell({
    title: T('التقارير'),
    subtitle: biz ? biz.name + ' · ' + model.period : '',
    active: 'reports',
    lang,
    nav: pages.nav(scope, 'reports'),
    tabs: reportTabs(scope, range, 'decisions', T),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    live: { from: range.from, to: range.to },
    body: `${flash(req)}
    ${pages.switcher(scope, '/reports')}
    ${rangeForm(scope, range, T, lang)}
    ${summary}
    ${empty}
    ${cols(
      `${activeCards}
      ${doneCount ? `<p class="muted">${e(T('تم تنفيذ {n} قرار في هذي العيادة.').replace('{n}', String(doneCount)))}</p>` : ''}`,
      `${thinCards}`
    )}`,
  }));
}


/* ---------------- the owner's decisions, across every clinic ---------------- */

// The owner runs many clinics. His question is not "what does this clinic need",
// it is "which clinic needs me this week", so this view takes the first decision
// from every clinic, then the second from every clinic, and so on. Each card
// names its clinic and opens that clinic's own decisions, where the buttons that
// change something live. Nothing acts across clinics from here.
function sendOwnerDecisions(req, res, db, scope, range) {
  const clinics = db.prepare('SELECT id, name FROM businesses ORDER BY id').all();
  const perClinic = [];
  let quiet = 0;
  let noData = 0;
  for (const clinic of clinics) {
    const model = decisions.build(db, clinic.id, { from: range.from, to: range.to });
    if (model.empty) noData += 1;
    if (!model.cards.length) quiet += 1;
    perClinic.push({ clinic, cards: model.cards });
  }

  // One card per clinic, and each clinic brings the first decision it has that
  // no other clinic on the page already brought. Eight cards of "an idle hour"
  // from eight clinics tells the owner nothing he can act on; this way the page
  // shows what is different about each clinic, and only repeats a rule when a
  // clinic has nothing else to say.
  const ordered = [];
  const usedRules = new Map();
  for (const row of perClinic) {
    if (!row.cards.length) continue;
    const fresh = row.cards.find((card) => !usedRules.has(card.rule)) || row.cards[0];
    usedRules.set(fresh.rule, true);
    ordered.push({ clinic: row.clinic, card: fresh });
  }
  const shown = ordered.slice(0, 9);
  const busiest = perClinic
    .filter((row) => row.cards.length)
    .sort((a, b) => b.cards.length - a.cards.length);

  const summary = band([
    { label: 'عيادات تحتاج قرار', value: String(busiest.length) },
    { label: 'قرارات مفتوحة', value: String(ordered.length) },
    { label: 'عيادات ما تحتاج شي', value: String(quiet) },
    { label: 'عيادات بلا بيانات', value: String(noData) },
  ]);

  const cards = shown.map(({ clinic, card }) => `<article class="decision-card">
    <div class="decision-clinic"><span class="act-ico">${ICON.home}</span><b>${e(clinic.name)}</b></div>
    <h3>${e(card.title)}</h3>
    <div class="decision-number">${e(card.number)}</div>
    <div class="decision-sub">${e(card.numberLabel)}${card.thin ? '' : ' · ' + e(card.period)}</div>
    <p class="decision-why">${e(card.why)}</p>
    ${factsHtml(card)}
    <div class="btn-row decision-actions">
      <a class="btn btn-sm" href="${e(pages.link('/reports', scope, { clinic: clinic.id, from: range.from, to: range.to, tab: 'decisions' }))}">افتح قرارات ${e(clinic.name)}</a>
    </div>
  </article>`).join('');

  const body = shown.length
    ? `<div class="decision-grid">${cards}</div>
      ${ordered.length > shown.length ? `<p class="muted">عرضنا أول ${e(String(shown.length))} من ${e(String(ordered.length))} قرار. افتح أي عيادة تشوف الباقي.</p>` : ''}`
    : `<div class="empty"><b>ما فيه قرار يحتاج تدخلك في هذي الفترة</b><p>كل العيادات داخلة في المدى. جرّب فترة أطول من الأعلى.</p></div>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'القرارات — كل العيادات',
    subtitle: range.from + ' إلى ' + range.to,
    active: 'reports',
    nav: pages.nav(scope, 'reports'),
    tabs: reportTabs(scope, range, 'decisions'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    live: { from: range.from, to: range.to },
    body: `${flash(req)}
    ${rangeForm(scope, range)}
    ${summary}
    ${body}`,
  }));
}

/* ---------------- the lapsed tab ---------------- */
// Who the clinic has not seen in a while, so reception can pick up the phone.
// The number on top is the list itself, not a separate count that can disagree
// with it, and the sentence under it says what it leaves out.

function lapsedOptions(query) {
  return {
    since: /^\d{4}-\d{2}-\d{2}$/.test(String(query.since || '')) ? String(query.since) : lapsed.monthsAgo(6),
    doctorId: Number(query.doctor || 0) || null,
    serviceId: Number(query.service || 0) || null,
  };
}

function lapsedPage(db, scope, query, T = (x) => x, lang) {
  const opts = lapsedOptions(query);
  const result = lapsed.list(db, scope.businessId, opts);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const doctors = db.prepare('SELECT id, name FROM doctors WHERE business_id = ? ORDER BY name').all(scope.businessId);
  const services = db.prepare('SELECT id, name FROM services WHERE business_id = ? ORDER BY name').all(scope.businessId);
  const url = (extra) => pages.link('/reports', scope, Object.assign({ tab: 'lapsed', since: opts.since }, extra || {}));
  const exportUrl = pages.link('/reports/lapsed.csv', scope, {
    since: opts.since, doctor: opts.doctorId || '', service: opts.serviceId || '',
  });

  const filters = `<form class="inbox-filters" method="get" action="/reports">
    <input type="hidden" name="tab" value="lapsed">
    ${scope.isAdmin && scope.businessId ? `<input type="hidden" name="clinic" value="${e(scope.businessId)}">` : ''}
    ${field(T('ما زاروا من تاريخ'), dateAr('since', opts.since, lang))}
    ${field(T('الطبيب'), `<select class="input" name="doctor"><option value="">${e(T('كل الأطباء'))}</option>${doctors.map((d) => `<option value="${e(String(d.id))}"${opts.doctorId === d.id ? ' selected' : ''}>${e(d.name)}</option>`).join('')}</select>`)}
    ${field(T('الخدمة'), `<select class="input" name="service"><option value="">${e(T('كل الخدمات'))}</option>${services.map((sv) => `<option value="${e(String(sv.id))}"${opts.serviceId === sv.id ? ' selected' : ''}>${e(sv.name)}</option>`).join('')}</select>`)}
    <div class="filter-actions">
      <button class="btn btn-sm" type="submit">${e(T('اعرض'))}</button>
      <a class="btn btn-sm btn-ghost" href="${e(url({ since: lapsed.monthsAgo(6) }))}">${e(T('6 أشهر'))}</a>
      <a class="btn btn-sm btn-ghost" href="${e(url({ since: lapsed.monthsAgo(12) }))}">${e(T('سنة'))}</a>
      <a class="btn btn-sm btn-ghost" href="${e(url({ since: lapsed.monthsAgo(24) }))}">${e(T('سنتين'))}</a>
    </div>
  </form>`;

  const rows = result.rows.map((row) => `<tr>
      <td>${e(row.name)}</td>
      <td class="mono" dir="ltr">${e(row.lastVisit)}</td>
      <td class="mono">${e(row.daysAway == null ? '—' : i18n.counted(lang, row.daysAway, 'day', ['day', 'days']))}</td>
      <td class="mono">${e(String(row.visits))}</td>
      <td>${e(row.doctor || '—')}</td>
      <td>${e(row.service || '—')}</td>
      <td class="mono" dir="ltr">${e(row.phone)}
        <button class="btn btn-sm btn-ghost" type="button" data-copy="${e(row.phone)}" data-copied="${e(T('اتنسخ'))}" data-idle="${e(T('انسخ'))}">${e(T('انسخ'))}</button></td>
    </tr>`).join('');

  // The date inside the sentence and the card title is a number: wrapped so an
  // RTL line does not read it backwards.
  // A date inside an Arabic sentence reads backwards if it stays numeric, so it
  // is written the way the clinic says it out loud.
  const MONTHS = lang === 'en'
    ? ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    : ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const dateArText = (iso) => {
    const [y, m, d] = String(iso).split('-').map(Number);
    return y && m && d ? d + ' ' + MONTHS[m - 1] + ' ' + y : iso;
  };
  const hint = e(lapsed.sentence(result, lang).replace(result.since, dateArText(result.since)));

  const body = `${filters}
    <div class="stat kpi">
      <div class="stat-label">${e(T('مرضى منقطعين'))}</div>
      <div class="stat-value" data-live="lapsed">${e(String(result.rows.length))}</div>
      <div class="stat-hint">${hint}</div>
    </div>
    ${card({
      title: T('اللي ما زاروا من {d}').replace('{d}', dateArText(result.since)),
      desc: T('الأبعد أولاً. الجوال جاهز للنسخ عشان الاستقبال يتصل.'),
      actions: `<a class="btn btn-sm" href="${e(exportUrl)}">${e(T('نزّل القائمة'))}</a>`,
      body: `${table([T('الاسم'), T('آخر زيارة'), T('غايب من'), T('الزيارات'), T('الطبيب المعتاد'), T('الخدمة المعتادة'), T('الجوال')], rows, T('ما فيه أحد منقطع بالفلتر ده.'))}
      <script>
        document.querySelectorAll('[data-copy]').forEach(function (b) {
          b.addEventListener('click', function () {
            navigator.clipboard.writeText(b.getAttribute('data-copy'));
            b.textContent = b.getAttribute('data-copied');
            setTimeout(function () { b.textContent = b.getAttribute('data-idle'); }, 1200);
          });
        });
      </script>`,
    })}`;

  return { body, result, biz, opts };
}

function sendLapsed(req, res, db, scope) {
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);
  const { body, biz } = lapsedPage(db, scope, req.query, T, lang);
  res.send(shell({
    title: T('التقارير'),
    subtitle: biz ? biz.name : '',
    active: 'reports',
    lang,
    nav: pages.nav(scope, 'reports'),
    tabs: reportTabs(scope, { from: '', to: '' }, 'lapsed', T),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/reports')}
    ${body}`,
  }));
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const range = rangeOf(req);
  const tab = String(req.query.tab || '');
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);

  // Owner level: every clinic, busiest first.
  if (scope.isAdmin && !req.query.clinic) {
    if (tab === 'decisions') return sendOwnerDecisions(req, res, db, scope, range);
    const rows = reports.allClinics(db, range.from, range.to);
    // Across every clinic: the totals the table below is made of, and the
    // clinics that carry the most of them. Both are summed from the same rows,
    // so nothing on this screen can disagree with the table.
    const totals = rows.reduce((acc, row) => ({
      conversations: acc.conversations + Number(row.conversations || 0),
      neededHuman: acc.neededHuman + Number(row.neededHuman || 0),
      bookings: acc.bookings + Number(row.bookings || 0),
      canceled: acc.canceled + Number(row.canceled || 0),
      noShow: acc.noShow + Number(row.noShow || 0),
    }), { conversations: 0, neededHuman: 0, bookings: 0, canceled: 0, noShow: 0 });
    const busiest = rows.slice().sort((a, b) => Number(b.bookings || 0) - Number(a.bookings || 0)).slice(0, 6);
    const busiestMax = Math.max(1, ...busiest.map((row) => Number(row.bookings || 0)));
    res.send(shell({
    lang: i18n.langOf(req),
      title: 'التقارير — كل العيادات',
      subtitle: range.from + ' إلى ' + range.to,
      active: 'reports',
      nav: pages.nav(scope, 'reports'),
      tabs: reportTabs(scope, range, 'reports'),
      userName: scope.name,
    railClinic: pages.railClinic(scope),
      body: `${flash(req)}
      ${rangeForm(scope, range)}
      ${band([
        { label: 'محادثات كل العيادات', value: String(totals.conversations) },
        { label: 'احتاجت موظف', value: String(totals.neededHuman) },
        { label: 'حجوزات الفترة', value: String(totals.bookings) },
        { label: 'ملغاة وعدم حضور', value: String(totals.canceled + totals.noShow) },
      ])}
      ${card({
        title: 'كل العيادات',
        desc: 'مرتبة حسب النشاط. كل رقم محسوب من قاعدة البيانات لنفس الفترة.',
        body: table(['العيادة', 'المحادثات', 'احتاجت موظف', 'حجوزات', 'ملغاة', 'عدم حضور', 'أول رد (دقيقة)', ''],
          rows.map((row) => `<tr>
            <td>${e(row.business.name)}</td>
            <td class="mono">${e(String(row.conversations))}</td>
            <td class="mono">${e(String(row.neededHuman))}</td>
            <td class="mono">${e(String(row.bookings))}</td>
            <td class="mono">${e(String(row.canceled))}</td>
            <td class="mono">${e(String(row.noShow))}</td>
            <td class="mono">${e(row.avgFirstReplyMinutes == null ? '—' : String(row.avgFirstReplyMinutes))}</td>
            <td><a class="btn btn-sm btn-ghost" href="/reports?clinic=${row.business.id}&from=${e(range.from)}&to=${e(range.to)}">التفاصيل</a></td>
          </tr>`), 'ما فيه عيادات.'),
      })}
      <section class="card" style="margin-top:var(--s5)">
        <div class="card-h"><h3>العيادات الأكثر حجزاً في الفترة</h3><span class="sub">${e(String(totals.bookings))} ${e(i18n.arNoun(totals.bookings, 'booking'))} في ${e(String(rows.length))} ${e(i18n.arNoun(rows.length, 'clinic'))}</span></div>
        <div class="card-b">${busiest.length ? `<div class="panel-list">${busiest.map((row) => `<div class="panel-row">
          <b>${e(row.business.name)}</b>
          <div class="hbar wide"><span class="bar"><i style="width:${Math.round((Number(row.bookings || 0) / busiestMax) * 100)}%"></i></span><span>${e(String(row.bookings || 0))}</span></div>
          <span class="v">${e(String(row.conversations || 0))} ${e(i18n.arNoun(row.conversations || 0, 'conversation'))}</span>
        </div>`).join('')}</div>` : '<div class="empty"><b>لا حجوزات في هذه الفترة</b><p>وسّع الفترة من الأعلى، أو ابدأ من صفحة المنشآت.</p></div>'}</div>
      </section>`,
    }));
    return;
  }

  if (!scope.businessId) return res.redirect('/admin');
  if (tab === 'decisions') return sendDecisions(req, res, db, scope, range);
  if (tab === 'lapsed') return sendLapsed(req, res, db, scope);
  const report = reports.collect(db, scope.businessId, range.from, range.to);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const board = reporting.board(db, scope.businessId, range.from, range.to, biz.timezone);

  const thinNote = report.thin
    ? `<div class="flash flash-warn">${e(T('البيانات قليلة في هذي الفترة ({c}، {b}). الأرقام تحت صحيحة لكنها ما تكفي لاستنتاج اتجاه، فوسّع الفترة.').replace('{c}', i18n.counted(lang, report.conversations, 'conversation', ['conversation', 'conversations'])).replace('{b}', i18n.counted(lang, board.kpi.bookings, 'booking', ['booking', 'bookings'])))}</div>`
    : '';

  const shown = metrics.display(report, null, lang);
  const k = report.kpis;
  const pctOf = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 + '%' : '—');
  const kpiCard = (key, label, opts) => {
    const options = opts || {};
    return kpi({
      label,
      unit: options.unit || (lang === 'en' ? '' : T(metrics.UNITS[key])),
      value: shown[key],
      liveKey: key,
      delta: shown[key + '_delta'],
      deltaKey: key + '_delta',
      prev: shown[key + '_prev'],
      prevLabel: T('عن الفترة السابقة'),
      prevKey: key + '_prev',
      series: report.series ? report.series[options.seriesKey || key] : null,
      goodWhen: metrics.BAD_WHEN_UP.indexOf(key) >= 0 ? 'down' : 'up',
      hint: options.hint,
    });
  };

  const toneFor = (key, delta) => {
    const text = String(delta || '');
    const dir = text.indexOf('▲') === 0 ? 'up' : text.indexOf('▼') === 0 ? 'down' : 'flat';
    if (dir === 'flat') return 'flat';
    const badUp = metrics.BAD_WHEN_UP.indexOf(key) >= 0;
    return ((dir === 'up') !== badUp) ? 'good' : 'bad';
  };

  const oneLook = band([
    ['chat_bookings', T('حجوزات من المحادثة')],
    ['recovered_value', T('قيمة المواعيد اللي رجعت')],
    ['conversion', T('استفسارات تحولت لحجز')],
    ['conversations', T('المحادثات')],
  ].map((pair) => ({
    label: pair[1],
    unit: lang === 'en' ? '' : T(metrics.UNITS[pair[0]]),
    value: shown[pair[0]],
    liveKey: pair[0],
    delta: shown[pair[0] + '_delta'],
    prevLabel: T('عن السابق'),
    tone: toneFor(pair[0], shown[pair[0] + '_delta']),
    prev: shown[pair[0] + '_prev'],
  })));

  const topHour = report.hours && report.hours.length
    ? report.hours.indexOf(Math.max.apply(null, report.hours))
    : 0;
  const topChannel = (report.channels || [])[0];

  const running = panel({
    key: 'ops',
    title: T('التشغيل اليومي'),
    summary: T('محادثات {n} · أول رد {m} د').replace('{n}', String(k.conversations)).replace('{m}', String(shown.first_reply)),
    body: `<div class="grid-3">
      ${kpiCard('conversations', T('المحادثات'), { hint: report.from + ' → ' + report.to })}
      ${kpiCard('first_reply', T('متوسط أول رد'), { hint: T('{n} دقائق · على {m} محادثة').replace('{n}', String(shown.first_reply)).replace('{m}', String(k.conversations)) })}
      ${kpiCard('needed_human', T('احتاجت موظف'), { hint: T('{a} من {m} محادثة · {p}').replace('{a}', String(k.needed_human)).replace('{m}', String(k.conversations)).replace('{u}', lang === 'en' ? (k.conversations === 1 ? 'conversation' : 'conversations') : i18n.arNoun(k.conversations, 'conversation')).replace('{p}', pctOf(k.needed_human, k.conversations)) })}
      ${kpiCard('bot_closed', T('قفلها البوت'), { hint: T('{a} من {m} محادثة · {p}').replace('{a}', String(k.bot_closed)).replace('{m}', String(k.conversations)).replace('{u}', lang === 'en' ? (k.conversations === 1 ? 'conversation' : 'conversations') : i18n.arNoun(k.conversations, 'conversation')).replace('{p}', pctOf(k.bot_closed, k.conversations)) })}
      ${kpiCard('confirmed', T('حجوزات مؤكدة'), { hint: T('{a} من {m} حجز · {p}').replace('{a}', String(k.confirmed)).replace('{m}', String(k.booked)).replace('{u}', lang === 'en' ? (k.booked === 1 ? 'booking' : 'bookings') : i18n.arNoun(k.booked, 'booking')).replace('{p}', pctOf(k.confirmed, k.booked)) })}
      ${kpiCard('canceled_total', T('ملغاة أو غياب'), { hint: T('{a} من {m} حجز · {p}').replace('{a}', String(k.canceled_total)).replace('{m}', String(k.booked)).replace('{u}', lang === 'en' ? (k.booked === 1 ? 'booking' : 'bookings') : i18n.arNoun(k.booked, 'booking')).replace('{p}', pctOf(k.canceled_total, k.booked)) })}
    </div>`,
  });

  const daysCard = card({
    title: T('المحادثات يوم بيوم'),
    desc: T('عدد المحادثات الجديدة اللي بدأت في كل يوم.'),
    body: lineChart(report.days, T),
  });

  const services = (report.topServices || []).slice(0, 5);
  const servicesCard = card({
    title: T('أكثر الخدمات'),
    desc: T('من الحجوزات المؤكدة في الفترة.'),
    actions: report.topServices.length > 5
      ? `<span class="muted">${e(T('أعلى 5 من {n}').replace('{n}', String(report.topServices.length)))}</span>` : '',
    body: serviceChart(services, T),
  });

  const hoursPanel = panel({
    key: 'hours',
    title: T('أكثر الساعات'),
    summary: T('أعلى ساعة: {t}').replace('{t}', pad(topHour) + ':00'),
    body: `<p class="muted">${e(T('الساعات اللي تجيك فيها رسائل العملاء (بتوقيت العيادة).'))}</p>${hourChart(report.hours, T)}`,
  });

  const channelsPanel = panel({
    key: 'channels',
    title: T('القنوات'),
    summary: topChannel
      ? T(reports.CHANNEL_LABEL[topChannel.channel]) + ' · ' + T('{n} محادثة').replace('{n}', String(topChannel.count))
      : T('ما فيه محادثات في الفترة'),
    body: table([T('القناة'), T('المحادثات')], report.channels.map((row) => `<tr>
        <td>${e(T(reports.CHANNEL_LABEL[row.channel] || row.channel))}</td>
        <td class="mono">${e(String(row.count))}</td>
      </tr>`), T('ما فيه محادثات.')),
  });

  res.send(shell({
    title: T('التقارير'),
    subtitle: biz ? biz.name : '',
    active: 'reports',
    lang,
    nav: pages.nav(scope, 'reports'),
    tabs: reportTabs(scope, range, tab === 'chats' ? 'chats' : 'reports', T),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    live: { from: range.from, to: range.to },
    body: `${flash(req)}
    ${pages.switcher(scope, '/reports')}
    ${rangeForm(scope, range, T, lang)}
    ${thinNote}
    ${tab === 'chats'
      ? `${oneLook}
    ${cols(
      `${daysCard}
      ${hoursPanel}
      ${channelsPanel}`,
      `${servicesCard}
      ${running}`
    )}`
      : numbersBoard(board, biz, scope, range, T, lang)}`
,
  }));
});

// The lapsed list on its own, because a clinic hands it to reception to call
// people: same Arabic header line as the full export, then one row per patient.
router.get('/lapsed.csv', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const biz = db.prepare('SELECT name, serial FROM businesses WHERE id = ?').get(scope.businessId);
  const { result } = lapsedPage(db, scope, req.query);
  const date = lapsed.today();
  const lines = [
    exporter.cell('قائمة المرضى المنقطعين من Bot Studio لعيادة ' + biz.name + '، اتاخدت بتاريخ ' + date + '.'),
    exporter.cell(lapsed.sentence(result)),
    '',
    ['الاسم', 'الجوال', 'آخر زيارة', 'غايب من (يوم)', 'عدد الزيارات', 'الطبيب المعتاد', 'الخدمة المعتادة'].map(exporter.cell).join(','),
  ];
  for (const row of result.rows) {
    lines.push([row.name, row.phone, row.lastVisit, row.daysAway == null ? '' : row.daysAway, row.visits, row.doctor || '', row.service || ''].map(exporter.cell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="lapsed-${biz.serial}-${date}.csv"`);
  res.send('\ufeff' + lines.join('\r\n'));
});

router.get('/export.csv', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const range = rangeOf(req);

  if (scope.isAdmin && !req.query.clinic) {
    const rows = reports.allClinics(db, range.from, range.to);
    const lines = ['العيادة, المحادثات, احتاجت موظف, حجوزات, ملغاة, عدم حضور, أول رد (دقيقة)'];
    for (const row of rows) {
      lines.push([row.business.name, row.conversations, row.neededHuman, row.bookings, row.canceled, row.noShow, row.avgFirstReplyMinutes == null ? '' : row.avgFirstReplyMinutes].join(', '));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="reports-all-' + range.from + '_' + range.to + '.csv"');
    return res.send('\ufeff' + lines.join('\n'));
  }

  if (!scope.businessId) return res.redirect('/admin');
  const report = reports.collect(db, scope.businessId, range.from, range.to);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="report-clinic-' + report.business.id + '-' + range.from + '_' + range.to + '.csv"');
  res.send('\ufeff' + reports.csv(report));
});

// One button per card: do the thing, or mark it as a decision already taken.
router.post('/decisions/act', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const bizId = scope.businessId;
  const key = String(req.body.key || '').slice(0, 120);
  const act = String(req.body.act || 'mark_done');
  const done = (note, action) => {
    const url = pages.link('/reports', scope, { tab: 'decisions', ok: note });
    return res.redirect(url);
  };
  const fail = (note) => res.redirect(pages.link('/reports', scope, { tab: 'decisions', err: note }));

  if (act === 'enable_reminder') {
    automations.save(db, bizId, 'reminder', { enabled: '1' });
    decisions.markDone(db, bizId, key, 'تذكير قبل 24 ساعة شغّال', 'enabled_reminder');
    return done('شغّلنا تذكير قبل الموعد بـ24 ساعة. يطلع مع أول دورة أتمتة.');
  }

  if (act === 'add_service') {
    const name = String(req.body.name || '').trim().slice(0, 80);
    if (!name) return fail('اسم الخدمة ناقص');
    const exists = db.prepare('SELECT id FROM services WHERE business_id = ? AND name = ?').get(bizId, name);
    if (exists) {
      decisions.markDone(db, bizId, key, 'الخدمة موجودة', 'add_service');
      return done('الخدمة «' + name + '» مسجلة عندكم خلاص.');
    }
    db.prepare(
      'INSERT INTO services (business_id, name, price, duration_minutes, description, active, sort) VALUES (?, ?, 0, 30, ?, 1, 99)'
    ).run(bizId, name, 'أضفناها من صفحة القرارات — حدّد السعر والمدة من بوابة العيادة.');
    decisions.markDone(db, bizId, key, 'أضفنا خدمة ' + name, 'add_service');
    return done('أضفنا «' + name + '» للخدمات بسعر 0 — حدّد السعر من بوابة العيادة عشان البوت يقوله.');
  }

  if (act === 'create_campaign') {
    const hour = String(req.body.hour || '').slice(0, 2);
    const label = hour ? decisions.hourLabel(Number(hour)) : 'الساعات الفاضية';
    const campaign = campaigns.create(db, bizId, {
      name: 'ملء ساعة ' + label,
      message: 'هلا {{name}}، عندنا مواعيد فاضية الساعة ' + label + ' في {{clinic}}. تحب نحجز لك؟ رد على هذي الرسالة.',
    }, scope.name);
    if (!campaign) return fail('ما قدرنا ننشئ الحملة');
    decisions.markDone(db, bizId, key, 'حملة مسودة ' + label, 'create_campaign');
    return res.redirect(pages.link('/campaigns/' + campaign.id, scope, { ok: 'جهّزنا حملة مسودة لساعة ' + label + '. راجع الرسالة والعدد قبل الإرسال.' }));
  }

  decisions.markDone(db, bizId, key, '', 'done');
  return done('تم تسجيل القرار. الكارت ما راح يظهر مرة ثانية.');
});

module.exports = router;
