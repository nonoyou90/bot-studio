'use strict';
// /reports — the numbers for one clinic inside a date range, all from the
// database. Charts are plain inline SVG so they work offline; the same data is
// also available as a table and as a CSV export.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, table, flash } = require('../views/layout');
const staff = require('../lib/staff');
const reports = require('../lib/reports');
const pages = require('../lib/botpages');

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

function lineChart(days) {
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
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="المحادثات اليومية">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#e3e6ee"/>
    <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#e3e6ee"/>
    <text x="${pad - 6}" y="${pad + 4}" font-size="10" fill="#8a90a2" text-anchor="end">${e(String(max))}</text>
    <text x="${pad - 6}" y="${h - pad}" font-size="10" fill="#8a90a2" text-anchor="end">0</text>
    <polyline points="${path}" fill="none" stroke="#0f766e" stroke-width="2.2" stroke-linejoin="round"/>
    ${dots}${labels}
  </svg>`;
}

function hourChart(hours) {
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
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="أكثر الساعات">${bars}</svg>`;
}

function serviceChart(items) {
  if (!items.length) return '<div class="empty">ما فيه حجوزات في هذي الفترة.</div>';
  const max = Math.max(1, ...items.map((i) => i.count));
  const rows = items.map((item) => `<div class="hbar-row">
    <span class="hbar-label">${e(item.name)}</span>
    <span class="hbar-track"><span class="hbar-fill" style="width:${Math.round((item.count / max) * 100)}%"></span></span>
    <span class="mono hbar-value">${e(String(item.count))}</span>
  </div>`).join('');
  return `<div class="hbars">${rows}</div>`;
}

function rangeForm(scope, range) {
  return `<form class="inbox-filters" method="get" action="/reports">
    ${scope.isAdmin && scope.businessId ? `<input type="hidden" name="clinic" value="${e(scope.businessId)}">` : ''}
    ${field('من', input('from', range.from, { type: 'date' }))}
    ${field('إلى', input('to', range.to, { type: 'date' }))}
    <div style="display:flex;align-items:end;gap:8px">
      <button class="btn btn-sm" type="submit">اعرض</button>
      <a class="btn btn-sm btn-ghost" href="${e('/reports/export.csv?from=' + range.from + '&to=' + range.to + (scope.isAdmin && scope.businessId ? '&clinic=' + scope.businessId : ''))}">تصدير CSV</a>
    </div>
  </form>`;
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const range = rangeOf(req);

  // Owner level: every clinic, busiest first.
  if (scope.isAdmin && !req.query.clinic) {
    const rows = reports.allClinics(db, range.from, range.to);
    res.send(shell({
      title: 'التقارير — كل العيادات',
      subtitle: range.from + ' إلى ' + range.to,
      active: 'reports',
      nav: pages.nav(scope, 'reports'),
      userName: scope.name,
      body: `${flash(req)}
      ${rangeForm(scope, range)}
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
      })}`,
    }));
    return;
  }

  if (!scope.businessId) return res.redirect('/admin');
  const report = reports.collect(db, scope.businessId, range.from, range.to);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);

  const thinNote = report.thin
    ? `<div class="flash flash-warn">البيانات قليلة في هذي الفترة (${e(String(report.conversations))} محادثة، ${e(String(report.bookings.confirmed))} حجز مؤكد). الأرقام تحت صحيحة لكنها ما تكفي لاستنتاج اتجاه، فوسّع الفترة.</div>`
    : '';

  const dayTable = (days) => table(['اليوم', 'المحادثات'], days.map((day) => `<tr>
    <td class="mono">${e(day.date)}</td>
    <td class="mono">${e(String(day.conversations))}</td>
  </tr>`), 'ما فيه أيام في الفترة.');
  const lastWeek = report.days.slice(-7);
  const allDays = report.days.length > 7
    ? `<details class="more-days"><summary>عرض كل الأيام (${e(String(report.days.length))})</summary>${dayTable(report.days)}</details>`
    : '';

  res.send(shell({
    title: 'التقارير',
    subtitle: biz ? biz.name : '',
    active: 'reports',
    nav: pages.nav(scope, 'reports'),
    userName: scope.name,
    body: `${flash(req)}
    ${pages.switcher(scope, '/reports')}
    ${rangeForm(scope, range)}
    ${thinNote}
    <div class="stats stats-6">
      ${stat('المحادثات', String(report.conversations), report.from + ' → ' + report.to)}
      ${stat('متوسط أول رد', report.avgFirstReplyMinutes == null ? '—' : String(report.avgFirstReplyMinutes) + ' دقيقة', 'من أول رسالة لأول رد')}
      ${stat('احتاجت موظف', String(report.neededHuman), 'تحويل أو رد بشري')}
      ${stat('قفلها البوت', String(report.botClosed), 'بدون تدخل')}
      ${stat('حجوزات مؤكدة', String(report.bookings.confirmed), 'في نفس الفترة')}
      ${stat('ملغاة / عدم حضور', String(report.bookings.canceled) + ' / ' + String(report.bookings.noShow), 'على مواعيد الفترة')}
    </div>
    ${card({ title: 'المحادثات يوم بيوم', desc: 'عدد المحادثات الجديدة اللي بدأت في كل يوم.', body: lineChart(report.days) })}
    ${card({ title: 'أكثر الساعات', desc: 'الساعات اللي تجيك فيها رسائل العملاء (بتوقيت العيادة).', body: hourChart(report.hours) })}
    ${card({ title: 'أكثر الخدمات', desc: 'من الحجوزات المؤكدة في الفترة.', body: serviceChart(report.topServices) })}
    ${card({
      title: 'القنوات',
      desc: 'من وين جات المحادثات.',
      body: table(['القناة', 'المحادثات'], report.channels.map((row) => `<tr>
        <td>${e(reports.CHANNEL_LABEL[row.channel] || row.channel)}</td>
        <td class="mono">${e(String(row.count))}</td>
      </tr>`), 'ما فيه محادثات.'),
    })}
    ${card({
      title: 'الجدول',
      desc: 'نفس أرقام الرسوم، بدون رسوم. آخر ٧ أيام هنا، والباقي من «عرض كل الأيام». التصدير يشمل الفترة كاملة.',
      body: `${dayTable(lastWeek)}${allDays}`,
    })}`,
  }));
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

module.exports = router;
