'use strict';
// /automations — post-chat automations per clinic: a follow-up after the
// conversation closes, a review request after the visit, an appointment
// reminder, and a win-back. Each one has a toggle, a delay, an editable
// message template, quiet hours, and a log of what actually went out.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, table, flash, stamp, whenAr } = require('../views/layout');
const staff = require('../lib/staff');
const automations = require('../lib/automations');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');
const time = require('../lib/time');

// The labels here are the product's own words, so they are written in both
// languages. The message a patient receives is the clinic's text and stays
// exactly as it was typed, in whichever language the clinic writes.
function T(lang, ar, en) { return lang === 'en' ? en : ar; }

function labelOf(meta, lang) {
  return lang === 'en' ? (meta.label_en || meta.label) : meta.label;
}

function unitOf(meta, lang) {
  return lang === 'en' ? (meta.unit_en || meta.unit) : meta.unit;
}

function descOf(meta, lang) {
  return lang === 'en' ? (meta.desc_en || meta.desc) : meta.desc;
}

function when(lang, value) {
  return lang === 'en' ? i18n.whenEn(value) : whenAr(value);
}

const STATUS = {
  sent: ['أُرسلت', 'Sent', 'ok'],
  failed: ['فشلت', 'Failed', 'danger'],
  pending: ['جاري', 'In progress', 'muted'],
};

function statusOf(lang, status) {
  const row = STATUS[status] || ['—', '—', 'muted'];
  return [T(lang, row[0], row[1]), row[2]];
}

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
function historyFor(db, businessId, kind, lang) {
  const rows = db.prepare(
    'SELECT * FROM automation_log WHERE business_id = ? AND kind = ? ORDER BY id DESC LIMIT 3'
  ).all(businessId, kind);
  if (!rows.length) return `<div class="auto-history muted">${T(lang, 'ما أرسلت شي بعد.', 'It has not sent anything yet.')}</div>`;
  const lines = rows.map((row) => {
    const state = statusOf(lang, row.status);
    const body = String(row.body || '').replace(/\s+/g, ' ').trim();
    return `<li><span class="mono">${e(when(lang, row.created_at))}</span> · <span class="mono" dir="ltr">${e(row.target || '')}</span> · ${badge(state[0], state[1])}${row.error ? ' <span class="muted">' + e(row.error) + '</span>' : ''}<div class="muted">${e(body.slice(0, 80))}${body.length > 80 ? '…' : ''}</div></li>`;
  }).join('');
  return `<div class="auto-history"><div class="field-label">${T(lang, 'آخر ما أرسلته', 'What it sent last')}</div><ul class="auto-history-list">${lines}</ul></div>`;
}

function previewBox(text, lang) {
  return `<div class="auto-preview">
      <div class="field-label">${T(lang, 'المعاينة ببيانات تجريبية', 'Preview with sample data')}</div>
      <div class="auto-msg">${e(text)}</div>
      <div class="field-hint">${T(lang, 'هذا اللي يوصل المريض بالضبط. الأرقام والأسماء تتغيّر مع كل حجز.',
    'This is exactly what the patient gets. The numbers and names change with every booking.')}</div>
    </div>`;
}

const router = express.Router();
router.use(staff.requireStaff);

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);

  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const list = automations.list(db, scope.businessId);
  const logs = automations.logRows(db, scope.businessId, 20);

  const sample = sampleVars(biz);
  const cards = list.map((row) => card({
    title: labelOf(row, lang),
    desc: descOf(row, lang),
    actions: row.enabled ? badge(T(lang, 'شغالة', 'On'), 'ok') : badge(T(lang, 'متوقفة', 'Off'), 'muted'),
    // The switch, the delay and the save button are one line: three small
    // controls that belong together, and the message below them is the only
    // thing on this card that needs the width.
    body: `<form method="post" action="${e(pages.link('/automations/' + row.kind, scope))}">
      <div class="auto-row">
        <input type="hidden" name="kind" value="${e(row.kind)}">
        <label class="check auto-toggle"><input type="hidden" name="enabled" value="0"><input type="checkbox" name="enabled" value="1"${row.enabled ? ' checked' : ''}><span>${T(lang, 'شغّلها لهذي العيادة', 'Turn it on for this clinic')}</span></label>
        ${row.leads
    ? `<label class="field auto-delay"><span class="field-label">${T(lang, 'التذكيرات قبل الموعد (دقيقة)', 'Reminders before the appointment (minutes)')}</span>${input('lead_minutes', automations.leadsOf(row).join(', '), { placeholder: '1440, 120', dir: 'ltr' })}<span class="field-hint">${T(lang, 'اكتبها بالدقائق مفصولة بفاصلة، من ', 'Write them in minutes, comma separated, from ')}${e(String(row.min))}${T(lang, ' إلى ', ' to ')}${e(String(row.max))}. ${T(lang, 'كل واحد ينرسل مرة واحدة بس.', 'Each one is sent once.')}</span></label>`
    : `<label class="field auto-delay"><span class="field-label">${T(lang, 'المدة', 'Delay')} (${e(unitOf(row, lang))})</span>${input('delay_minutes', row.delay_minutes, { type: 'number', min: row.min, max: row.max })}<span class="field-hint">${T(lang, 'من ', 'From ')}${e(String(row.min))}${T(lang, ' إلى ', ' to ')}${e(String(row.max))}</span></label>`}
        <button class="btn btn-sm auto-save" type="submit">${T(lang, 'حفظ', 'Save')}</button>
      </div>
      ${field(T(lang, 'نص الرسالة', 'Message text'), textarea('template', row.template, { rows: 4 }), T(lang, 'المتغيرات: ', 'Variables: ') + '{{name}} {{clinic}} {{doctor}} {{date}} {{time}} {{service}} {{review_link}}')}
      ${previewBox(automations.render(row.template, sample), lang)}
      ${historyFor(db, scope.businessId, row.kind, lang)}
      <button class="btn btn-sm btn-ghost" type="submit" formaction="${e(pages.link('/automations/preview', scope))}">${T(lang, 'معاينة قبل الحفظ', 'Preview before saving')}</button>
    </form>`,
  })).join('');

  const logRows = logs.map((row) => {
    const meta = automations.KIND_MAP[row.kind] || {};
    const state = statusOf(lang, row.status);
    return `<tr>
      <td class="mono">${e(when(lang, row.created_at))}</td>
      <td>${e(meta.label ? labelOf(meta, lang) : (row.kind || ''))}</td>
      <td class="mono">${e(row.target || '')}</td>
      <td>${badge(state[0], state[1])}${row.error ? `<div class="muted">${e(row.error)}</div>` : ''}</td>
      <td>${e(String(row.body || '').slice(0, 90))}${String(row.body || '').length > 90 ? '…' : ''}</td>
    </tr>`;
  }).join('');

  res.send(shell({
    lang,
    title: T(lang, 'الأتمتة', 'Automations'),
    subtitle: scope.business ? scope.business.name : '',
    active: 'automations',
    nav: pages.nav(scope, 'automations'),
    tabs: pages.agentTabs(scope, 'automations'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/automations', lang)}
    ${card({
      title: T(lang, 'ساعات الهدوء والتقييم', 'Quiet hours and the review link'),
      desc: T(lang, 'ما نرسل أي أتمتة داخل هذي الساعات. ورابط التقييم ينحط في رسالة طلب التقييم.',
        'No automation goes out inside these hours. The review link goes into the review request message.'),
      body: `<form method="post" action="${e(pages.link('/automations/settings', scope))}">
        <div class="form-grid">
          ${field(T(lang, 'الهدوء يبدأ', 'Quiet hours start'), input('quiet_start', biz.quiet_start || '22:00', { placeholder: '22:00' }))}
          ${field(T(lang, 'الهدوء ينتهي', 'Quiet hours end'), input('quiet_end', biz.quiet_end || '07:00', { placeholder: '07:00' }))}
          ${field(T(lang, 'رابط التقييم', 'Review link'), input('review_link', biz.review_link || '', { placeholder: 'https://g.page/r/.../review' }))}
        </div>
        <button class="btn btn-sm" type="submit">${T(lang, 'حفظ', 'Save')}</button>
      </form>`,
    })}
    ${cards}
    ${card({
      title: T(lang, 'سجل الإرسال', 'Send log'),
      desc: T(lang, 'كل رسالة أرسلتها الأتمتة، ومتى، وعلى أي رقم، ونتيجتها',
        'Every message an automation sent, when, to which number, and how it ended'),
      actions: `<form method="post" action="${e(pages.link('/automations/run', scope))}">
        <button class="btn btn-sm btn-ghost" type="submit">${T(lang, 'تشغيل الفحص الآن', 'Run the check now')}</button></form>`,
      body: table([T(lang, 'الوقت', 'When'), T(lang, 'الأتمتة', 'Automation'), T(lang, 'الرقم', 'Number'),
        T(lang, 'الحالة', 'State'), T(lang, 'النص', 'Text')], [logRows],
      T(lang, 'ما أرسلنا شي بعد. شغّل الفحص الآن بعد ما تفعّل أتمتة.', 'Nothing sent yet. Run the check now once an automation is on.')),
    })}`,
  }));
});

router.post('/settings', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const clean = (value) => (/^\d{2}:\d{2}$/.test(String(value || '').trim()) ? String(value).trim() : null);
  db.prepare('UPDATE businesses SET quiet_start = ?, quiet_end = ?, review_link = ? WHERE id = ?').run(
    clean(req.body.quiet_start) || '22:00',
    clean(req.body.quiet_end) || '07:00',
    String(req.body.review_link || '').trim().slice(0, 300) || null,
    scope.businessId
  );
  res.redirect(pages.link('/automations', scope, { ok: T(lang, 'تم حفظ ساعات الهدوء.', 'Quiet hours saved.') }));
});

// Preview the words that are typed but not saved yet.
router.post('/preview', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const kind = String(req.body.kind || '');
  const meta = automations.KIND_MAP[kind];
  if (!meta) {
    return res.redirect(pages.link('/automations', scope, { err: T(lang, 'أتمتة غير معروفة.', 'Unknown automation.') }));
  }
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId) || {};
  const text = String(req.body.template || '').trim().slice(0, 900) || meta.template;
  const leads = meta.leads ? automations.leadsOf({ kind, lead_minutes: req.body.lead_minutes, delay_minutes: meta.delay }) : [];
  const leadWords = leads.map((n) => (lang === 'en'
    ? (n % 60 === 0 ? (n / 60) + (n === 60 ? ' hour' : ' hours') : n + ' minutes')
    : (n % 60 === 0 ? n / 60 + ' ساعة' : n + ' دقيقة')));
  const desc = leads.length
    ? T(lang, 'تنرسل قبل الموعد بـ' + leadWords.join(' و') + '، كل واحدة مرة واحدة.',
      'Sent ' + leadWords.join(' and ') + ' before the appointment, each one once.')
    : T(lang, 'المدة: ' + meta.delay + ' ' + meta.unit, 'Delay: ' + meta.delay + ' ' + unitOf(meta, lang));
  res.send(shell({
    lang,
    title: T(lang, 'معاينة: ', 'Preview: ') + labelOf(meta, lang),
    subtitle: T(lang, 'ما انحفظ شي بعد', 'Nothing saved yet'),
    active: 'automations',
    nav: pages.nav(scope, 'automations'),
    tabs: pages.agentTabs(scope, 'automations'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: card({
      title: labelOf(meta, lang),
      desc,
      body: previewBox(automations.render(text, sampleVars(biz)), lang)
        + `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/automations', scope))}">${T(lang, 'رجوع للتعديل', 'Back to editing')}</a>`,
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
  const lang = i18n.langOf(req);
  const kind = String(req.params.kind || '');
  if (!automations.KIND_MAP[kind]) {
    return res.redirect(pages.link('/automations', scope, { err: T(lang, 'أتمتة غير معروفة.', 'Unknown automation.') }));
  }
  const enabled = String(req.body.enabled || '') === '1' ? '1' : '';
  const saved = automations.save(db, scope.businessId, kind, {
    enabled, delay_minutes: req.body.delay_minutes, lead_minutes: req.body.lead_minutes, template: req.body.template,
  }, scope.name);
  res.redirect(pages.link('/automations', scope, {
    ok: saved
      ? T(lang, 'تم حفظ ', 'Saved: ') + labelOf(automations.KIND_MAP[kind], lang)
      : T(lang, 'ما قدرنا نحفظ.', 'We could not save it.'),
  }));
});

module.exports = router;
