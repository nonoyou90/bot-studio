'use strict';
// /automations — post-chat automations per clinic: a follow-up after the
// conversation closes, a review request after the visit, an appointment
// reminder, and a win-back. Each one has a toggle, a delay, an editable Arabic
// template, quiet hours, and a log of what actually went out.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, table, flash, stamp, whenAr } = require('../views/layout');
const staff = require('../lib/staff');
const automations = require('../lib/automations');
const pages = require('../lib/botpages');

const router = express.Router();
router.use(staff.requireStaff);

const STATUS = {
  sent: ['أُرسلت', 'ok'],
  failed: ['فشلت', 'danger'],
  pending: ['جاري', 'muted'],
};

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const list = automations.list(db, scope.businessId);
  const logs = automations.logRows(db, scope.businessId, 20);

  const cards = list.map((row) => card({
    title: row.label,
    desc: row.desc,
    actions: row.enabled ? badge('شغالة', 'ok') : badge('متوقفة', 'muted'),
    // The switch, the delay and the save button are one line: three small
    // controls that belong together, and the message below them is the only
    // thing on this card that needs the width.
    body: `<form method="post" action="${e(pages.link('/automations/' + row.kind, scope))}">
      <div class="auto-row">
        <label class="check auto-toggle"><input type="hidden" name="enabled" value="0"><input type="checkbox" name="enabled" value="1"${row.enabled ? ' checked' : ''}><span>شغّلها لهذي العيادة</span></label>
        <label class="field auto-delay"><span class="field-label">المدة (${e(row.unit)})</span>${input('delay_minutes', row.delay_minutes, { type: 'number', min: row.min, max: row.max })}<span class="field-hint">من ${e(String(row.min))} إلى ${e(String(row.max))}</span></label>
        <button class="btn btn-sm auto-save" type="submit">حفظ</button>
      </div>
      ${field('نص الرسالة', textarea('template', row.template, { rows: 3 }), 'المتغيرات: {{name}} {{clinic}} {{date}} {{time}} {{service}} {{review_link}}')}
    </form>`,
  })).join('');

  const logRows = logs.map((row) => {
    const meta = automations.KIND_MAP[row.kind] || {};
    const state = STATUS[row.status] || ['—', 'muted'];
    return `<tr>
      <td class="mono">${e(whenAr(row.created_at))}</td>
      <td>${e(meta.label || row.kind || '')}</td>
      <td class="mono">${e(row.target || '')}</td>
      <td>${badge(state[0], state[1])}${row.error ? `<div class="muted">${e(row.error)}</div>` : ''}</td>
      <td>${e(String(row.body || '').slice(0, 90))}${String(row.body || '').length > 90 ? '…' : ''}</td>
    </tr>`;
  }).join('');

  res.send(shell({
    title: 'الأتمتة',
    subtitle: scope.business ? scope.business.name : '',
    active: 'automations',
    nav: pages.nav(scope, 'automations'),
    tabs: pages.agentTabs(scope, 'automations'),
    userName: scope.name,
    body: `${flash(req)}
    ${pages.switcher(scope, '/automations')}
    ${card({
      title: 'ساعات الهدوء والتقييم',
      desc: 'ما نرسل أي أتمتة داخل هذي الساعات. ورابط التقييم ينحط في رسالة طلب التقييم.',
      body: `<form method="post" action="${e(pages.link('/automations/settings', scope))}">
        <div class="form-grid">
          ${field('الهدوء يبدأ', input('quiet_start', biz.quiet_start || '22:00', { placeholder: '22:00' }))}
          ${field('الهدوء ينتهي', input('quiet_end', biz.quiet_end || '07:00', { placeholder: '07:00' }))}
          ${field('رابط التقييم', input('review_link', biz.review_link || '', { placeholder: 'https://g.page/r/.../review' }))}
        </div>
        <button class="btn btn-sm" type="submit">حفظ</button>
      </form>`,
    })}
    ${cards}
    ${card({
      title: 'سجل الإرسال',
      desc: 'كل رسالة أرسلتها الأتمتة، ومتى، وعلى أي رقم، ونتيجتها',
      actions: `<form method="post" action="${e(pages.link('/automations/run', scope))}">
        <button class="btn btn-sm btn-ghost" type="submit">تشغيل الفحص الآن</button></form>`,
      body: table(['الوقت', 'الأتمتة', 'الرقم', 'الحالة', 'النص'], [logRows], 'ما أرسلنا شي بعد. شغّل الفحص الآن بعد ما تفعّل أتمتة.'),
    })}`,
  }));
});

router.post('/settings', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const clean = (value) => (/^\d{2}:\d{2}$/.test(String(value || '').trim()) ? String(value).trim() : null);
  db.prepare('UPDATE businesses SET quiet_start = ?, quiet_end = ?, review_link = ? WHERE id = ?').run(
    clean(req.body.quiet_start) || '22:00',
    clean(req.body.quiet_end) || '07:00',
    String(req.body.review_link || '').trim().slice(0, 300) || null,
    scope.businessId
  );
  res.redirect(pages.link('/automations', scope, { ok: 'تم حفظ ساعات الهدوء.' }));
});

router.post('/run', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const results = await automations.run(db, { businessId: scope.businessId });
  const sent = results.filter((r) => r.status === 'sent').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const quiet = results.filter((r) => r.status === 'skipped_quiet').length;
  const message = quiet && !sent && !failed
    ? 'الحين ساعات هدوء، ما أرسلنا شي.'
    : 'أُرسلت ' + sent + ' رسالة' + (failed ? '، فشلت ' + failed : '') + (quiet ? '، وساعات هدوء متجاهلة' : '');
  res.redirect(pages.link('/automations', scope, sent || failed ? { ok: message } : { err: message }));
});

router.post('/:kind', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const kind = String(req.params.kind || '');
  if (!automations.KIND_MAP[kind]) return res.redirect(pages.link('/automations', scope, { err: 'أتمتة غير معروفة.' }));
  const enabled = String(req.body.enabled || '') === '1' ? '1' : '';
  const saved = automations.save(db, scope.businessId, kind, {
    enabled, delay_minutes: req.body.delay_minutes, template: req.body.template,
  });
  res.redirect(pages.link('/automations', scope, { ok: saved ? 'تم حفظ ' + automations.KIND_MAP[kind].label : 'ما قدرنا نحفظ.' }));
});

module.exports = router;
