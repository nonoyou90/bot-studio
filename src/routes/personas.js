'use strict';
// /personas — saved personalities: name, tone, dialect, greeting, reply style.
// One click applies a preset to the clinic; a preset can be shared so the
// owner's other clinics can use it too.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, select, checkbox, flash } = require('../views/layout');
const staff = require('../lib/staff');
const botconfig = require('../lib/botconfig');
const personas = require('../lib/personas');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

function one(value) {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

function formFields(persona, options) {
  const p = persona || {};
  const opts = options || {};
  return `<div class="form-grid">
      ${field('اسم الشخصية', input('name', p.name || '', { placeholder: 'سارة الودودة', required: true }))}
      ${field('اسم البوت', input('bot_name', p.bot_name || '', { placeholder: 'سارة' }))}
      ${field('اللهجة', select('dialect', botconfig.DIALECTS, p.dialect || 'خليجي'))}
      ${field('النبرة', select('tone', botconfig.TONES, p.tone || 'ودود'))}
      ${field('طول الرد', select('reply_length', botconfig.LENGTHS, p.reply_length || 'قصير'))}
    </div>
    ${field('رسالة الترحيب', textarea('greeting', p.greeting || '', { rows: 2, placeholder: 'حياك الله، أنا سارة من العيادة، كيف أقدر أساعدك؟' }))}
    <div class="field">
      <span class="field-label">الإيموجي والمشاركة</span>
      <input type="hidden" name="use_emoji" value="0">
      ${checkbox('use_emoji', p.use_emoji === undefined ? true : Boolean(p.use_emoji), 'يستخدم إيموجي خفيف')}
      <input type="hidden" name="shared" value="0">
      ${checkbox('shared', Boolean(p.shared), 'مشتركة: تظهر لعياداتي الثانية بعد')}
    </div>
    ${opts.extra || ''}`;
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const list = scope.businessId ? personas.list(db, scope.businessId) : [];
  const current = scope.businessId ? botconfig.getConfig(db, scope.businessId) : null;

  const cards = list.map((p) => {
    const applied = current && current.personaId === p.id;
    return `<div class="persona-card">
      <div class="persona-head">
        <strong>${e(p.name)}</strong>
        <span>${applied ? badge('مطبّقة الآن', 'ok') : (p.mine ? badge('عيادتي', 'muted') : badge('مشتركة', 'gold'))}${p.shared ? ' ' + badge('مشتركة', 'gold') : ''}</span>
      </div>
      <p class="muted">${e([p.bot_name, p.tone, p.dialect, p.reply_length].filter(Boolean).join(' · '))}</p>
      ${p.greeting ? `<p class="persona-greeting">«${e(p.greeting)}»</p>` : ''}
      ${p.mine ? '' : `<p class="muted">من: ${e(p.owner_clinic || 'عيادة ثانية')}</p>`}
      <div class="btn-row">
        <form method="post" action="${e(pages.link('/personas/' + p.id + '/apply', scope))}">
          <button class="btn btn-sm" type="submit"${applied ? ' disabled' : ''}>${applied ? 'مطبّقة' : 'تطبيق على البوت'}</button>
        </form>
        ${p.mine ? `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/personas/' + p.id + '/edit', scope))}">تعديل</a>` : ''}
        ${p.mine ? `<form method="post" action="${e(pages.link('/personas/' + p.id + '/delete', scope))}">
          <button class="btn btn-sm btn-danger" type="submit">حذف</button></form>` : ''}
      </div>
    </div>`;
  }).join('');

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'الشخصيات',
    subtitle: scope.business ? scope.business.name : '',
    active: 'personas',
    nav: pages.nav(scope, 'personas'),
    tabs: pages.agentTabs(scope, 'personas'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/personas')}
    ${card({
      title: 'الشخصيات المحفوظة',
      desc: 'شخصية واحدة تنطبق على البوت بضغطة، وتسجّل نسخة في سجل البوت',
      body: cards ? `<div class="persona-grid">${cards}</div>` : '<div class="empty">ما فيه شخصيات بعد. أنشئ واحدة من تحت.</div>',
    })}
    ${card({
      title: 'شخصية جديدة',
      desc: 'احفظ أسلوب جاهز تستخدمه على أي عيادة',
      body: `<form method="post" action="${e(pages.link('/personas/create', scope))}">
        ${formFields(null)}
        <button class="btn" type="submit">حفظ الشخصية</button>
      </form>`,
    })}`,
  }));
});

router.get('/:id/edit', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const persona = scope.businessId ? personas.get(db, Number(req.params.id), scope.businessId) : null;
  if (!persona || persona.business_id !== scope.businessId) {
    return res.redirect(pages.link('/personas', scope, { err: 'ما نقدر نعدّل هذي الشخصية.' }));
  }
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'تعديل شخصية',
    subtitle: persona.name,
    active: 'personas',
    nav: pages.nav(scope, 'personas'),
    tabs: pages.agentTabs(scope, 'personas'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${card({
      title: persona.name,
      desc: 'التعديل ما يغيّر البوت الحالي إلا لما تطبّقها من جديد',
      body: `<form method="post" action="${e(pages.link('/personas/' + persona.id + '/update', scope))}">
        ${formFields(persona)}
        <button class="btn" type="submit">حفظ التعديل</button>
      </form>
      <p><a class="btn btn-sm btn-ghost" href="${e(pages.link('/personas', scope))}">رجوع</a></p>`,
    })}`,
  }));
});

router.post('/create', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const body = Object.assign({}, req.body);
  if (body.use_emoji !== undefined) body.use_emoji = one(body.use_emoji);
  if (body.shared !== undefined) body.shared = one(body.shared);
  const created = personas.create(db, scope.businessId, body);
  res.redirect(pages.link('/personas', scope, { ok: created ? 'تم حفظ الشخصية: ' + created.name : 'اكتب اسم الشخصية.' }));
});

router.post('/:id/update', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const body = Object.assign({}, req.body);
  if (body.use_emoji !== undefined) body.use_emoji = one(body.use_emoji);
  if (body.shared !== undefined) body.shared = one(body.shared);
  const updated = personas.update(db, Number(req.params.id), scope.businessId, body);
  res.redirect(pages.link('/personas', scope, { ok: updated ? 'تم تعديل الشخصية.' : 'ما قدرنا نعدّل هذي الشخصية.' }));
});

router.post('/:id/delete', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const done = personas.remove(db, Number(req.params.id), scope.businessId);
  res.redirect(pages.link('/personas', scope, { ok: done ? 'تم حذف الشخصية.' : 'ما قدرنا نحذف هذي الشخصية.' }));
});

router.post('/:id/apply', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const applied = personas.apply(db, scope.businessId, Number(req.params.id), scope.name);
  if (!applied) return res.redirect(pages.link('/personas', scope, { err: 'الشخصية غير موجودة.' }));
  res.redirect(pages.link('/bot', scope, { tab: 'style', ok: 'تم تطبيق الشخصية: ' + applied.persona.name }));
});

module.exports = router;
