'use strict';
// /bookings — every clinic's appointments in one list, and the day view a
// receptionist actually works from: one column per doctor, the hours down the
// side, and the appointments where they belong on the clock.
//
// The owner sees all clinics and picks one; a clinic's own staff are pinned to
// theirs (the scope comes from staff.effectiveScope).

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, flash, badge } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const platform = require('../lib/platform');
const { nowParts, addDays, formatDateAr, formatTimeAr, AR_WEEKDAYS } = require('../lib/time');

const router = express.Router();
router.use(staff.requireStaff);

const STATUS = {
  confirmed: { label: 'مؤكد', chip: 'ok' },
  pending: { label: 'معلّق', chip: 'warn' },
  cancelled: { label: 'ملغى', chip: 'dgr' },
  canceled: { label: 'ملغى', chip: 'dgr' },
  no_show: { label: 'لم يحضر', chip: 'dgr' },
  completed: { label: 'مكتمل', chip: 'neu' },
};

function chipOf(status) {
  // A confirmed booking is the normal case; printing it on every row turns the
  // column into decoration. Only a state that is not the default gets a chip.
  if (status === 'confirmed') return '';
  const meta = STATUS[status] || { label: status, chip: 'neu' };
  return `<span class="chip ${meta.chip}"><span class="d"></span>${e(meta.label)}</span>`;
}

// Who is looking, and which clinic's diary we are in.
function viewScope(db, req) {
  const scope = staff.effectiveScope(db, req);
  if (!scope) return null;
  if (scope.businessId) return scope;
  if (!scope.isAdmin) return scope;
  const requested = req.query.clinic ? Number(req.query.clinic) : null;
  const first = requested
    ? db.prepare('SELECT id, name, slug, serial FROM businesses WHERE id = ?').get(requested)
    : db.prepare('SELECT id, name, slug, serial FROM businesses ORDER BY id LIMIT 1').get();
  if (!first) return scope;
  return Object.assign({}, scope, { businessId: first.id, business: first });
}

function clinicPicker(scope, path, extra) {
  if (!scope || !scope.isAdmin) return '';
  const clinics = scope.clinics && scope.clinics.length ? scope.clinics : [];
  if (!clinics.length) return '';
  const params = new URLSearchParams(extra || {});
  return `<form class="sel" method="get" action="${e(path)}">
    ${[...params.entries()].map(([k, v]) => `<input type="hidden" name="${e(k)}" value="${e(v)}">`).join('')}
    <select name="clinic" onchange="this.form.submit()" aria-label="المنشأة">
      ${clinics.map((c) => `<option value="${c.id}"${scope.businessId === c.id ? ' selected' : ''}>${e(c.name)}</option>`).join('')}
    </select>
  </form>`;
}

function shellFor(req, scope, opts) {
  return shell({
    title: opts.title,
    subtitle: opts.subtitle,
    active: 'bookings',
    nav: scope && scope.isAdmin ? ownerNav('bookings') : staff.staffNav(scope, 'bookings'),
    userName: scope && scope.isAdmin ? 'مالك المنصة' : (scope && scope.name) || '',
    roleLabel: scope && scope.isAdmin ? 'مدير المنصة' : 'فريق العيادة',
    owner: Boolean(scope && scope.isAdmin),
    actions: opts.actions,
    body: flash(req) + opts.body,
  });
}

/* -------------------------------- the list ------------------------------ */

router.get('/', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const biz = platform.getBusiness(db, scope.businessId);
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  const weekStart = addDays(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 1) % 7));
  const weekEnd = addDays(weekStart, 6);

  const status = String(req.query.status || 'all');
  const q = String(req.query.q || '').trim();
  const doctor = req.query.doctor ? Number(req.query.doctor) : null;

  const week = platform.bookingRows(db, scope.businessId, { from: weekStart, to: weekEnd });
  const rows = platform.bookingRows(db, scope.businessId, {
    status, q, doctor, from: req.query.from || weekStart, to: req.query.to || weekEnd,
  });
  const doctors = db.prepare('SELECT id, name FROM doctors WHERE business_id = ? ORDER BY id').all(scope.businessId);

  const confirmed = week.filter((b) => b.status === 'confirmed').length;
  const pending = week.filter((b) => b.status === 'pending').length;
  const value = week.filter((b) => !platform.isCanceled(b.status)).reduce((sum, b) => sum + Number(b.price || 0), 0);

  const band = `<div class="kpis">
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">حجوزات هذا الأسبوع</span></div>
      <div class="kpi-v"><b data-count="${week.length}">${e(String(week.length))}</b></div></div>
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">مؤكدة</span></div>
      <div class="kpi-v"><b data-count="${confirmed}">${e(String(confirmed))}</b><i>${week.length ? e(String(Math.round((confirmed / week.length) * 100))) + '%' : ''}</i></div></div>
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">بانتظار التأكيد</span></div>
      <div class="kpi-v"><b data-count="${pending}">${e(String(pending))}</b><i>تحتاج رداً من العيادة</i></div></div>
    <div class="kpi"><div class="kpi-t"><span class="kpi-l">الإيراد المتوقع</span></div>
      <div class="kpi-v"><b data-count="${value}">${e(String(value))}</b><i>ر.س</i></div></div>
  </div>`;

  // A status column where every row says the same thing is a column of nothing,
  // so it is drawn only when some row is not confirmed.
  const showStatus = rows.some((b) => b.status !== 'confirmed');
  const tableRows = rows.map((b) => `<tr>
    <td><div class="cell"><span class="ava">${e((b.patient_name || '؟').charAt(0))}</span>
      <div><b>${e(b.patient_name)}</b><small><span dir="ltr">${e(b.patient_phone)}</span></small></div></div></td>
    <td>${e(b.service_name)}</td>
    <td>${e(b.doctor_name)}</td>
    <td>${e(formatDateAr(b.start_at.slice(0, 10)))} · ${e(formatTimeAr(b.start_at.slice(11, 16)))}</td>
    <td class="svc-price">${e(String(b.price || 0))}</td>
    ${showStatus ? `<td>${chipOf(b.status)}</td>` : ''}
    <td>${b.status === 'pending' ? `<form method="post" action="/bookings/${b.id}/confirm"><button class="btn btn-sm btn-primary" type="submit">تأكيد</button></form>` : ''}</td>
  </tr>`).join('');

  const seg = `<div class="seg"><b class="on">قائمة</b><a href="/bookings/day?clinic=${e(String(scope.businessId))}&date=${e(today)}">يوم</a></div>`;

  const toolbar = `<form class="toolbar" method="get" action="/bookings">
    ${scope.isAdmin ? `<input type="hidden" name="clinic" value="${e(String(scope.businessId))}">` : ''}
    <div class="tsearch"><span class="muted">⌕</span><input name="q" value="${e(q)}" placeholder="ابحث باسم المريض أو الجوال…"></div>
    <div class="sel"><select name="status" onchange="this.form.submit()">
      <option value="all">كل الحالات</option>
      ${Object.keys(STATUS).map((key) => `<option value="${key}"${status === key ? ' selected' : ''}>${e(STATUS[key].label)}</option>`).join('')}
    </select></div>
    <div class="sel"><select name="doctor" onchange="this.form.submit()">
      <option value="">كل الأطباء</option>
      ${doctors.map((d) => `<option value="${d.id}"${doctor === d.id ? ' selected' : ''}>${e(d.name)}</option>`).join('')}
    </select></div>
    <button class="btn btn-sm" type="submit">تطبيق</button>
    <span style="margin-inline-start:auto;font-size:11.5px;color:var(--muted)">${e(formatDateAr(weekStart))} – ${e(formatDateAr(weekEnd))}</span>
  </form>`;

  const body = `${band}
  <section class="card fill">
    ${toolbar}
    <div class="fill-body">
      ${rows.length
        ? `<table class="tbl"><thead><tr><th>المريض</th><th>الخدمة</th><th>الطبيب</th><th>الموعد</th><th>السعر (ر.س)</th>${showStatus ? '<th>الحالة</th>' : ''}<th></th></tr></thead><tbody data-stagger>${tableRows}</tbody></table>`
        : `<div class="empty fill"><span class="eic">⌁</span><b>لا حجوزات في هذه الفترة</b><p>غيّر الفترة أو الحالة، أو أضف حجزاً يدوياً. الحجوزات القادمة من البوت تظهر هنا فوراً.</p></div>`}
    </div>
    <div class="pager"><span>عرض ${e(String(rows.length))} من ${e(String(week.length))}</span><div class="pg"><b class="on">1</b></div></div>
  </section>`;

  res.send(shellFor(req, scope, {
    title: 'الحجوزات',
    subtitle: `${biz.name} · ${formatDateAr(weekStart)} – ${formatDateAr(weekEnd)}`,
    actions: `${clinicPicker(scope, '/bookings', { status, q })}${seg}`,
    body,
  }));
});

/* --------------------------------- the day ------------------------------ */

router.get('/day', (req, res) => {
  const db = getDb();
  const scope = viewScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const biz = platform.getBusiness(db, scope.businessId);
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today;

  const model = platform.dayView(db, scope.businessId, date);
  const week = platform.weekOf(db, scope.businessId, date);
  const pending = platform.bookingsPending(db, scope.businessId);
  const now = nowParts(biz.timezone || 'Asia/Riyadh');
  const nowOffset = (Number(now.time.slice(0, 2)) * 60 + Number(now.time.slice(3, 5)) - model.startHour * 60) / 60 * 54;

  const strip = `<div class="wkstrip">${week.map((day) => `<a class="wkd${day.isToday ? ' on' : ''}" href="/bookings/day?clinic=${e(String(scope.businessId))}&date=${e(day.date)}">
    <small>${e(AR_WEEKDAYS[new Date(day.date + 'T00:00:00Z').getUTCDay()])}</small>
    <b>${e(String(Number(day.date.slice(8, 10))))}</b>
    <span>${day.closed ? 'مغلق' : e(String(day.count)) + ' حجز'}</span>
  </a>`).join('')}</div>`;

  const head = `<div class="tl-head" style="--cols:${Math.max(1, model.columns.length)}">
    <span></span>${model.columns.map((col) => `<span><span class="ava" style="width:22px;height:22px;font-size:10px">${e((col.doctor.name || '؟').replace('د. ', '').charAt(0))}</span>${e(col.doctor.name)}</span>`).join('')}
  </div>`;

  const grid = model.rows.map((row, index) => `<div class="hr" style="grid-column:1;grid-row:${index + 1}">${e(row.label)}</div>
    ${model.columns.map((col, ci) => `<div class="cellx" style="grid-column:${ci + 2};grid-row:${index + 1}"></div>`).join('')}`).join('');

  const apts = model.columns.map((col, ci) => col.items.map((item) => {
    const top = Math.max(0, (item.offsetMinutes / 60) * 54 + 2);
    const height = Math.max(40, (item.durationMinutes / 60) * 54 - 4);
    const tone = item.status === 'confirmed' ? 'o' : item.status === 'pending' ? 'w' : platform.isCanceled(item.status) ? 'x' : 'a';
    return `<div class="apt ${tone}" style="top:${top}px;height:${height}px;inset-inline-start:calc(54px + ${ci} * ((100% - 54px) / ${Math.max(1, model.columns.length)}) + 4px);inset-inline-end:auto;width:calc((100% - 54px) / ${Math.max(1, model.columns.length)} - 8px)">
      <b>${e(item.patient_name)}</b><span>${e(item.service_name)} · ${e(formatTimeAr(item.timeLabel))}</span></div>`;
  }).join('')).join('');

  const nowLine = date === today && nowOffset >= 0 && nowOffset <= model.rows.length * 54
    ? `<div class="nowline" style="top:${nowOffset}px"></div>` : '';

  const pendingRows = pending.map((b) => `<div class="att-row">
    <div class="att-tx"><b>${e(b.patient_name)} · ${e(b.service_name)}</b><span>${e(formatDateAr(b.start_at.slice(0, 10)))} · ${e(formatTimeAr(b.start_at.slice(11, 16)))} · ${e(b.doctor_name)}</span></div>
    <form method="post" action="/bookings/${b.id}/confirm"><button class="btn btn-sm btn-primary" type="submit">تأكيد</button></form>
  </div>`).join('');

  const body = `${strip}
  <div class="row2 side-300" style="flex:1;min-height:0">
    <section class="card fill">
      <div class="card-h" style="padding:0">${head}</div>
      <div style="position:relative;overflow:auto;flex:1;min-height:0">
        <div class="tl" style="--cols:${Math.max(1, model.columns.length)};grid-template-rows:repeat(${model.rows.length},54px)">${grid}</div>
        ${apts}${nowLine}
      </div>
      ${model.columns.length ? '' : '<div class="empty fill"><b>ما فيه أطباء مسجّلين</b><p>أضف طبيباً وخدماته ليبدأ البوت يعرض مواعيده.</p></div>'}
    </section>
    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>يحتاج تأكيداً</h3><span class="chip warn">${e(String(pending.length))}</span></div>
        <div class="card-b tight">${pendingRows || '<div class="empty"><b>لا شيء بانتظار التأكيد</b><p>كل المواعيد مؤكدة. أي حجز جديد معلّق يظهر هنا.</p></div>'}</div>
      </section>
      <section class="card fill">
        <div class="card-h"><h3>ملخص اليوم</h3><span class="sub">${e(model.dateLabel)}</span></div>
        <div class="card-b tight">
          <div class="kvl"><span>إجمالي الحجوزات</span><b class="num">${e(String(model.summary.total))}</b></div>
          <div class="kvl"><span>مؤكدة</span><b class="num">${e(String(model.summary.confirmed))}</b></div>
          <div class="kvl"><span>معلّقة</span><b class="num">${e(String(model.summary.pending))}</b></div>
          <div class="kvl"><span>ملغاة</span><b class="num">${e(String(model.summary.cancelled))}</b></div>
          <div class="kvl"><span>أول موعد</span><b class="num">${e(model.summary.first ? formatTimeAr(model.summary.first) : '—')}</b></div>
          <div class="kvl"><span>الإيراد المتوقع</span><b class="num">${e(platform.money(model.summary.value, biz.currency))}</b></div>
        </div>
      </section>
    </div>
  </div>`;

  res.send(shellFor(req, scope, {
    title: 'الحجوزات · عرض اليوم',
    subtitle: `${model.dateLabel} · ${biz.name}`,
    actions: `${clinicPicker(scope, '/bookings/day', { date })}<div class="seg"><a href="/bookings?clinic=${e(String(scope.businessId))}">قائمة</a><b class="on">يوم</b></div>`,
    body,
  }));
});

/* ------------------------------- mutations ------------------------------ */

router.post('/:id/confirm', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  const back = String(req.body.back || '/bookings');
  if (!row) return res.redirect(back + (back.includes('?') ? '&' : '?') + 'err=' + encodeURIComponent('ما فيه حجز بهذا الرقم.'));
  if (scope.businessId && row.business_id !== scope.businessId) {
    return res.redirect(back + (back.includes('?') ? '&' : '?') + 'err=' + encodeURIComponent('هذا الحجز ليس لعيادتك.'));
  }
  db.prepare("UPDATE bookings SET status = 'confirmed' WHERE id = ?").run(id);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent('تم تأكيد الحجز.'));
});

module.exports = router;
