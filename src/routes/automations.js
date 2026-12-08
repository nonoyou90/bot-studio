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
const i18n = require('../lib/i18n');
const time = require('../lib/time');

// Sample data for the preview: the same shapes the real message gets, so the
// clinic sees the actual wording before saving instead of a template.
function sampleVars(biz) {
  const iso = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  return {
    name: 'منى',
    clinic: (biz && biz.name) || 'عيادتنا',
    doctor: 'د. سارة',
    service: 'تنظيف الأسنان',
    date: time.formatDateAr(iso),
    time: time.formatTimeAr('16:30'),
    review_link: (biz && biz.review_link) || 'https://g.page/r/.../review',
  };
}

// What this one automation actually did lately, on its own card. The shared
// table at the bottom is every kind mixed together; a clinic reading one
// reminder wants to know whether that reminder is working.
function historyFor(db, businessId, kind) {
  const rows = db.prepare(
    'SELECT * FROM automation_log WHERE business_id = ? AND kind = ? ORDER BY id DESC LIMIT 3'
  ).all(businessId, kind);
  if (!rows.length) return '<div class="auto-history muted">ما أرسلت شي بعد.</div>';
  const lines = rows.map((row) => {
    const state = STATUS[row.status] || ['—', 'muted'];
    const body = String(row.body || '').replace(/\s+/g, ' ').trim();
    return `<li><span class="mono">${e(whenAr(row.created_at))}</span> · <span class="mono" dir="ltr">${e(row.target || '')}</span> · ${badge(state[0], state[1])}${row.error ? ' <span class="muted">' + e(row.error) + '</span>' : ''}<div class="muted">${e(body.slice(0, 80))}${body.length > 80 ? '…' : ''}</div></li>`;
  }).join('');
  return `<div class="auto-history"><div class="field-label">آخر ما أرسلته</div><ul class="auto-history-list">${lines}</ul></div>`;
}

function previewBox(text) {
  return `<div class="auto-preview">
      <div class="field-label">المعاينة ببيانات تجريبية</div>
      <div class="auto-msg">${e(text)}</div>
      <div class="field-hint">هذا اللي يوصل المريض بالضبط. الأرقام والأسماء تتغيّر مع كل حجز.</div>
    </div>`;
}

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

  const sample = sampleVars(biz);
  const cards = list.map((row) => card({
    title: row.label,
    desc: row.desc,
    actions: row.enabled ? badge('شغالة', 'ok') : badge('متوقفة', 'muted'),
    // The switch, the delay and the save button are one line: three small
    // controls that belong together, and the message below them is the only
    // thing on this card that needs the width.
    body: `<form method="post" action="${e(pages.link('/automations/' + row.kind, scope))}">
      <div class="auto-row">
        <input type="hidden" name="kind" value="${e(row.kind)}">
        <label class="check auto-toggle"><input type="hidden" name="enabled" value="0"><input type="checkbox" name="enabled" value="1"${row.enabled ? ' checked' : ''}><span>شغّلها لهذي العيادة</span></label>
        ${row.leads
    ? `<label class="field auto-delay"><span class="field-label">التذكيرات قبل الموعد (دقيقة)</span>${input('lead_minutes', automations.leadsOf(row).join(', '), { placeholder: '1440, 120', dir: 'ltr' })}<span class="field-hint">اكتبها بالدقائق مفصولة بفاصلة، من ${e(String(row.min))} إلى ${e(String(row.max))}. كل واحد ينرسل مرة واحدة بس.</span></label>`
    : `<label class="field auto-delay"><span class="field-label">المدة (${e(row.unit)})</span>${input('delay_minutes', row.delay_minutes, { type: 'number', min: row.min, max: row.max })}<span class="field-hint">من ${e(String(row.min))} إلى ${e(String(row.max))}</span></label>`}
        <button class="btn btn-sm auto-save" type="submit">حفظ</button>
      </div>
      ${field('نص الرسالة', textarea('template', row.template, { rows: 4 }), 'المتغيرات: {{name}} {{clinic}} {{doctor}} {{date}} {{time}} {{service}} {{review_link}}')}
      ${previewBox(automations.render(row.template, sample))}
      ${historyFor(db, scope.businessId, row.kind)}
      <button class="btn btn-sm btn-ghost" type="submit" formaction="${e(pages.link('/automations/preview', scope))}">معاينة قبل الحفظ</button>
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
    lang: i18n.langOf(req),
    title: 'الأتمتة',
    subtitle: scope.business ? scope.business.name : '',
    active: 'automations',
    nav: pages.nav(scope, 'automations'),
    tabs: pages.agentTabs(scope, 'automations'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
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

// Preview the words that are typed but not saved yet.
router.post('/preview', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const kind = String(req.body.kind || '');
  const meta = automations.KIND_MAP[kind];
  if (!meta) return res.redirect(pages.link('/automations', scope, { err: 'أتمتة غير معروفة.' }));
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId) || {};
  const text = String(req.body.template || '').trim().slice(0, 900) || meta.template;
  const leads = meta.leads ? automations.leadsOf({ kind, lead_minutes: req.body.lead_minutes, delay_minutes: meta.delay }) : [];
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'معاينة: ' + meta.label,
    subtitle: 'ما انحفظ شي بعد',
    active: 'automations',
    nav: pages.nav(scope, 'automations'),
    tabs: pages.agentTabs(scope, 'automations'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: card({
      title: meta.label,
      desc: leads.length
        ? 'تنرسل قبل الموعد بـ' + leads.map((n) => (n % 60 === 0 ? n / 60 + ' ساعة' : n + ' دقيقة')).join(' و') + '، كل واحدة مرة واحدة.'
        : 'المدة: ' + meta.delay + ' ' + meta.unit,
      body: previewBox(automations.render(text, sampleVars(biz)))
        + `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/automations', scope))}">رجوع للتعديل</a>`,
    }),
  }));
});

router.post('/run', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const results = await automations.run(db, { businessId: scope.businessId });
  const sent = results.filter((r) => r.status === 'sent').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const quiet = results.filter((r) => r.status === 'skipped_quiet').length;
  const lang = i18n.langOf(req);
  const message = quiet && !sent && !failed
    ? (lang === 'en' ? 'It is quiet hours now, nothing was sent.' : 'الحين ساعات هدوء، ما أرسلنا شي.')
    : lang === 'en'
      ? 'Sent ' + sent + (sent === 1 ? ' message' : ' messages') + (failed ? ', and ' + failed + ' failed' : '') + (quiet ? ', quiet hours skipped' : '')
      : 'أُرسلت ' + sent + ' ' + i18n.arNoun(sent, 'message') + (failed ? '، وفشلت ' + failed + ' ' + i18n.arNoun(failed, 'message') : '') + (quiet ? '، وساعات هدوء متجاهلة' : '');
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
    enabled, delay_minutes: req.body.delay_minutes, lead_minutes: req.body.lead_minutes, template: req.body.template,
  }, scope.name);
  res.redirect(pages.link('/automations', scope, { ok: saved ? 'تم حفظ ' + automations.KIND_MAP[kind].label : 'ما قدرنا نحفظ.' }));
});

module.exports = router;
