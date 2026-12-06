'use strict';
// /analytics — the platform across every clinic: how much conversation there
// was, how much of it turned into a booking, how much the bot answered alone,
// and when the phones ring. Every figure is a query over the same tables the
// clinics write to; nothing here is a placeholder.
//
// Where a clinic (or the whole platform) has no data yet, the block says so and
// keeps its space, instead of drawing a flat line that looks like a measurement.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, flash } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const platform = require('../lib/platform');
const { nowParts, addDays, formatDateAr, AR_WEEKDAYS } = require('../lib/time');

const router = express.Router();
router.use(staff.requireStaff);

function requireOwner(req, res, next) {
  const scope = staff.effectiveScope(getDb(), req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.isAdmin) return res.redirect('/dashboard');
  next();
}
router.use(requireOwner);

const RANGES = { 7: 'آخر ٧ أيام', 14: 'آخر ١٤ يوماً', 30: 'آخر ٣٠ يوماً' };

function dayList(from, to) {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

// One pass over the period, then every block reads from these rows.
function collect(db, { clinicId, days, from, to }) {
  const scopeSql = clinicId ? ' AND business_id = ?' : '';
  const scopeParams = clinicId ? [clinicId] : [];
  const fromStamp = from + ' 00:00:00';
  const toStamp = to + ' 23:59:59';

  const sessions = db.prepare(
    `SELECT id, business_id, created_at, status, customer_phone FROM chat_sessions
      WHERE created_at >= ? AND created_at <= ?${scopeSql}`
  ).all(fromStamp, toStamp, ...scopeParams);

  const messages = db.prepare(
    `SELECT m.session_id, m.role, m.body, m.created_at
       FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.created_at >= ? AND s.created_at <= ?${clinicId ? ' AND s.business_id = ?' : ''}`
  ).all(fromStamp, toStamp, ...scopeParams);

  const bookings = db.prepare(
    `SELECT id, business_id, start_at, status, source, service_id,
            (SELECT price FROM services s WHERE s.id = bookings.service_id) AS price
       FROM bookings WHERE start_at >= ? AND start_at <= ?${scopeSql}`
  ).all(from + ' 00:00', to + ' 23:59', ...scopeParams);

  const topics = db.prepare(
    `SELECT topic, COUNT(*) c FROM insight_events
      WHERE created_at >= ? AND created_at <= ?${scopeSql}
      GROUP BY topic ORDER BY c DESC LIMIT 6`
  ).all(fromStamp, toStamp, ...scopeParams);

  const perDay = new Map(dayList(from, to).map((day) => [day, { day, sessions: 0, bookings: 0 }]));
  for (const row of sessions) {
    const bucket = perDay.get(String(row.created_at).slice(0, 10));
    if (bucket) bucket.sessions += 1;
  }
  for (const row of bookings) {
    const bucket = perDay.get(String(row.start_at).slice(0, 10));
    if (bucket) bucket.bookings += 1;
  }

  // Peak hours: messages by weekday and hour, so the grid is a real count.
  const grid = new Map();
  for (const message of messages) {
    const at = new Date(String(message.created_at).replace(' ', 'T') + 'Z');
    if (Number.isNaN(at.getTime())) continue;
    const key = at.getUTCDay() + ':' + at.getUTCHours();
    grid.set(key, (grid.get(key) || 0) + 1);
  }

  // Who answered: the last message that was not the patient's.
  const answered = { bot: 0, staff: 0, none: 0 };
  const bySession = new Map();
  for (const message of messages) {
    if (message.role === 'user') continue;
    const prev = bySession.get(message.session_id);
    if (prev !== 'staff') bySession.set(message.session_id, message.role === 'staff' ? 'staff' : 'bot');
  }
  for (const session of sessions) {
    const who = bySession.get(session.id);
    if (who === 'staff') answered.staff += 1;
    else if (who === 'bot') answered.bot += 1;
    else answered.none += 1;
  }

  const askedForSlot = new Set(messages
    .filter((m) => m.role === 'user' && /موعد|حجز|أبغى|ابغى|متى/.test(String(m.body || '')))
    .map((m) => m.session_id));

  const revenue = bookings
    .filter((b) => !platform.isCanceled(b.status))
    .reduce((sum, b) => sum + Number(b.price || 0), 0);

  return { sessions, messages, bookings, topics, perDay, grid, answered, askedForSlot, revenue };
}

function areaChart(series) {
  const width = 700, height = 190, pad = 14;
  const values = series.map((point) => point.sessions);
  const max = Math.max(1, ...values);
  const step = (width - pad * 2) / Math.max(1, values.length - 1);
  const y = (value) => height - 26 - (value / max) * (height - 46);
  const points = values.map((value, index) => `${(pad + index * step).toFixed(1)},${y(value).toFixed(1)}`);
  const line = points.join(' ');
  const area = `M ${points[0]} L ${points[points.length - 1]} L ${(pad + (values.length - 1) * step).toFixed(1)},${height - 26} L ${pad},${height - 26} Z`;
  const labels = series.map((point, index) => (index % 2 === 0
    ? `<text x="${(pad + index * step).toFixed(1)}" y="${height - 8}" font-size="9" fill="var(--muted-2)" text-anchor="middle" font-family="Inter">${e(point.day.slice(8, 10))}/${e(point.day.slice(5, 7))}</text>`
    : '')).join('');
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" preserveAspectRatio="none" style="display:block;overflow:visible">
    <defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--accent)" stop-opacity=".18"/><stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>
    </linearGradient></defs>
    <line x1="${pad}" y1="${height - 26}" x2="${width - pad}" y2="${height - 26}" stroke="var(--line-soft)" stroke-width="1"/>
    <line x1="${pad}" y1="${y(max)}" x2="${width - pad}" y2="${y(max)}" stroke="var(--line-soft)" stroke-width="1" stroke-dasharray="4 4"/>
    <text x="${pad}" y="${y(max) - 5}" font-size="9.5" fill="var(--muted-2)" font-family="Inter">${e(String(max))}</text>
    <path d="${area}" fill="url(#ga)"/>
    <polyline class="chart-line" points="${line}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    ${labels}
  </svg>`;
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const days = [7, 14, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 14;
  const clinicId = req.query.clinic ? Number(req.query.clinic) : null;
  const today = nowParts('Asia/Riyadh').date;
  const from = addDays(today, -(days - 1));
  const clinics = db.prepare('SELECT id, name FROM businesses ORDER BY id').all();
  const clinicName = clinicId ? (clinics.find((c) => c.id === clinicId) || {}).name : null;

  const model = collect(db, { clinicId, days, from, to: today });
  const series = [...model.perDay.values()];
  const totalSessions = model.sessions.length;
  const bookedFromChat = model.bookings.filter((b) => b.source === 'chat').length;
  const conversion = totalSessions ? Math.round((bookedFromChat / totalSessions) * 100) : 0;
  const botShare = totalSessions ? Math.round((model.answered.bot / totalSessions) * 100) : 0;

  const kpis = `<div class="kpis">
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">محادثات</span></div>
      <div class="kpi-v"><b data-count="${totalSessions}">${e(String(totalSessions))}</b></div></div>
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">نسبة التحويل إلى حجز</span></div>
      <div class="kpi-v"><b data-count="${conversion}">${e(String(conversion))}</b><i>%</i></div></div>
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">ردود دون تدخل بشري</span></div>
      <div class="kpi-v"><b data-count="${botShare}">${e(String(botShare))}</b><i>%</i></div></div>
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">إيراد الحجوزات</span></div>
      <div class="kpi-v"><b data-count="${model.revenue}">${e(String(model.revenue))}</b><i>ر.س</i></div></div>
  </div>`;

  const chartCard = `<section class="card">
    <div class="card-h"><h3>حجم المحادثات</h3><span class="sub">${e(RANGES[days])}</span>
      <div class="r"><div class="seg">
        ${[7, 14, 30].map((value) => `<a class="${value === days ? 'on' : ''}" href="/analytics?days=${value}${clinicId ? '&clinic=' + clinicId : ''}">${value === 7 ? '٧ أيام' : value === 14 ? '١٤ يوم' : '٣٠ يوم'}</a>`).join('')}
      </div></div></div>
    <div class="card-b">${totalSessions ? areaChart(series) : '<div class="empty fill"><span class="eic">∿</span><b>لا محادثات في هذه الفترة</b><p>الرسم يظهر أول ما تبدأ المحادثات تصل. جرّب فترة أطول.</p></div>'}</div>
  </section>`;

  const maxCell = Math.max(1, ...model.grid.values());
  const heatCells = [];
  for (let weekday = 0; weekday < 7; weekday++) {
    for (let hour = 9; hour < 23; hour++) {
      const value = model.grid.get(weekday + ':' + hour) || 0;
      const opacity = value ? (0.12 + (value / maxCell) * 0.78).toFixed(2) : 0;
      heatCells.push(`<i title="${e(AR_WEEKDAYS[weekday])} ${hour}:00 · ${value}" style="${value ? `background:var(--accent);opacity:${opacity}` : ''}"></i>`);
    }
  }
  const heatCard = `<section class="card">
    <div class="card-h"><h3>أوقات الذروة</h3><span class="sub">الأيام × الساعات (٩ ص – ١١ م)</span></div>
    <div class="card-b"><div class="heat">${heatCells.join('')}</div>
      <div style="display:flex;align-items:center;gap:6px;font-size:10.5px;color:var(--muted-2);margin-top:6px">
        <span>أقل</span>${[0.12, 0.3, 0.5, 0.7, 0.9].map((o) => `<i style="width:14px;height:8px;border-radius:2px;background:var(--accent);opacity:${o};display:inline-block"></i>`).join('')}<span>أكثر</span>
      </div></div>
  </section>`;

  const asked = model.askedForSlot.size;
  const steps = [
    { label: 'محادثات بدأت', value: totalSessions },
    { label: 'سأل عن موعد', value: asked },
    { label: 'حجز من المحادثة', value: bookedFromChat },
    { label: 'حجز مؤكد', value: model.bookings.filter((b) => b.source === 'chat' && b.status === 'confirmed').length },
  ];
  const top = Math.max(1, totalSessions);
  const funnelCard = `<section class="card">
    <div class="card-h"><h3>مسار الحجز</h3><span class="sub">من أول رسالة إلى موعد مؤكد</span></div>
    <div class="card-b funnel">
      ${steps.map((step, index) => `<div class="fr">
        <span style="width:110px;color:var(--ink-2)">${e(step.label)}</span>
        <div style="flex:1"><div class="fb" style="width:${Math.max(6, Math.round((step.value / top) * 100))}%;opacity:${(1 - index * 0.16).toFixed(2)}">${e(String(step.value))}</div></div>
        <span class="num" style="width:40px;font-weight:600">${e(String(Math.round((step.value / top) * 100)))}%</span>
      </div>`).join('')}
    </div>
  </section>`;

  const topicCard = `<section class="card fill">
    <div class="card-h"><h3>أكثر ما سُئل عنه</h3><span class="sub">من الأسئلة التي لم يُحلها البوت</span></div>
    <div class="card-b">
      ${model.topics.length ? model.topics.map((row) => {
        const max = Math.max(...model.topics.map((t) => t.c));
        return `<div style="display:flex;align-items:center;gap:10px;font-size:12px">
          <span style="width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${e(row.topic || 'غير مصنّف')}</span>
          <div class="bar" style="flex:1;height:7px"><i style="width:${Math.round((row.c / max) * 100)}%"></i></div>
          <span class="num" style="width:34px;font-weight:600">${e(String(row.c))}</span>
        </div>`;
      }).join('') : '<div class="empty fill"><b>لا أسئلة غير محلولة</b><p>هذا يعني أن البوت أجاب عن كل ما وصل. القائمة تمتلئ أول ما يتكرر سؤال لا يعرفه.</p></div>'}
    </div>
  </section>`;

  const totalAnswered = model.answered.bot + model.answered.staff + model.answered.none;
  const botPct = totalAnswered ? Math.round((model.answered.bot / totalAnswered) * 100) : 0;
  const staffPct = totalAnswered ? Math.round((model.answered.staff / totalAnswered) * 100) : 0;
  const nonePct = Math.max(0, 100 - botPct - staffPct);
  const donutCard = `<section class="card">
    <div class="card-h"><h3>من أجاب</h3><span class="sub">على كل محادثة في الفترة</span></div>
    <div class="card-b"><div class="statrow">
      <svg class="donut" viewBox="0 0 42 42">
        <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--surface-3)" stroke-width="5"/>
        <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--accent)" stroke-width="5" stroke-dasharray="${botPct} ${100 - botPct}" stroke-dashoffset="25"/>
        <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--warn)" stroke-width="5" stroke-dasharray="${staffPct} ${100 - staffPct}" stroke-dashoffset="${25 - botPct}"/>
        <text x="21" y="22.5" text-anchor="middle" font-size="7.5" font-weight="600" fill="var(--ink)" font-family="Inter">${e(String(botPct))}%</text>
      </svg>
      <div style="font-size:11.5px;color:var(--muted);line-height:1.9">
        <div><i class="dot2" style="background:var(--accent)"></i>أجاب البوت ${e(String(botPct))}%</div>
        <div><i class="dot2" style="background:var(--warn)"></i>حُوّلت لموظف ${e(String(staffPct))}%</div>
        <div><i class="dot2" style="background:var(--surface-3)"></i>بلا رد ${e(String(nonePct))}%</div>
      </div>
    </div></div>
  </section>`;

  const clinicOptions = `<form class="sel" method="get" action="/analytics">
    <input type="hidden" name="days" value="${e(String(days))}">
    <select name="clinic" onchange="this.form.submit()">
      <option value="">كل المنشآت</option>
      ${clinics.map((c) => `<option value="${c.id}"${clinicId === c.id ? ' selected' : ''}>${e(c.name)}</option>`).join('')}
    </select>
  </form>`;

  const body = `${kpis}
  <div class="row2 side-340" style="flex:1;min-height:0">
    <div class="stackcol">
      ${chartCard}
      ${heatCard}
    </div>
    <div class="sidecards">
      ${funnelCard}
      ${donutCard}
      ${topicCard}
    </div>
  </div>`;

  res.send(shell({
    title: 'التحليلات',
    subtitle: `${clinicName || 'كل المنشآت'} · ${RANGES[days]} · ${formatDateAr(from)} إلى ${formatDateAr(today)}`,
    active: 'analytics',
    nav: ownerNav('analytics'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    actions: clinicOptions,
    body: flash(req) + body,
  }));
});

module.exports = router;
