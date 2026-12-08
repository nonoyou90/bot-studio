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

// The labels here are the product's own vocabulary, so they are written in both
// languages. The value that gets stored stays the Arabic word the rest of the
// product matches on, so a personality saved in English is the same row as one
// saved in Arabic.
function T(lang, ar, en) { return lang === 'en' ? en : ar; }

const WORD_EN = {
  'خليجي': 'Gulf',
  'سعودي نجدي': 'Saudi Najdi',
  'إماراتي': 'Emirati',
  'فصحى': 'Modern Standard Arabic',
  'ودود': 'Friendly',
  'رسمي': 'Formal',
  'مرح': 'Playful',
  'مباشر': 'Direct',
  'قصير': 'Short',
  'متوسط': 'Medium',
};

function word(lang, value) {
  return lang === 'en' && WORD_EN[value] ? WORD_EN[value] : value;
}

function choices(lang, list) {
  return list.map((item) => ({ value: item, label: word(lang, item) }));
}

function one(value) {
  return Array.isArray(value) ? value[value.length - 1] : value;
}

function formFields(persona, options, lang) {
  const p = persona || {};
  const opts = options || {};
  return `<div class="form-grid">
      ${field(T(lang, 'اسم الشخصية', 'Personality name'), input('name', p.name || '', { placeholder: T(lang, 'سارة الودودة', 'Friendly Sara'), required: true }))}
      ${field(T(lang, 'اسم البوت', 'Bot name'), input('bot_name', p.bot_name || '', { placeholder: T(lang, 'سارة', 'Sara') }))}
      ${field(T(lang, 'اللهجة', 'Dialect'), select('dialect', choices(lang, botconfig.DIALECTS), p.dialect || 'خليجي'))}
      ${field(T(lang, 'النبرة', 'Tone'), select('tone', choices(lang, botconfig.TONES), p.tone || 'ودود'))}
      ${field(T(lang, 'طول الرد', 'Reply length'), select('reply_length', choices(lang, botconfig.LENGTHS), p.reply_length || 'قصير'))}
    </div>
    ${field(T(lang, 'رسالة الترحيب', 'Greeting'), textarea('greeting', p.greeting || '', { rows: 2, placeholder: 'حياك الله، أنا سارة من العيادة، كيف أقدر أساعدك؟' }))}
    <div class="field">
      <span class="field-label">${T(lang, 'الإيموجي والمشاركة', 'Emoji and sharing')}</span>
      <input type="hidden" name="use_emoji" value="0">
      ${checkbox('use_emoji', p.use_emoji === undefined ? true : Boolean(p.use_emoji), T(lang, 'يستخدم إيموجي خفيف', 'Uses light emoji'))}
      <input type="hidden" name="shared" value="0">
      ${checkbox('shared', Boolean(p.shared), T(lang, 'مشتركة: تظهر لعياداتي الثانية بعد', 'Shared: shows up for my other clinics too'))}
    </div>
    ${opts.extra || ''}`;
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const list = scope.businessId ? personas.list(db, scope.businessId) : [];
  const current = scope.businessId ? botconfig.getConfig(db, scope.businessId) : null;

  const cards = list.map((p) => {
    const applied = current && current.personaId === p.id;
    const mine = applied ? badge(T(lang, 'مطبّقة الآن', 'Applied now'), 'ok')
      : (p.mine ? badge(T(lang, 'عيادتي', 'My clinic'), 'muted') : badge(T(lang, 'مشتركة', 'Shared'), 'gold'));
    const facts = [p.bot_name, word(lang, p.tone), word(lang, p.dialect), word(lang, p.reply_length)]
      .filter(Boolean).join(' · ');
    const owner = lang === 'en' ? i18n.isolateArabic(p.owner_clinic || '') : (p.owner_clinic || '');
    return `<div class="persona-card">
      <div class="persona-head">
        <strong>${e(p.name)}</strong>
        <span>${mine}${p.shared ? ' ' + badge(T(lang, 'مشتركة', 'Shared'), 'gold') : ''}</span>
      </div>
      <p class="muted">${e(facts)}</p>
      ${p.greeting ? `<p class="persona-greeting">«${e(p.greeting)}»</p>` : ''}
      ${p.mine ? '' : `<p class="muted">${T(lang, 'من: ', 'From: ')}${e(owner || T(lang, 'عيادة ثانية', 'another clinic'))}</p>`}
      <div class="btn-row">
        <form method="post" action="${e(pages.link('/personas/' + p.id + '/apply', scope))}">
          <button class="btn btn-sm" type="submit"${applied ? ' disabled' : ''}>${applied ? T(lang, 'مطبّقة', 'Applied') : T(lang, 'تطبيق على البوت', 'Apply to the bot')}</button>
        </form>
        ${p.mine ? `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/personas/' + p.id + '/edit', scope))}">${T(lang, 'تعديل', 'Edit')}</a>` : ''}
        ${p.mine ? `<form method="post" action="${e(pages.link('/personas/' + p.id + '/delete', scope))}">
          <button class="btn btn-sm btn-danger" type="submit">${T(lang, 'حذف', 'Delete')}</button></form>` : ''}
      </div>
    </div>`;
  }).join('');

  res.send(shell({
    lang,
    title: T(lang, 'الشخصيات', 'Personalities'),
    subtitle: scope.business ? scope.business.name : '',
    active: 'personas',
    nav: pages.nav(scope, 'personas'),
    tabs: pages.agentTabs(scope, 'personas'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/personas', lang)}
    ${card({
      title: T(lang, 'الشخصيات المحفوظة', 'Saved personalities'),
      desc: T(lang, 'شخصية واحدة تنطبق على البوت بضغطة، وتسجّل نسخة في سجل البوت',
        'One personality applies to the bot in a click, and leaves a version in the bot history'),
      body: cards ? `<div class="persona-grid">${cards}</div>`
        : `<div class="empty">${T(lang, 'ما فيه شخصيات بعد. أنشئ واحدة من تحت.', 'No personalities yet. Make one below.')}</div>`,
    })}
    ${card({
      title: T(lang, 'شخصية جديدة', 'A new personality'),
      desc: T(lang, 'احفظ أسلوب جاهز تستخدمه على أي عيادة', 'Save a style you can use on any of your clinics'),
      body: `<form method="post" action="${e(pages.link('/personas/create', scope))}">
        ${formFields(null, null, lang)}
        <button class="btn" type="submit">${T(lang, 'حفظ الشخصية', 'Save the personality')}</button>
      </form>`,
    })}`,
  }));
});

router.get('/:id/edit', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const persona = scope.businessId ? personas.get(db, Number(req.params.id), scope.businessId) : null;
  if (!persona || persona.business_id !== scope.businessId) {
    return res.redirect(pages.link('/personas', scope, {
      err: T(lang, 'ما نقدر نعدّل هذي الشخصية.', 'We could not edit that personality.'),
    }));
  }
  res.send(shell({
    lang,
    title: T(lang, 'تعديل شخصية', 'Edit a personality'),
    subtitle: persona.name,
    active: 'personas',
    nav: pages.nav(scope, 'personas'),
    tabs: pages.agentTabs(scope, 'personas'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${card({
      title: persona.name,
      desc: T(lang, 'التعديل ما يغيّر البوت الحالي إلا لما تطبّقها من جديد',
        'An edit does not change the bot until you apply it again'),
      body: `<form method="post" action="${e(pages.link('/personas/' + persona.id + '/update', scope))}">
        ${formFields(persona, null, lang)}
        <button class="btn" type="submit">${T(lang, 'حفظ التعديل', 'Save the edit')}</button>
      </form>
      <p><a class="btn btn-sm btn-ghost" href="${e(pages.link('/personas', scope))}">${T(lang, 'رجوع', 'Back')}</a></p>`,
    })}`,
  }));
});

router.post('/create', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const body = Object.assign({}, req.body);
  if (body.use_emoji !== undefined) body.use_emoji = one(body.use_emoji);
  if (body.shared !== undefined) body.shared = one(body.shared);
  const created = personas.create(db, scope.businessId, body);
  res.redirect(pages.link('/personas', scope, {
    ok: created
      ? T(lang, 'تم حفظ الشخصية: ', 'Personality saved: ') + created.name
      : T(lang, 'اكتب اسم الشخصية.', 'Write the personality name.'),
  }));
});

router.post('/:id/update', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const body = Object.assign({}, req.body);
  if (body.use_emoji !== undefined) body.use_emoji = one(body.use_emoji);
  if (body.shared !== undefined) body.shared = one(body.shared);
  const updated = personas.update(db, Number(req.params.id), scope.businessId, body);
  res.redirect(pages.link('/personas', scope, {
    ok: updated
      ? T(lang, 'تم تعديل الشخصية.', 'Personality updated.')
      : T(lang, 'ما قدرنا نعدّل هذي الشخصية.', 'We could not edit that personality.'),
  }));
});

router.post('/:id/delete', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const done = personas.remove(db, Number(req.params.id), scope.businessId);
  res.redirect(pages.link('/personas', scope, {
    ok: done
      ? T(lang, 'تم حذف الشخصية.', 'Personality deleted.')
      : T(lang, 'ما قدرنا نحذف هذي الشخصية.', 'We could not delete that personality.'),
  }));
});

router.post('/:id/apply', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const applied = personas.apply(db, scope.businessId, Number(req.params.id), scope.name);
  if (!applied) {
    return res.redirect(pages.link('/personas', scope, {
      err: T(lang, 'الشخصية غير موجودة.', 'That personality does not exist.'),
    }));
  }
  res.redirect(pages.link('/bot', scope, {
    tab: 'style',
    ok: T(lang, 'تم تطبيق الشخصية: ', 'Personality applied: ') + applied.persona.name,
  }));
});

module.exports = router;
