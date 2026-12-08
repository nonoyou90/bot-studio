'use strict';
// /leads — the requests that came in from the public site.
//
// A lead is not a tenant. It is one row a visitor wrote on /start, and the only
// thing it is for is being called back. Nothing here creates a clinic.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, badge, table, flash } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

const STATUS = {
  new: { label: 'جديد', chip: 'warn' },
  contacted: { label: 'تم التواصل', chip: 'acc' },
  closed: { label: 'مغلق', chip: 'muted' },
};

function requireOwner(req, res, next) {
  const scope = staff.effectiveScope(getDb(), req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.isAdmin) return res.redirect('/dashboard');
  next();
}
router.use(requireOwner);

router.get('/', (req, res) => {
  const db = getDb();
  const state = String(req.query.status || 'all');
  const rows = db.prepare(
    `SELECT * FROM site_leads
      ${state !== 'all' ? 'WHERE status = ?' : ''}
      ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'contacted' THEN 1 ELSE 2 END, id DESC`
  ).all(...(state !== 'all' ? [state] : []));

  const counts = db.prepare("SELECT status, COUNT(*) c FROM site_leads GROUP BY status").all()
    .reduce((out, row) => Object.assign(out, { [row.status]: row.c }), {});
  const total = rows.length;

  const body = table(
    ['الوقت', 'العيادة', 'المدينة', 'الجوال', 'اللي يحتاجه', 'الحالة', ''],
    rows.map((row) => {
      const chip = STATUS[row.status] || STATUS.new;
      const next = row.status === 'new' ? 'contacted' : row.status === 'contacted' ? 'closed' : 'new';
      const nextLabel = next === 'contacted' ? 'تم التواصل' : next === 'closed' ? 'أغلقه' : 'أرجعه جديد';
      return `<tr>
        <td><span class="mono">${e(String(row.created_at || '').slice(0, 16))}</span></td>
        <td><b>${e(row.business_name)}</b></td>
        <td>${e(row.city || '—')}</td>
        <td><span class="mono" dir="ltr">${e(row.phone)}</span></td>
        <td><div class="muted" style="max-width:42ch;white-space:normal">${e(row.need || '—')}</div></td>
        <td>${badge(chip.label, chip.chip)}</td>
        <td><form method="post" action="/leads/${row.id}/status"><input type="hidden" name="status" value="${e(next)}">
          <button class="btn btn-sm btn-ghost" type="submit">${e(nextLabel)}</button></form></td>
      </tr>`;
    }),
    'ما فيه طلبات من الموقع بعد. النموذج على /start.'
  );

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'طلبات الموقع',
    subtitle: `${total} طلب · ${counts.new || 0} جديد`,
    active: 'leads',
    nav: ownerNav('leads'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body: flash(req) + body,
  }));
});

router.post('/:id/status', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const state = String((req.body && req.body.status) || '');
  if (STATUS[state]) db.prepare('UPDATE site_leads SET status = ? WHERE id = ?').run(state, id);
  res.redirect('/leads');
});

module.exports = router;
