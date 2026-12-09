'use strict';
// /businesses — every clinic on the platform, in one table, with the numbers
// that decide whether it needs attention. Owner only.
//
// /businesses/:id — one clinic: its services and prices, its team, its week of
// opening hours, and today's appointments. This is the screen the owner works
// from when a clinic calls, so everything on it is editable in place.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, flash, table, field, input, select, whenAr } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const { nowParts, weekdayOf, addDays, formatDateAr, formatTimeAr, toMinutes, AR_WEEKDAYS } = require('../lib/time');
const platform = require('../lib/platform');
const moneyLib = require('../lib/money');
const plans = require('../lib/plans');
const { saveHours } = require('../lib/hours');
const branches = require('../lib/branches');
const i18n = require('../lib/i18n');

const router = express.Router();

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  res.redirect('/admin/login');
}
router.use(requireAdmin);

const VERTICALS = [
  { value: 'clinic', label: 'عيادة أسنان' },
  { value: 'derma', label: 'جلدية' },
  { value: 'beauty', label: 'تجميل' },
  { value: 'physio', label: 'علاج طبيعي' },
  { value: 'general', label: 'عيادة عامة' },
];
const VERTICAL_LABEL = VERTICALS.reduce((acc, v) => Object.assign(acc, { [v.value]: v.label }), {});

const STATUS_CHIP = {
  active: '<span class="chip ok"><span class="d"></span>نشطة</span>',
  trial: '<span class="chip warn"><span class="d"></span>تجريبية</span>',
  stopped: '<span class="chip neu"><span class="d"></span>موقوفة</span>',
};
const STATUS_LABEL = { active: 'نشطة', trial: 'تجريبية', stopped: 'موقوفة' };

function planChip(key) {
  const plan = plans.PLAN_MAP[key] || plans.PLANS[0];
  return `<span class="chip ${key === 'pro' ? 'acc' : 'neu'}">${e(plan.name)}</span>`;
}

function healthCell(value) {
  if (value == null) return '<span class="cl" style="color:var(--muted-2)">لا محادثات</span>';
  const tone = value >= 98 ? 'var(--ok)' : value >= 95 ? 'var(--warn)' : 'var(--danger)';
  return `<div class="hbar"><div class="bar"><i style="width:${value}%;background:${tone}"></i></div><span style="color:${tone}">${e(String(value))}%</span></div>`;
}

/* ------------------------------- the list ------------------------------- */

router.get('/', (req, res) => {
  const db = getDb();
  const today = nowParts('Asia/Riyadh').date;
  const tab = String(req.query.tab || 'all');
  const q = String(req.query.q || '').trim();
  const vertical = String(req.query.vertical || 'all');

  const model = platform.listBusinesses(db, { today, tab, q, vertical });
  const href = (patch) => {
    const params = new URLSearchParams({ tab, q, vertical });
    for (const key of Object.keys(patch || {})) params.set(key, patch[key]);
    return '/businesses?' + params.toString();
  };

  const rows = model.rows.map((row) => `<tr>
    <td><div class="cell"><span class="ava img">${e((row.name || '؟').trim().charAt(0))}</span>
      <div><b><a class="row-link" href="/businesses/${row.id}">${e(row.name)}</a></b>
      <small>${e([row.city, row.address].filter(Boolean).join(' · ') || 'بلا مدينة')}</small></div></div></td>
    <td>${e(VERTICAL_LABEL[row.vertical] || row.vertical || '—')}</td>
    <td>${planChip(row.plan)}</td>
    <td>${STATUS_CHIP[row.status] || STATUS_CHIP.trial}</td>
    <td>${healthCell(row.health)}</td>
    <td class="num">${e(String(row.conversations_month || 0))}</td>
    <td class="num">${e(String(row.bookings_month || 0))}</td>
    <td style="color:var(--muted);font-size:11.5px">${e(row.last_seen ? staff.agoLabel(row.last_seen) : 'بلا نشاط')}</td>
    <td>${row.attention ? '<span class="chip dgr"><span class="d"></span>يحتاج انتباه</span>' : '<span class="chip ok"><span class="d"></span>سليمة</span>'}</td>
    <td><a class="btn btn-sm btn-ghost" href="/businesses/${row.id}">إدارة</a></td>
  </tr>`).join('');

  const tabs = [
    { label: 'الكل', href: href({ tab: 'all' }), active: tab === 'all', count: model.counts.all },
    { label: 'نشطة', href: href({ tab: 'active' }), active: tab === 'active', count: model.counts.active },
    { label: 'تجريبية', href: href({ tab: 'trial' }), active: tab === 'trial', count: model.counts.trial },
    { label: 'موقوفة', href: href({ tab: 'stopped' }), active: tab === 'stopped', count: model.counts.stopped },
    { label: 'تحتاج انتباه', href: href({ tab: 'attention' }), active: tab === 'attention', count: model.counts.attention },
  ];

  const toolbar = `<form class="toolbar" method="get" action="/businesses">
    <input type="hidden" name="tab" value="${e(tab)}">
    <div class="tsearch"><span class="muted">⌕</span><input name="q" value="${e(q)}" placeholder="ابحث باسم المنشأة أو المدينة أو الرقم التسلسلي…"></div>
    <div class="sel"><select name="vertical" onchange="this.form.submit()">
      <option value="all">كل التخصصات</option>
      ${VERTICALS.map((v) => `<option value="${e(v.value)}"${vertical === v.value ? ' selected' : ''}>${e(v.label)}</option>`).join('')}
    </select></div>
    <button class="btn btn-sm" type="submit">بحث</button>
    ${q || vertical !== 'all' ? `<a class="btn btn-sm btn-ghost" href="/businesses?tab=${e(tab)}">مسح</a>` : ''}
    <span style="margin-inline-start:auto;font-size:11.5px;color:var(--muted)">${e(String(model.rows.length))} من ${e(String(model.total))} منشأة</span>
    <a class="btn btn-sm" href="/serials">＋ توليد سيريال</a>
  </form>`;

  const body = `<section class="card fill">
    <div class="tabs inset">${tabs.map((t) => `<a class="tab${t.active ? ' is-active' : ''}" href="${e(t.href)}">${e(t.label)}<span class="tab-count">${e(String(t.count))}</span></a>`).join('')}</div>
    ${toolbar}
    <div class="fill-body">
      ${model.rows.length
        ? `<table class="tbl tbl-clinics"><thead><tr><th>المنشأة</th><th>التخصص</th><th>الخطة</th><th>الحالة</th><th>صحة البوت</th><th class="num">محادثات الشهر</th><th class="num">حجوزات الشهر</th><th>آخر نشاط</th><th>الوضع</th><th></th></tr></thead><tbody data-stagger>${rows}</tbody></table>`
        : `<div class="empty fill"><span class="eic">⌕</span><b>ما فيه منشأة تطابق هذا البحث</b><p>جرّب جزءًا من الاسم أو الرقم التسلسلي، أو امسح الفلاتر لعرض كل المنشآت.</p><a class="btn btn-sm btn-ghost" href="/businesses">عرض الكل</a></div>`}
    </div>
    <div class="pager"><span>عرض ${e(String(model.rows.length))} من ${e(String(model.total))}</span>
      <div class="pg"><b class="on">1</b></div></div>
  </section>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'المنشآت',
    subtitle: `${model.counts.all} منشأة مسجّلة · ${model.counts.active} نشطة · ${model.counts.attention} تحتاج انتباه`,
    active: 'businesses',
    nav: ownerNav('businesses'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body: flash(req) + body,
  }));
});

/* ------------------------------- one clinic ----------------------------- */

router.get('/:id', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const biz = platform.getBusiness(db, id);
  if (!biz) return res.redirect('/businesses?err=' + encodeURIComponent('ما فيه منشأة بهذا الرقم.'));

  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  const week = platform.hours(db, id);
  const services = platform.services(db, id);
  const team = platform.team(db, id);
  const todayBookings = platform.bookingRows(db, id, { from: today, to: today });
  const pending = platform.bookingsPending(db, id);
  const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(id);
  const status = sub ? (sub.status === 'active' ? 'active' : sub.status === 'trial' ? 'trial' : 'stopped') : 'trial';
  const reviews = db.prepare("SELECT * FROM review_requests WHERE business_id = ? AND status = 'pending' ORDER BY id DESC").all(id);
  const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(id);
  const withPass = db.prepare('SELECT COUNT(*) c FROM staff_contacts WHERE business_id = ? AND LENGTH(password_hash) > 0').get(id).c;
  const lastPasswordSet = (db.prepare('SELECT MAX(password_set_at) t FROM staff_contacts WHERE business_id = ?').get(id) || {}).t || '';
  const branchRows = branches.list(db, id);
  const branchMode = branches.modeOf(db, id);

  const branchCard = `<section class="card">
    <div class="card-h"><h3>الفروع</h3><span class="sub">${e(String(branchRows.length))} ${branchRows.length === 1 ? 'فرع' : 'فروع'} · نفس الحساب</span></div>
    <div class="card-b tight">${branchRows.map((b) => `<div class="att-row">
        <span class="ava">${e(String(b.name || '؟').trim().charAt(0))}</span>
        <div class="att-tx"><b>${e(b.name)}${b.parent_id ? '' : ' <span class="chip"><span class="d"></span>الرئيسي</span>'}</b>
          <span>${e([b.city, b.address].filter(Boolean).join(' · ') || 'بلا عنوان')} · ${e(String(b.doctors))} طبيب · ${e(String(b.bookings))} حجز</span></div>
        <a class="btn btn-sm btn-ghost" style="margin-inline-start:auto" href="/businesses/${b.id}">فتح</a>
      </div>`).join('')}</div>
    <div class="card-b">
      <form method="post" action="/businesses/${id}/branches/mode" class="form-grid">
        <label>طريقة استقبال الفروع<select name="mode">
          <option value="separate"${branchMode === 'separate' ? ' selected' : ''}>كل فرع برقمه وصفحته</option>
          <option value="one_number"${branchMode === 'one_number' ? ' selected' : ''}>رقم واحد، والبوت يسأل أي فرع أول</option>
        </select></label>
        <div class="btn-row"><button class="btn btn-ghost" type="submit">حفظ الطريقة</button></div>
      </form>
      <form method="post" action="/businesses/${id}/branches" class="form-grid">
        <label>اسم الفرع<input class="in" name="name" required maxlength="80" placeholder="فرع العليا"></label>
        <label>المدينة<input class="in" name="city" maxlength="60" value="${e(biz.city || '')}"></label>
        <label>العنوان<input class="in" name="address" maxlength="160"></label>
        <label>جوال الفرع<input class="in" name="phone" dir="ltr" inputmode="tel"></label>
        <div class="btn-row"><button class="btn" type="submit">أضف فرع</button></div>
      </form>
    </div>
    <div class="card-f">الفرع الجديد بياخد نفس الخدمات والأطباء وساعات العمل، وبعدها تعدّل كل فرع لوحده. حجوزات كل فرع منفصلة عن التاني.</div>
  </section>`;

  const serviceRows = services.map((svc) => `<tr>
    <td>${e(svc.name)}</td>
    <td class="num">${e(String(svc.duration_minutes))} د</td>
    <td class="svc-price">${svc.price ? e(moneyLib.fmt(svc.price, biz.currency, 'ar')) : 'مجانية'}</td>
    <td><form method="post" action="/businesses/${id}/services/${svc.id}">
      <input type="hidden" name="active" value="${svc.active ? '0' : '1'}">
      <button class="tog${svc.active ? ' on' : ''}" type="submit" aria-label="${svc.active ? 'إيقاف' : 'تفعيل'} ${e(svc.name)}"></button>
    </form></td>
  </tr>`).join('');

  const teamRows = team.map((person) => `<div class="att-row">
    <span class="ava">${e((person.name || '؟').replace('د. ', '').charAt(0))}</span>
    <div class="att-tx"><b>${e(person.name)}</b><span>${e([person.specialty, person.hoursLabel].filter(Boolean).join(' · '))}</span></div>
    ${person.phone ? `<span class="code" style="margin-inline-start:auto">${e(person.phone)}</span>` : ''}
  </div>`).join('');

  const hoursForm = `<form method="post" action="/businesses/${id}/hours">
    ${week.map((day) => `<div class="day-row">
      <span class="dn">${e(day.label)}</span>
      <label class="tog-wrap"><input type="checkbox" name="open_${day.weekday}" value="1"${day.isOpen ? ' checked' : ''} hidden>
        <span class="tog${day.isOpen ? ' on' : ''}" aria-hidden="true"></span></label>
      <div class="rng">
        <label class="in time"><input name="start_${day.weekday}" value="${e(day.start)}" inputmode="numeric" aria-label="فتح ${e(day.label)}"></label>
        <i>إلى</i>
        <label class="in time"><input name="end_${day.weekday}" value="${e(day.end)}" inputmode="numeric" aria-label="إغلاق ${e(day.label)}"></label>
      </div>
    </div>`).join('')}
    <div class="banner warn" style="margin-top:10px"><div><b>قاعدة المراجعة:</b> أي تعديل يقع خلال 30 دقيقة من موعد الفتح لا يُطبَّق مباشرة — يتحول إلى طلب مراجعة للمالك لأن البوت يبدأ يَعِد بالمواعيد فورًا.</div></div>
    <button class="btn btn-primary" type="submit" style="margin-top:10px">حفظ ساعات العمل</button>
  </form>`;

  const todayRows = todayBookings.map((b) => `<tr>
    <td class="num">${e(formatTimeAr(b.start_at.slice(11, 16)))}</td>
    <td>${e(b.patient_name)}</td>
    <td>${e(b.service_name)}</td>
    <td>${e(b.doctor_name)}</td>
    <td>${b.status === 'confirmed' ? '<span class="chip ok"><span class="d"></span>مؤكد</span>' : b.status === 'pending' ? '<span class="chip warn"><span class="d"></span>معلّق</span>' : '<span class="chip dgr"><span class="d"></span>ملغى</span>'}</td>
  </tr>`).join('');

  const body = `${flash(req)}
  <div class="crumbs"><a href="/businesses">المنشآت</a><span>‹</span><b>${e(biz.name)}</b></div>
  <div class="row2 side-340">
    <div class="stackcol">
      ${branchCard}
      <section class="card">
        <div class="card-h"><h3>الخدمات والأسعار</h3><span class="sub">${e(String(services.length))} خدمات · تظهر للبوت والعميل</span>
          <div class="r"><a class="btn btn-sm btn-ghost" href="/businesses/${id}/services/new">＋ إضافة خدمة</a></div></div>
        <div class="fill-body">
          ${services.length ? `<table class="tbl"><thead><tr><th>الخدمة</th><th>المدة</th><th>السعر</th><th>مفعّلة</th></tr></thead><tbody data-stagger>${serviceRows}</tbody></table>`
            : '<div class="empty"><b>ما فيه خدمات بعد</b><p>أضف أول خدمة ليبدأ البوت يعرضها ويحجزها.</p></div>'}
        </div>
      </section>
      <section class="card">
        <div class="card-h"><h3>الفريق</h3><span class="sub">${e(String(team.length))} أشخاص</span></div>
        <div class="card-b tight">${teamRows || '<div class="empty"><b>ما فيه فريق مسجّل</b><p>أضف الأطباء وموظفي الاستقبال حتى يعرف البوت من يحوّل إليه.</p></div>'}</div>
      </section>
      <section class="card">
        <div class="card-h"><h3>حجوزات اليوم</h3><span class="sub">${e(formatDateAr(today))}</span>
          <div class="r"><a class="btn btn-sm btn-ghost" href="/bookings/day?clinic=${id}&date=${e(today)}">عرض اليوم</a></div></div>
        <div class="fill-body">
          ${todayRows ? `<table class="tbl"><thead><tr><th>الوقت</th><th>المريض</th><th>الخدمة</th><th>الطبيب</th><th>الحالة</th></tr></thead><tbody data-stagger>${todayRows}</tbody></table>`
            : '<div class="empty"><b>لا حجوزات اليوم</b><p>أول حجز يظهر هنا فورًا، من البوت أو من الاستقبال.</p></div>'}
        </div>
      </section>
    </div>
    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>ساعات العمل</h3><span class="sub">${e(biz.timezone || 'Asia/Riyadh')}</span></div>
        <div class="card-b">${hoursForm}</div>
      </section>
      <section class="card">
        <div class="card-h"><h3>حالة الحساب</h3></div>
        <div class="card-b tight">
          <div class="kvl"><span>الرقم التسلسلي</span><b class="code">${e(biz.serial)}</b></div>
          <div class="kvl"><span>الخطة</span><b>${e((plans.PLAN_MAP[sub && sub.plan_key] || plans.PLANS[0]).name)}</b></div>
          <div class="kvl"><span>الحالة</span><b>${e(STATUS_LABEL[status])}</b></div>
          <div class="kvl"><span>قناة واتساب</span><b style="color:${channel && channel.status === 'connected' ? 'var(--ok)' : 'var(--danger)'}">${channel && channel.status === 'connected' ? 'متصلة' : 'غير متصلة'}</b></div>
          <div class="kvl"><span>طلبات مراجعة</span><b>${e(String(reviews.length))}</b></div>
          <div class="kvl"><span>تحويلات معلّقة</span><b>${e(String(pending.length))}</b></div>
        </div>
      </section>
      <section class="card">
        <div class="card-h"><h3>الدخول</h3><span class="sub">${withPass}/${team.length || 0} بكلمة سر</span></div>
        <div class="card-b tight">
          <div class="kvl"><span>طريقة الدخول</span><b>${biz.password_required ? 'رقم العيادة + كلمة سر' : 'رقم العيادة + رقم الجوال'}</b></div>
          <div class="kvl"><span>آخر تحديث لكلمة سر</span><b>${e(lastPasswordSet ? whenAr(lastPasswordSet) : 'ما فيه')}</b></div>
        </div>
        <div class="card-b">
          ${biz.password_required ? '' : `<form method="post" action="/businesses/${id}/access/require"><button class="btn btn-sm" type="submit">اطلب كلمة سر من العيادة</button></form>`}
          ${withPass ? `<form method="post" action="/businesses/${id}/access/reset" style="margin-top:8px"><button class="btn btn-sm btn-ghost" type="submit">صفّر كلمة السر</button></form>` : ''}
        </div>
        <div class="card-f">رقم العيادة ورقم الجوال معروفين لأي حد شاف إعلان العيادة، فما ينفعوش يكونوا مفتاح لوحدهم. لما تطلب كلمة سر، العيادة تحددها مرة واحدة من صفحة الدخول، وما تدخلش غير بيها بعد كده.</div>
      </section>
      ${reviews.length ? `<section class="card">
        <div class="card-h"><h3>بانتظار قرارك</h3><span class="chip warn">${e(String(reviews.length))}</span></div>
        <div class="card-b tight">${reviews.slice(0, 3).map((r) => `<div class="att-row"><div class="att-tx"><b>${e(r.title)}</b><span>${e(r.summary || '')}</span></div><a class="btn btn-sm" href="/review?open=${r.id}">مراجعة</a></div>`).join('')}</div>
      </section>` : ''}
    </div>
  </div>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: biz.name,
    subtitle: `${VERTICAL_LABEL[biz.vertical] || biz.vertical || ''} · ${biz.city || 'بلا مدينة'} · ${biz.serial}${biz.parent_id ? ' · فرع من ' + ((db.prepare('SELECT name FROM businesses WHERE id = ?').get(biz.parent_id) || {}).name || '') : ''}`,
    active: 'businesses',
    nav: ownerNav('businesses'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body,
  }));
});

// Moving a clinic off the serial-and-phone door, and resetting a forgotten
// password. A reset clears the hashes and asks for a new one; it never invents
// a password for someone else to know.
router.post('/:id/access/require', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  db.prepare('UPDATE businesses SET password_required = 1 WHERE id = ?').run(id);
  db.prepare('INSERT INTO channel_events (business_id, kind, detail) VALUES (?, ?, ?)').run(id, 'password_required', 'the platform owner asked the clinic to set a password');
  res.redirect(`/businesses/${id}?ok=` + encodeURIComponent('تم: العيادة هتحدد كلمة سر قبل أي شغل تاني.'));
});

router.post('/:id/access/reset', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  db.prepare('UPDATE staff_contacts SET password_hash = NULL, password_set_at = NULL WHERE business_id = ?').run(id);
  db.prepare('UPDATE businesses SET password_required = 1 WHERE id = ?').run(id);
  db.prepare('INSERT INTO channel_events (business_id, kind, detail) VALUES (?, ?, ?)').run(id, 'password_reset', 'the platform owner reset the clinic password');
  res.redirect(`/businesses/${id}?ok=` + encodeURIComponent('تم: كلمة السر اتفصلت. العيادة تحدد واحدة جديدة بالرقم التسلسلي ورقم الجوال.'));
});

router.post('/:id/branches/mode', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const biz = platform.getBusiness(db, id);
  if (!biz) return res.redirect('/businesses?err=' + encodeURIComponent('ما فيه منشأة بهذا الرقم.'));
  const out = branches.setMode(db, id, req.body.mode);
  if (!out.ok) return res.redirect(`/businesses/${id}?err=` + encodeURIComponent('ما قدرنا نحفظ الطريقة.'));
  const said = out.mode === 'one_number'
    ? 'تم: رقم واحد، والبوت بيسأل أي فرع قبل الخدمة.'
    : 'تم: كل فرع برقمه وصفحته.';
  return res.redirect(`/businesses/${id}?ok=` + encodeURIComponent(said));
});

/* -------------------------------- branches ------------------------------ */

// A branch is the same clinic in another place. It starts as a copy of the
// services, doctors and hours here, then lives its own life.
router.post('/:id/branches', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const biz = platform.getBusiness(db, id);
  if (!biz) return res.redirect('/businesses?err=' + encodeURIComponent('ما فيه منشأة بهذا الرقم.'));
  const out = branches.create(db, id, {
    name: req.body.name, city: req.body.city, address: req.body.address, phone: req.body.phone,
  });
  if (!out.ok) {
    const why = out.error === 'no_name' ? 'اكتب اسم الفرع أول.' : 'ما قدرنا ننشئ الفرع.';
    return res.redirect(`/businesses/${id}?err=` + encodeURIComponent(why));
  }
  return res.redirect(`/businesses/${out.id}?ok=` + encodeURIComponent('تم إنشاء الفرع، ومنسوخ له الخدمات والأطباء وساعات العمل.'));
});

/* ------------------------------- mutations ------------------------------ */

router.post('/:id/services/:serviceId', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const serviceId = Number(req.params.serviceId);
  const active = String(req.body.active) === '1' ? 1 : 0;
  db.prepare('UPDATE services SET active = ? WHERE id = ? AND business_id = ?').run(active, serviceId, id);
  res.redirect('/businesses/' + id + '?ok=' + encodeURIComponent(active ? 'تم تفعيل الخدمة.' : 'تم إيقاف الخدمة.'));
});

router.get('/:id/services/new', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const biz = platform.getBusiness(db, id);
  if (!biz) return res.redirect('/businesses');
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'خدمة جديدة',
    subtitle: biz.name,
    active: 'businesses',
    nav: ownerNav('businesses'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body: `${flash(req)}
    ${card({
      title: 'بيانات الخدمة',
      desc: 'تظهر للبوت في المحادثة وللمريض في البوابة.',
      body: `<form method="post" action="/businesses/${id}/services">
        <div class="grid grid-2">
          ${field('اسم الخدمة', input('name', '', { placeholder: 'تنظيف وتلميع', required: true }))}
          ${field(T('السعر (ريال)', 'Price (SAR)'), input('price', '', { type: 'number', min: 0, step: '1' }))}
          ${field('المدة (دقيقة)', input('duration_minutes', '30', { type: 'number', min: 5, step: 5 }))}
          ${field('وصف قصير', input('description', ''))}
        </div>
        <div class="btn-row" style="margin-top:12px">
          <button class="btn btn-primary" type="submit">حفظ الخدمة</button>
          <a class="btn btn-ghost" href="/businesses/${id}">إلغاء</a>
        </div>
      </form>`,
    })}`,
  }));
});

router.post('/:id/services', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const name = String(req.body.name || '').trim();
  if (!name) return res.redirect('/businesses/' + id + '/services/new?err=' + encodeURIComponent('اسم الخدمة مطلوب.'));
  const max = db.prepare('SELECT COALESCE(MAX(sort), 0) s FROM services WHERE business_id = ?').get(id).s;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes, description, sort) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, name, Number(req.body.price) || 0, Math.max(5, Number(req.body.duration_minutes) || 30), String(req.body.description || ''), max + 1);
  res.redirect('/businesses/' + id + '?ok=' + encodeURIComponent('تمت إضافة الخدمة.'));
});

router.post('/:id/hours', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  if (!platform.getBusiness(db, id)) return res.redirect('/businesses');
  const result = saveHours(db, id, req.body, 'مالك المنصة');
  const message = result.applied
    ? 'تم حفظ ساعات العمل.'
    : 'التعديل يقع خلال 30 دقيقة من موعد الفتح، فتحوّل إلى طلب مراجعة بدل التطبيق المباشر.';
  res.redirect('/businesses/' + id + '?' + (result.applied ? 'ok=' : 'err=') + encodeURIComponent(message));
});

module.exports = router;
