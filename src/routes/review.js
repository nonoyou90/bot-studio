'use strict';
// /review — the owner's decision queue. Every change a clinic asks for that the
// platform has to sign off on lands here with its before and after, the impact
// in plain words, and one place to approve or refuse it.
//
// Approving applies the change to the clinic (hours, a service price, a new
// service, or opening the reply editor), records who decided and when, and
// leaves a note that the clinic sees.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, flash, card, field, input } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const platform = require('../lib/platform');
const { AR_WEEKDAYS, formatDateAr, formatTimeAr } = require('../lib/time');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

const TABS = [
  { key: 'pending', label: 'بانتظار' },
  { key: 'approved', label: 'تمت' },
  { key: 'rejected', label: 'مرفوضة' },
];
const KIND_LABEL = {
  hours: 'ساعات العمل',
  price: 'سعر خدمة',
  service: 'خدمة جديدة',
  customization: 'تخصيص الردود',
  doctor: 'بيانات طبيب',
};

// The change, applied for real. Each branch touches the same rows the clinic's
// own screen writes, so approving here and saving there end in one state.
function applyRequest(db, request) {
  let payload = {};
  try { payload = JSON.parse(request.payload || '{}'); } catch (err) { payload = {}; }

  if (request.kind === 'hours') {
    const upsert = db.prepare(
      `INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(business_id, weekday) DO UPDATE SET is_open = excluded.is_open,
         start_time = excluded.start_time, end_time = excluded.end_time`
    );
    // A single day, when the request was written one day at a time.
    const weekday = Number(payload.weekday);
    if (Number.isInteger(weekday) && weekday >= 0 && weekday <= 6) {
      upsert.run(request.business_id, weekday, payload.is_open ? 1 : 0, String(payload.start_time || '09:00'), String(payload.end_time || '21:00'));
      return { ok: true, applied: 'تم تحديث ساعات ' + AR_WEEKDAYS[weekday] + '.' };
    }
    // Or the whole week, which is the shape the hours editor submits: the
    // clinic sent one week of hours, so approving applies that week.
    if (payload.start_0 !== undefined || payload.open_0 !== undefined) {
      const applyWeek = db.transaction(() => {
        for (let day = 0; day < 7; day++) {
          upsert.run(
            request.business_id, day,
            payload['open_' + day] === '1' || payload['open_' + day] === 1 ? 1 : 0,
            String(payload['start_' + day] || '09:00'),
            String(payload['end_' + day] || '21:00')
          );
        }
      });
      applyWeek();
      return { ok: true, applied: 'تم تحديث ساعات الأسبوع كما طلبته المنشأة.' };
    }
    return { ok: false, error: 'الطلب لا يحمل ساعات صالحة.' };
  }

  if (request.kind === 'price') {
    const service = db.prepare('SELECT * FROM services WHERE business_id = ? AND name = ?').get(request.business_id, String(payload.service_name || ''));
    if (!service) return { ok: false, error: 'الخدمة المطلوبة غير موجودة في هذه المنشأة.' };
    db.prepare('UPDATE services SET price = ? WHERE id = ?').run(Number(payload.price) || 0, service.id);
    return { ok: true, applied: 'تم تحديث سعر ' + service.name + '.' };
  }

  if (request.kind === 'service') {
    const name = String(payload.name || '').trim();
    if (!name) return { ok: false, error: 'الطلب لا يحمل اسم خدمة.' };
    const exists = db.prepare('SELECT 1 FROM services WHERE business_id = ? AND name = ?').get(request.business_id, name);
    if (exists) return { ok: false, error: 'هذه الخدمة موجودة بالفعل.' };
    const max = db.prepare('SELECT COALESCE(MAX(sort), 0) s FROM services WHERE business_id = ?').get(request.business_id).s;
    db.prepare('INSERT INTO services (business_id, name, price, duration_minutes, sort) VALUES (?, ?, ?, ?, ?)')
      .run(request.business_id, name, Number(payload.price) || 0, Math.max(5, Number(payload.duration_minutes) || 30), max + 1);
    return { ok: true, applied: 'تمت إضافة الخدمة ' + name + '.' };
  }

  if (request.kind === 'customization') {
    db.prepare('UPDATE businesses SET customization_open = ? WHERE id = ?').run(payload.customization_open ? 1 : 0, request.business_id);
    return { ok: true, applied: payload.customization_open ? 'تم فتح محرر الردود للعميل.' : 'تم إغلاق محرر الردود.' };
  }

  if (request.kind === 'doctor') {
    const before = String(payload.before || request.before_text || '');
    const after = String(payload.after || request.after_text || '');
    const doctor = db.prepare('SELECT * FROM doctors WHERE business_id = ? AND name = ?').get(request.business_id, before);
    if (!doctor) return { ok: false, error: 'الطبيب غير موجود بهذا الاسم.' };
    db.prepare('UPDATE doctors SET name = ? WHERE id = ?').run(after, doctor.id);
    return { ok: true, applied: 'تم تحديث اسم الطبيب.' };
  }

  return { ok: false, error: 'نوع الطلب غير معروف، فلم يُطبَّق شيء.' };
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.isAdmin) return res.redirect('/dashboard');

  const tab = TABS.some((t) => t.key === req.query.tab) ? req.query.tab : 'pending';
  const model = platform.reviewQueue(db, { status: tab });
  const openId = req.query.open ? Number(req.query.open) : (model.rows[0] && model.rows[0].id);
  const current = model.rows.find((row) => row.id === openId) || model.rows[0] || null;

  const rows = model.rows.map((row) => `<a class="tkt${current && current.id === row.id ? ' on' : ''}" href="/review?tab=${e(tab)}&open=${row.id}">
    <div class="prio" style="background:${row.priority === 'high' ? 'var(--danger)' : 'var(--warn)'}"></div>
    <div style="min-width:0;flex:1">
      <b>${e(row.title)}</b>
      <span>${e(row.summary || '')}</span>
      <span style="margin-top:2px">${e(row.requested_by || '')} · ${e(staff.agoLabel(row.created_at))}</span>
    </div>
    <span class="chip ${row.priority === 'high' ? 'dgr' : 'warn'}">${row.priority === 'high' ? 'عالي' : 'عادي'}</span>
  </a>`).join('');

  let detail = '<div class="empty fill"><b>لا طلبات في هذا التبويب</b><p>كل ما يصل من المنشآت يظهر هنا، مع الفرق بين الحالي والمطلوب.</p></div>';

  if (current) {
    const decided = current.status !== 'pending';
    const payload = (() => { try { return JSON.parse(current.payload || '{}'); } catch (err) { return {}; } })();
    const kindLabel = KIND_LABEL[current.kind] || current.kind;
    const target = current.kind === 'hours' && Number.isInteger(payload.weekday)
      ? `${AR_WEEKDAYS[payload.weekday]} · ${formatTimeAr(String(payload.start_time || ''))} – ${formatTimeAr(String(payload.end_time || ''))}`
      : (current.after_text || '');

    detail = `<section class="card fill">
      <div class="card-h">
        <h3>${e(current.title)}</h3>
        <span class="chip ${decided ? (current.status === 'approved' ? 'ok' : 'dgr') : 'warn'}">${decided ? (current.status === 'approved' ? 'تمت الموافقة' : 'مرفوض') : 'بانتظار المراجعة'}</span>
        <span class="code">${e(kindLabel)}</span>
        ${decided ? '' : `<div class="r">
          <form method="post" action="/review/${current.id}/reject"><button class="btn btn-sm btn-danger" type="submit">رفض</button></form>
          <form method="post" action="/review/${current.id}/approve"><button class="btn btn-sm btn-primary" type="submit">موافقة وتطبيق</button></form>
        </div>`}
      </div>
      <div class="card-b" style="gap:12px;overflow:auto">
        <div style="display:flex;gap:10px;align-items:center;font-size:11.8px;color:var(--muted);flex-wrap:wrap">
          <span>${e(current.business_name)}</span>
          ${current.business_city ? `<span>·</span><span>${e(current.business_city)}</span>` : ''}
          <span class="code">${e(current.business_serial)}</span>
          <span>·</span><span>طلب من ${e(current.requested_by || 'غير معروف')}</span>
          <a class="btn btn-sm btn-ghost" href="/businesses/${current.business_id}" style="margin-inline-start:auto">فتح المنشأة</a>
        </div>

        <div class="panel-t">التغيير المطلوب</div>
        <div class="diff">
          <div class="old"><small>الحالي</small>${e(current.before_text || '—')}</div>
          <div class="new"><small>المطلوب</small>${e(target || current.after_text || '—')}</div>
        </div>

        <div class="banner ${current.priority === 'high' ? 'warn' : 'info'}">
          <div><b>أثر التغيير:</b> ${e(current.impact || 'يُطبَّق على المنشأة فور الموافقة.')}</div></div>

        ${decided ? `<div class="banner ok"><div><b>القرار:</b> ${e(current.status === 'approved' ? 'موافقة' : 'رفض')} بواسطة ${e(current.decided_by || 'مالك المنصة')} · ${e(staff.agoLabel(current.decided_at))}</div></div>
          ${current.note ? `<div class="panel-t">ملاحظة للعميل</div><div class="in" style="height:auto;padding:10px 12px;align-items:flex-start">${e(current.note)}</div>` : ''}`
          : `<form method="post" action="/review/${current.id}/approve">
              <div class="fld"><label>ملاحظة للعميل (تظهر في إشعار الموافقة)</label>
                <div class="in" style="height:auto;padding:8px 11px"><input name="note" placeholder="تم اعتماد التعديل، وسيحدّث البوت ردوده تلقائيًا."></div>
                <span class="hint">اتركها فارغة لإرسال نص افتراضي يوضح ما تغيّر.</span></div>
              <div style="display:flex;gap:8px;margin-top:10px">
                <button class="btn btn-primary" type="submit">موافقة وتطبيق</button>
              </div>
            </form>`}

        <div class="panel-t">تفاصيل الطلب</div>
        <div class="panel-list">
          <div class="panel-row"><b>النوع</b><span class="v">${e(KIND_LABEL[current.kind] || 'تعديل')}</span></div>
          <div class="panel-row"><b>الأولوية</b><span class="v">${current.priority === 'high' ? 'عالية · يمسّ اليوم' : 'عادية'}</span></div>
          <div class="panel-row"><b>وقت الطلب</b><span class="v">${e(formatDateAr(String(current.created_at || '').slice(0, 10)))} · ${e(formatTimeAr(String(current.created_at || '').slice(11, 16)))}</span></div>
          <div class="panel-row"><b>مقدّم الطلب</b><span class="v">${e(current.requested_by || '—')}</span></div>
          <div class="panel-row"><b>المنشأة</b><span class="v">${e(current.business_name)} · ${e(current.business_serial)}</span></div>
        </div>

        <div class="panel-t">ما يحدث عند الموافقة</div>
        <div class="panel-list">
          <div class="panel-row"><b>ساعات وبيانات العيادة</b><span class="v">تُحدَّث في قاعدة العيادة</span></div>
          <div class="panel-row"><b>ردود البوت</b><span class="v">ترد بالجديد من الرسالة التالية</span></div>
          <div class="panel-row"><b>سجل المنشأة</b><span class="v">تُسجَّل الموافقة فيه باسمك</span></div>
        </div>

        <div style="display:flex;gap:16px;font-size:11.5px;color:var(--muted);border-top:var(--hair) solid var(--line-soft);padding-top:10px;margin-top:auto">
          <span>أُرسل ${e(staff.agoLabel(current.created_at))}</span>
          <span>${e(KIND_LABEL[current.kind] || '')}</span>
          <span style="margin-inline-start:auto">يُسجَّل في سجل النشاط</span>
        </div>
      </div>
    </section>`;
  }

  const tabs = TABS.map((t) => `<a class="tab${t.key === tab ? ' is-active' : ''}" href="/review?tab=${t.key}">${e(t.label)}<span class="tab-count">${e(String(model.counts[t.key] || 0))}</span></a>`).join('');

  const body = `<div class="row2 side-360" style="flex:1;min-height:0">
    <section class="card fill">
      <div class="tabs inset">${tabs}</div>
      <div class="fill-body">${rows || '<div class="empty fill"><b>لا شيء هنا</b><p>طلبات المراجعة تظهر فور وصولها من المنشآت.</p></div>'}</div>
    </section>
    ${detail}
  </div>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'طلبات المراجعة',
    subtitle: `${model.counts.pending || 0} طلب بانتظار قرارك · تُطبَّق على المنشأة فور الموافقة`,
    active: 'review',
    nav: ownerNav('review'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    actions: '<a class="btn btn-sm btn-ghost" href="/review?tab=approved">سجل القرارات</a>',
    body: flash(req) + body,
  }));
});

function decide(req, res, approve) {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope || !scope.isAdmin) return res.redirect('/inbox/login');
  const id = Number(req.params.id);
  const request = db.prepare('SELECT * FROM review_requests WHERE id = ?').get(id);
  if (!request) return res.redirect('/review?err=' + encodeURIComponent('ما فيه طلب بهذا الرقم.'));
  if (request.status !== 'pending') return res.redirect('/review?err=' + encodeURIComponent('هذا الطلب تم البت فيه سابقًا.'));

  const note = String(req.body.note || '').trim();
  if (!approve) {
    db.prepare("UPDATE review_requests SET status = 'rejected', note = ?, decided_by = 'مالك المنصة', decided_at = datetime('now') WHERE id = ?")
      .run(note || 'تم رفض الطلب. تواصل معنا لمعرفة السبب.', id);
    return res.redirect('/review?ok=' + encodeURIComponent('تم رفض الطلب وإبلاغ المنشأة.'));
  }

  const result = applyRequest(db, request);
  if (!result.ok) return res.redirect('/review?open=' + id + '&err=' + encodeURIComponent(result.error));

  db.prepare("UPDATE review_requests SET status = 'approved', note = ?, decided_by = 'مالك المنصة', decided_at = datetime('now') WHERE id = ?")
    .run(note || result.applied, id);
  db.prepare("INSERT INTO channel_events (business_id, kind, detail) VALUES (?, 'review', ?)")
    .run(request.business_id, 'review #' + id + ' approved: ' + result.applied);
  res.redirect('/review?ok=' + encodeURIComponent(result.applied));
}

router.post('/:id/approve', (req, res) => decide(req, res, true));
router.post('/:id/reject', (req, res) => decide(req, res, false));

module.exports = router;
