'use strict';
// /serials — the activation codes. The owner mints a serial for a clinic, hands
// it over, and the clinic redeems it at /activate. The redemption is what
// creates the clinic account, and that account is tied to this serial for life.
//
// A serial is single-use: it moves from unused to redeemed in the same
// transaction that creates the business, so a second attempt is refused.

const express = require('express');
const crypto = require('crypto');
const { getDb } = require('../store');
const { e, shell, flash, card, field, input, select, textarea } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const plans = require('../lib/plans');

const router = express.Router();

function requireOwner(req, res, next) {
  const scope = staff.effectiveScope(getDb(), req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.isAdmin) return res.redirect('/dashboard');
  next();
}
router.use(requireOwner);

// BS-XXXXXX, digits only after the prefix so it can be read over the phone.
function makeSerial(db) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = 'BS-' + String(crypto.randomInt(100000, 999999));
    if (!db.prepare('SELECT 1 FROM serials WHERE serial = ?').get(value)
      && !db.prepare('SELECT 1 FROM businesses WHERE serial = ?').get(value)) {
      return value;
    }
  }
  throw new Error('تعذّر توليد سيريال غير مستخدم.');
}

router.get('/', (req, res) => {
  const db = getDb();
  const status = ['all', 'unused', 'redeemed', 'revoked'].includes(String(req.query.status)) ? String(req.query.status) : 'all';
  const rows = db.prepare(
    `SELECT s.*, b.name AS business_name
       FROM serials s LEFT JOIN businesses b ON b.id = s.business_id
      ${status === 'all' ? '' : 'WHERE s.status = ?'}
      ORDER BY s.created_at DESC, s.serial DESC`
  ).all(...(status === 'all' ? [] : [status]));
  const counts = db.prepare('SELECT status, COUNT(*) c FROM serials GROUP BY status').all()
    .reduce((acc, row) => Object.assign(acc, { [row.status]: row.c }), {});
  const total = db.prepare('SELECT COUNT(*) c FROM serials').get().c;

  const table = rows.map((row) => `<tr>
    <td><span class="code">${e(row.serial)}</span></td>
    <td>${e((plans.PLAN_MAP[row.plan_key] || plans.PLANS[0]).name)}</td>
    <td>${row.status === 'unused' ? '<span class="chip acc"><span class="d"></span>غير مستخدم</span>'
      : row.status === 'redeemed' ? '<span class="chip ok"><span class="d"></span>مُفعّل</span>'
        : '<span class="chip neu"><span class="d"></span>ملغى</span>'}</td>
    <td>${row.business_name ? `<a class="row-link" href="/businesses/${row.business_id}">${e(row.business_name)}</a>` : '<span class="muted">—</span>'}</td>
    <td>${e(row.contact_name || '—')}</td>
    <td>${row.contact_phone ? `<span class="code">${e(row.contact_phone)}</span>` : '—'}</td>
    <td>${e(row.note || '—')}</td>
    <td style="color:var(--muted);font-size:11.5px">${e(staff.agoLabel(row.created_at))}</td>
    <td>${row.redeemed_at ? e(staff.agoLabel(row.redeemed_at)) : '—'}</td>
    <td>${row.status === 'unused' ? `<form method="post" action="/serials/${e(row.serial)}/revoke"><button class="btn btn-sm btn-ghost" type="submit">إلغاء</button></form>` : ''}</td>
  </tr>`).join('');

  const body = `<div class="row2 side-340" style="flex:1;min-height:0">
    <section class="card fill">
      <div class="tabs inset">
        <a class="tab${status === 'all' ? ' is-active' : ''}" href="/serials">الكل<span class="tab-count">${e(String(total))}</span></a>
        <a class="tab${status === 'unused' ? ' is-active' : ''}" href="/serials?status=unused">غير مستخدمة<span class="tab-count">${e(String(counts.unused || 0))}</span></a>
        <a class="tab${status === 'redeemed' ? ' is-active' : ''}" href="/serials?status=redeemed">مُفعّلة<span class="tab-count">${e(String(counts.redeemed || 0))}</span></a>
      </div>
      <div class="fill-body">
        ${rows.length ? `<table class="tbl"><thead><tr><th>السيريال</th><th>الخطة</th><th>الحالة</th><th>المنشأة</th><th>المسؤول</th><th>الجوال</th><th>ملاحظة</th><th>أُنشئ</th><th>فُعّل</th><th></th></tr></thead><tbody data-stagger>${table}</tbody></table>`
          : '<div class="empty fill"><span class="eic">＋</span><b>لا سيريالات بعد</b><p>ولّد أول سيريال من النموذج المجاور، وسلّمه للعيادة لتفعيل حسابها.</p></div>'}
      </div>
    </section>
    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>توليد سيريال</h3></div>
        <div class="card-b">
          <form method="post" action="/serials">
            <div class="fld"><label>الخطة</label>
              <div class="in"><select name="plan_key">
                ${plans.PLANS.map((plan) => `<option value="${e(plan.key)}"${plan.key === 'starter' ? ' selected' : ''}>${e(plan.name)} · ${e(String(plan.price))} ر.س</option>`).join('')}
              </select></div></div>
            <div class="fld"><label>الكمية</label>
              <div class="in"><input name="count" type="number" min="1" max="20" value="1"></div>
              <span class="hint">حتى ٢٠ سيريال في المرة الواحدة.</span></div>
            <div class="fld"><label>ملاحظة داخلية</label>
              <div class="in"><input name="note" placeholder="معرض الرياض، عميل سابق…"></div></div>
            <button class="btn btn-primary" type="submit" style="margin-top:10px">توليد</button>
          </form>
          <div class="banner info" style="margin-top:10px"><span>ℹ</span><div>العميل يفعّل حسابه من <span class="code">/activate</span> بالرقم التسلسلي ورقم واتساب العيادة. السيريال يُستخدم مرة واحدة فقط.</div></div>
        </div>
      </section>
      <section class="card fill">
        <div class="card-h"><h3>كيف يعمل التفعيل</h3></div>
        <div class="card-b">
          <div class="stepper" style="flex-direction:column;align-items:stretch;gap:10px">
            <div class="stp done"><i>1</i>تولّد السيريال هنا</div>
            <div class="stp done"><i>2</i>العميل يدخل السيريال ورقم الواتساب والبريد</div>
            <div class="stp done"><i>3</i>يُنشأ الحساب مربوطاً بالسيريال، ويسجّل الدخول فوراً</div>
          </div>
          <div class="kvl" style="margin-top:12px"><span>غير مستخدمة</span><b>${e(String(counts.unused || 0))}</b></div>
          <div class="kvl"><span>مُفعّلة</span><b>${e(String(counts.redeemed || 0))}</b></div>
          <div class="kvl"><span>ملغاة</span><b>${e(String(counts.revoked || 0))}</b></div>
        </div>
      </section>
    </div>
  </div>`;

  res.send(shell({
    title: 'السيريالات',
    subtitle: `${counts.unused || 0} جاهزة للتسليم · ${counts.redeemed || 0} مفعّلة`,
    active: 'serials',
    nav: ownerNav('serials'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body: flash(req) + body,
  }));
});

router.post('/', (req, res) => {
  const db = getDb();
  const planKey = plans.PLAN_MAP[req.body.plan_key] ? req.body.plan_key : 'starter';
  const count = Math.max(1, Math.min(20, Number(req.body.count) || 1));
  const note = String(req.body.note || '').trim();
  const made = [];
  const insert = db.prepare("INSERT INTO serials (serial, plan_key, note, status, created_by) VALUES (?, ?, ?, 'unused', 'مالك المنصة')");
  const run = db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const serial = makeSerial(db);
      insert.run(serial, planKey, note || null);
      made.push(serial);
    }
  });
  run();
  res.redirect('/serials?ok=' + encodeURIComponent('تم توليد ' + made.length + ': ' + made.join('، ')));
});

router.post('/:serial/revoke', (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT * FROM serials WHERE serial = ?').get(String(req.params.serial));
  if (!row) return res.redirect('/serials?err=' + encodeURIComponent('ما فيه سيريال بهذا الرقم.'));
  if (row.status !== 'unused') return res.redirect('/serials?err=' + encodeURIComponent('لا يمكن إلغاء سيريال مستخدم.'));
  db.prepare("UPDATE serials SET status = 'revoked' WHERE serial = ?").run(row.serial);
  res.redirect('/serials?ok=' + encodeURIComponent('تم إلغاء السيريال.'));
});

module.exports = router;
module.exports.makeSerial = makeSerial;
