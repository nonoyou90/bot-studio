'use strict';
// /bot — the bot editor for one clinic: what it knows, what it is allowed to
// do, where it works, how it talks, when it answers, and every saved version.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, textarea, select, checkbox, table, flash, stamp, whenAr, band, cols, panel, topTable, ICON } = require('../views/layout');
const staff = require('../lib/staff');
const botconfig = require('../lib/botconfig');
const knowledge = require('../lib/knowledge');
const tools = require('../lib/tools');
const pages = require('../lib/botpages');
const { formatTimeAr, nowParts } = require('../lib/time');
const plans = require('../lib/plans');
const model = require('../lib/model');
const i18n = require('../lib/i18n');
// What an action says when it comes back follows the language being read.
const say = (req, text) => i18n.t(i18n.langOf(req), text);

const router = express.Router();
router.use(staff.requireStaff);

const TABS = [
  { key: 'overview', label: 'نظرة عامة' },
  { key: 'knows', label: 'اللي يعرفه' },
  { key: 'abilities', label: 'اللي يقدر يعمله' },
  { key: 'channels', label: 'فين بيشتغل' },
  { key: 'style', label: 'الأسلوب' },
  { key: 'model', label: 'الموديل' },
  { key: 'settings', label: 'الإعدادات' },
  { key: 'history', label: 'السجل' },
];

function tabItems(T) {
  return TABS.map((t) => Object.assign({ base: 'bot' }, t, { label: T(t.label) }));
}

function one(body) {
  if (Array.isArray(body)) return body[body.length - 1];
  return body;
}

/* ---------------- tabs ---------------- */

function overviewTab(db, scope, cfg, T, lang) {
  const services = tools.servicesOf(db, scope.businessId);
  const doctors = tools.doctorsOf(db, scope.businessId);
  const hours = tools.weeklyHours(db, scope.businessId);
  const kb = knowledge.stats(db, scope.businessId);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const openNow = botconfig.isOpenNow(db, scope.businessId, biz.timezone);
  // What the bot could not answer lately: already recorded, so it can be shown.
  const unsure = db.prepare(
    `SELECT kind, topic, created_at FROM insight_events
      WHERE business_id = ? AND kind IN ('unsure', 'unmet_service', 'unmet_insurance', 'unknown_doctor')
      ORDER BY id DESC LIMIT 3`
  ).all(scope.businessId);

  const missing = [];
  if (!services.length) missing.push(T('ما فيه خدمات مسجّلة، فالبوت ما يقدر يجاوب عن الأسعار.'));
  if (!doctors.length) missing.push(T('ما فيه دكاترة، فالحجز ما يشتغل.'));
  if (!hours.length) missing.push(T('دوام الدكاترة غير مسجّل، فالمواعيد ما تنحسب.'));
  if (!biz.address) missing.push(T('عنوان العيادة غير مسجّل، فالبوت ما يقدر يعطيه.'));
  if (!cfg.greeting) missing.push(T('رسالة الترحيب فاضية، فالبوت يستخدم ترحيب افتراضي.'));
  if (!cfg.notes) missing.push(T('ما فيه ملاحظات عن العيادة في تبويب «اللي يعرفه».'));
  if (!kb.linkedEntries) missing.push(T('ما فيه قاعدة معرفة مربوطة بالبوت، فأي سؤال خارج الخدمات والدوام ما عنده جواب.'));
  if (!biz.phone && !biz.whatsapp) missing.push(T('جوال العيادة غير مسجّل، فالتحويل للموظف ما يوصل رقم.'));

  const statusBody = `<div class="bot-status">
    <div class="bot-status-main">
      ${badge(T(cfg.botEnabled ? 'البوت شغّال' : 'البوت متوقف'), cfg.botEnabled ? 'ok' : 'muted')}
      <span class="muted">${T(cfg.botEnabled ? 'يرد على العملاء في قناة الموقع.' : 'أي رسالة تجيه ما بينرد عليها.')}</span>
    </div>
    <form method="post" action="${e(pages.link('/bot/toggle', scope))}">
      <input type="hidden" name="tab" value="overview">
      <button class="btn btn-sm${cfg.botEnabled ? ' btn-ghost' : ''}" type="submit">${e(T(cfg.botEnabled ? 'إيقاف مؤقت' : 'تشغيل البوت'))}</button>
    </form>
  </div>
  <p class="muted" style="margin-top:10px">${openNow.known ? (openNow.open ? T('العيادة مفتوحة الآن حسب الدوام المسجّل.') : T('العيادة مقفلة الآن حسب الدوام المسجّل — تنطبق قاعدة بعد الدوام.')) : T('ما فيه دوام مسجّل، فالبوت يعتبر العيادة مفتوحة.')}</p>`;

  const knowsBody = `<ul class="bot-list">
    <li><strong>${e(T('الخدمات والأسعار:'))}</strong> ${services.length ? services.slice(0, 6).map((s) => e(s.name)).join(' · ') : e(T('ما فيه'))}</li>
    <li><strong>${e(T('الدكاترة:'))}</strong> ${doctors.length ? doctors.map((d) => e(d.name)).join(' · ') : e(T('ما فيه'))}</li>
    <li><strong>${e(T('الدوام:'))}</strong> ${hours.length ? hours.map((h) => e(T(h.day) + ' ' + (lang === 'en' ? i18n.timeEn(h.open) + ' - ' + i18n.timeEn(h.close) : h.open + '-' + h.close))).join(' · ') : e(T('غير مسجّل'))}</li>
    <li><strong>${e(T('قواعد المعرفة المربوطة:'))}</strong> ${kb.linkedBases ? e(T('{n} قاعدة ({m} معلومة)').replace('{n}', String(kb.linkedBases)).replace('{m}', String(kb.linkedEntries))) : e(T('ما فيه'))}</li>
    <li><strong>${e(T('ملاحظات العيادة:'))}</strong> ${cfg.notes ? e(cfg.notes.slice(0, 120)) + (cfg.notes.length > 120 ? '…' : '') : e(T('ما فيه'))}</li>
  </ul>
  <div class="btn-row">
    <a class="btn btn-sm" href="${e(pages.link('/bot', scope, { tab: 'knows' }))}">${e(T('أضف اللي يعرفه'))}</a>
    <a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">${e(T('قواعد المعرفة'))}</a>
    <a class="btn btn-sm btn-ghost" href="/chat?b=${encodeURIComponent(cfg.slug)}">${e(T('جرّب البوت'))}</a>
  </div>`;

  return `${band([
    { label: T('الخدمات'), value: String(services.length) },
    { label: T('الدكاترة'), value: String(doctors.length) },
    { label: T('قواعد المعرفة'), value: String(kb.bases) },
    { label: T('معلومات محفوظة'), value: String(kb.entries) },
  ])}
  ${cols(
    `${card({ title: T('حالة البوت'), desc: T('شغّال أو متوقف، وعلى أي قناة'), body: statusBody })}
    ${card({
      title: T('اللي ناقص'),
      desc: T(missing.length ? 'أشياء لو كمّلتها البوت يجاوب أفضل' : 'كل الأساسيات موجودة'),
      body: missing.length
        ? '<ul class="bot-list">' + missing.map((m) => '<li>' + e(m) + '</li>').join('') + '</ul>'
        : '<p class="muted">' + e(T('ما فيه نقص واضح. جرّب البوت بأسئلة صعبة عشان تتأكد.')) + '</p>',
    })}`,
    `${panel({
      key: 'knows',
      title: T('اللي يعرفه'),
      // "1 service" and "2 services": a count that reads like a person wrote it.
      summary: lang === 'en'
        ? [services.length + (services.length === 1 ? ' service' : ' services'),
          doctors.length + (doctors.length === 1 ? ' doctor' : ' doctors'),
          kb.entries + (kb.entries === 1 ? ' fact' : ' facts')].join(' · ')
        : T('{s} خدمة · {d} دكتور · {k} معلومة').replace('{s}', String(services.length)).replace('{d}', String(doctors.length)).replace('{k}', String(kb.entries)),
      body: knowsBody,
    })}
    ${card({
      title: T('روابط سريعة'),
      desc: '',
      body: `<div class="btn-row">
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/bot', scope, { tab: 'abilities' }))}">${e(T('الصلاحيات'))}</a>
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/bot', scope, { tab: 'style' }))}">${e(T('الأسلوب'))}</a>
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/bot', scope, { tab: 'settings' }))}">${e(T('الإعدادات'))}</a>
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/personas', scope))}">${e(T('الشخصيات'))}</a>
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/inbox', scope))}">${e(T('المحادثات'))}</a>
      <a class="btn btn-sm btn-ghost" href="/portal">${e(T('الخدمات والدوام'))}</a>
    </div>`,
    })}
    ${unsure.length ? card({
      title: T('آخر ما تردد فيه'),
      desc: T('أسئلة وصلت والبوت ما لقى لها جواب'),
      body: `<div class="panel-list">${unsure.map((row) => `<div class="panel-row">
        <b>${e(String(row.topic || '').slice(0, 54))}</b><span class="v">${e(staff.agoLabel(row.created_at, lang))}</span>
      </div>`).join('')}</div>`,
    }) : ''}`
  )}`;
}

function knowsTab(db, scope, cfg, T) {
  const bases = knowledge.listBases(db, scope.businessId);
  const linkedIds = bases.filter((b) => b.linked).map((b) => b.id);
  const rows = bases.map((b) => `<label class="check bot-link-row">
      <input type="checkbox" name="knowledge_ids" value="${b.id}"${b.linked ? ' checked' : ''}>
      <span><strong>${e(b.name)}</strong> <span class="muted">${e(T('{n} معلومة').replace('{n}', String(b.entries)))}</span></span>
    </label>`).join('');

  const bizRow = db.prepare('SELECT insurance_info FROM businesses WHERE id = ?').get(scope.businessId) || {};
  const notesPair = `<div class="row2" style="align-items:start">
    ${card({
      title: T('التأمين المقبول'),
      desc: T('البوت يجاوب سؤال التأمين من هنا بالحرف. لو تركته فاضي، يقول إنه ما عنده علم ويحوّل المريض للاستقبال.'),
      body: `${field(T('شركات التأمين'), textarea('insurance_info', bizRow.insurance_info || '', { rows: 5, placeholder: T('مثال: نتعامل مع بوبا وتكافل الراجحي وتعاونية. ميدغلف وملاذ ما نتعامل معهم.') }), T('يكتب هنا نفس الجواب اللي يبي المريض يسمعه.'))}
        <button class="btn" type="submit">${e(T('حفظ التأمين'))}</button>`,
    })}
    ${card({
      title: T('ملاحظات العيادة'),
      desc: T('أي شي لازم البوت يعرفه عن العيادة: مواقف، تعليمات، أشياء ممنوعة'),
      body: `${field(T('الملاحظات'), textarea('bot_notes', cfg.notes, { rows: 5, placeholder: T('مثال: ما نحجز لأطفال أقل من 6 سنوات. التأمين الطبي ما نتعامل معه. المواعيد المتأخرة تتأجل ربع ساعة كحد أقصى.') }), T('تكتب هنا بلغتك، والبوت يستخدمها في الردود.'))}
        <button class="btn" type="submit">${e(T('حفظ الملاحظات'))}</button>`,
    })}
  </div>`;
  return `<form method="post" action="${e(pages.link('/bot/save', scope))}">
    <input type="hidden" name="tab" value="knows">
    ${notesPair}
    ${card({
      title: T('قواعد المعرفة المربوطة'),
      desc: T('البوت يجاوب من هذي القواعد. أي قاعدة ما عليها علامة، البوت ما يقرأها.'),
      actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">${e(T('إدارة القواعد'))}</a>`,
      body: `${rows || '<div class="empty">' + e(T('ما فيه قواعد معرفة بعد. أنشئ واحدة من صفحة قواعد المعرفة.')) + '</div>'}
        <p class="muted">${e(T('مربوط الآن: {a} من {b} قاعدة.').replace('{a}', String(linkedIds.length)).replace('{b}', String(bases.length)))}</p>
        <button class="btn" type="submit">${e(T('حفظ الربط'))}</button>`,
    })}
  </form>`;
}

function abilitiesTab(cfg, scope, T) {
  const rows = botconfig.ABILITIES.map((ability) => {
    const on = cfg.abilities[ability.key];
    return `<div class="bot-ability">
      <div class="bot-ability-head">
        <label class="check"><input type="checkbox" name="ability_${ability.key}" value="1"${on ? ' checked' : ''}>
          <span><strong>${e(T(ability.label))}</strong></span></label>
      </div>
      <p class="muted">${e(T(ability.desc))}</p>
    </div>`;
  }).join('');

  return `<form method="post" action="${e(pages.link('/bot/save', scope))}">
    <input type="hidden" name="tab" value="abilities">
    <input type="hidden" name="abilities" value="1">
    ${card({
      title: T('اللي يقدر يعمله'),
      desc: T('كل مفتاح تقفله يغيّر سلوك البوت فعليًا، والأداة تنشال من البوت نفسه مو بس من الكلام.'),
      body: `${rows}
        <p class="muted">${e(T('إيقاف أي صلاحية يوقف الأدوات المرتبطة فيها في نفس اللحظة، والبوت يقول للعميل إن الاستقبال يساعده.'))}</p>
        <button class="btn" type="submit">${e(T('حفظ الصلاحيات'))}</button>`,
    })}
  </form>`;
}

function channelsTab(cfg, scope, T) {
  const web = `<div class="bot-channel">
    <span class="act-ico">${ICON.chat}</span>
    <div><strong>${e(T('محادثة الموقع'))}</strong><div class="muted">${e(T('الصفحة اللي تجرب منها البوت الآن. النشر على موقع العيادة لسه ما هو جاهز.'))}</div></div>
    <div class="btn-row">${badge(T('مربوط'), 'ok')}<a class="btn btn-sm btn-ghost" href="/chat?b=${encodeURIComponent(cfg.slug)}">${e(T('افتح'))}</a></div>
  </div>`;
  const wa = `<div class="bot-channel">
    <span class="act-ico">${ICON.plug}</span>
    <div><strong>${e(T('واتساب'))}</strong><div class="muted">${e(T('يحتاج رقم واتساب أعمال (WhatsApp Business API) وربطه من لوحة المالك. لسه ما هو مربوط في هذي النسخة، فالبوت ما يرد على واتساب بعد.'))}</div></div>
    <div class="btn-row">${badge(T('غير مربوط'), 'muted')}<a class="btn btn-sm btn-ghost" href="${e(pages.link('/channels', scope))}">${e(T('اربط'))}</a></div>
  </div>`;
  const other = ['إنستقرام', 'سناب شات', 'الموقع (شات مخصص)'].map((name) => `<div class="bot-channel">
    <span class="act-ico">${ICON.plug}</span>
    <div><strong>${e(T(name))}</strong><div class="muted">${e(T('ما هو مربوط. نفس البوت يشتغل عليه لما نضيف القناة.'))}</div></div>
    <div class="btn-row">${badge(T('قريبًا'), 'muted')}</div>
  </div>`).join('');

  return card({
    title: T('فين بيشتغل'),
    desc: T('القنوات اللي يرد عليها البوت الآن، واللي لسه'),
    body: web + wa + other,
  });
}

function styleTab(db, scope, cfg, T) {
  const personas = require('../lib/personas').list(db, scope.businessId);
  const personaOptions = personas.map((p) => ({ value: p.id, label: p.name + (p.mine ? '' : T(' (مشتركة)')) }));
  const opts = (list) => list.map((item) => (typeof item === 'string' ? { value: item, label: T(item) } : { value: item.value, label: T(item.label) }));
  return `<form method="post" action="${e(pages.link('/bot/save', scope))}">
    <input type="hidden" name="tab" value="style">
    ${card({
      title: T('الأسلوب'),
      desc: T('شكل كلام البوت مع العميل'),
      body: `<div class="form-grid">
        ${field(T('اسم البوت'), input('bot_name', cfg.botName, { placeholder: T('سارة'), required: true }))}
        ${field(T('اللهجة'), select('dialect', opts(botconfig.DIALECTS), cfg.dialect))}
        ${field(T('النبرة'), select('tone', opts(botconfig.TONES), cfg.tone))}
        ${field(T('طول الرد'), select('reply_length', opts(botconfig.LENGTHS), cfg.replyLength))}
      </div>
      ${field(T('رسالة الترحيب'), textarea('greeting', cfg.greeting, { rows: 2, placeholder: T('وعليكم السلام ورحمة الله، حياك الله في العيادة. أنا سارة، كيف أقدر أساعدك؟') }))}
      <div class="field">
        <span class="field-label">${e(T('الإيموجي'))}</span>
        <input type="hidden" name="use_emoji" value="0">
        <label class="togwrap" style="gap:9px"><input type="checkbox" name="use_emoji" value="1"${cfg.useEmoji ? ' checked' : ''}><span class="tog${cfg.useEmoji ? ' on' : ''}"></span><span class="tog-tx">${e(T('يستخدم إيموجي خفيف في الردود'))}</span></label>
      </div>
      <button class="btn" type="submit">${e(T('حفظ الأسلوب'))}</button>`,
    })}
  </form>
  <form method="post" action="${e(pages.link('/bot/persona', scope))}">
    ${card({
      title: T('تطبيق شخصية محفوظة'),
      desc: T('بدل ما تعدّل كل حقل، اختر شخصية جاهزة وبتنطبق على البوت بضغطة'),
      body: `${personaOptions.length
        ? `<div class="btn-row">${select('persona_id', personaOptions, cfg.personaId)}<button class="btn" type="submit">${e(T('تطبيق'))}</button></div>
           <p class="muted">${e(T('الشخصية تغيّر الاسم والنبرة واللهجة والترحيب وطول الرد، وتسجّل نسخة في السجل.'))}</p>`
        : `<p class="muted">${e(T('ما فيه شخصيات محفوظة. أنشئ واحدة من صفحة '))}<a href="${e(pages.link('/personas', scope))}">${e(T('الشخصيات'))}</a>.</p>`}`,
    })}
  </form>`;
}

function settingsTab(db, scope, cfg, T, lang) {
  const hours = tools.weeklyHours(db, scope.businessId);
  const hoursText = hours.length
    ? '<div class="bot-hours">' + hours.map((h) => `<div class="panel-row"><b>${e(T(h.day))}</b><span class="v"><bdi>${e(lang === 'en' ? i18n.timeEn(h.open) : formatTimeAr(h.open))}</bdi> - <bdi>${e(lang === 'en' ? i18n.timeEn(h.close) : formatTimeAr(h.close))}</bdi></span></div>`).join('') + '</div>'
    : '<div class="empty">' + e(T('ما فيه دوام مسجّل. أضفه من بوابة العميل.')) + '</div>';

  return `<form method="post" action="${e(pages.link('/bot/save', scope))}">
    <input type="hidden" name="tab" value="settings">
    ${card({
      title: T('أوقات الدوام'),
      desc: T('البوت يقرأها من دوام الدكاترة، والتعديل من بوابة العميل'),
      actions: `<a class="btn btn-sm btn-ghost" href="/portal">${e(T('تعديل الدوام'))}</a>`,
      body: hoursText,
    })}
    ${card({
      title: T('بعد الدوام'),
      desc: T('شو يسوي البوت لما العيادة تكون مقفلة'),
      body: `${field(T('السلوك بعد الدوام'), select('after_hours', botconfig.AFTER_HOURS.map((a) => ({ value: a.value, label: T(a.label) })), cfg.afterHours))}
        <p class="muted">${e(T('الحالة الآن: '))}${e(T(cfg.botEnabled ? 'البوت شغّال' : 'البوت متوقف'))}.</p>`,
    })}
    ${card({
      title: T('الصمت والتحويل'),
      desc: T('متى يتابع البوت العميل، ومتى يحوّل لفريق الاستقبال'),
      body: `<div class="form-grid">
        ${field(T('متابعة بعد صمت (دقائق)'), input('silence_minutes', cfg.silenceMinutes, { type: 'number', min: 0, max: 1440 }), T('0 = ما يتابع. أي رقم = رسالة متابعة وحدة بعد هذي المدة من غير رد.'))}
        ${field(T('التحويل بعد كم محاولة'), input('handoff_after', cfg.handoffAfter, { type: 'number', min: 1, max: 5 }), T('كم مرة يقول البوت «ما عندي علم» قبل ما يحوّل لموظف.'))}
      </div>
      <button class="btn" type="submit">${e(T('حفظ الإعدادات'))}</button>`,
    })}
  </form>`;
}

function historyTab(db, scope, T, lang) {
  const list = botconfig.versions(db, scope.businessId);
  const tz = (db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(scope.businessId) || {}).timezone;
  const rows = list.map((v, index) => `<div class="act-row">
    <span class="act-ico">${ICON.bolt}</span>
    <span class="act-main"><b>#${v.id} · ${e(lang === 'en' ? i18n.html('en', v.summary || '') || T('بدون ملخص') : (v.summary || T('بدون ملخص')))}</b>
      <small>${e(v.created_by || T('غير معروف'))} · ${e(lang === 'en'
        ? i18n.dateEn(String(v.created_at || '').slice(0, 10), true) + ' · ' + i18n.timeEn(String(v.created_at || '').slice(11, 16))
        : whenAr(v.created_at, tz))}</small></span>
    ${index === 0 ? badge(T('الحالية'), 'ok') : `<form method="post" action="${e(pages.link('/bot/restore/' + v.id, scope))}">
      <button class="btn btn-sm btn-ghost" type="submit">${e(T('استرجاع'))}</button></form>`}
  </div>`).join('');

  return card({
    title: T('السجل'),
    desc: T('كل حفظ يسجّل نسخة باسم اللي تغيّر. الاسترجاع يرجع كل الإعدادات لحالتها في تلك النسخة.'),
    body: `${rows ? `<div class="act-list">${rows}</div>` : '<div class="empty"><b>' + e(T('ما فيه نسخ محفوظة بعد')) + '</b><p>' + e(T('أي حفظ من تبويبات البوت يسجّل نسخة هنا.')) + '</p></div>'}
      <p class="muted">${e(T('نحفظ آخر 50 نسخة لكل عيادة، والأقدم ينحذف تلقائيًا.'))}</p>`,
  });
}


/* ---------------- which mind answers ---------------- */

// A provider error is an English string with a status code in it. The screen
// shows the code and nothing else, because the code is the part a clinic can
// act on.
function noteLabel(note) {
  const text = String(note || '');
  const http = /llm_http_(\d{3})/.exec(text);
  if (http) return http[1];
  if (text === 'empty_reply') return 'رد فاضي';
  return '';
}

function modelTab(db, scope, cfg, T) {
  // A figure on a screen is read, not parsed: 750000 is a string, 750,000 is a
  // number.
  const num = (value) => Number(value || 0).toLocaleString('en-US');
  const st = model.state(db, scope.businessId);
  const planState = plans.state(db, scope.businessId);
  const biz = db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(scope.businessId) || {};
  const at = (v) => (v ? whenAr(v, biz.timezone) : '');
  const today = nowParts(biz.timezone).date;
  const fellBackToday = Boolean(st.fallbackAt) && String(st.fallbackAt).slice(0, 10) === today;
  // Over the day's allowance the model is not handed out at all: say so plainly,
  // as a state, not as an error, because nothing is broken and it resets at
  // midnight.
  const cap = require('../lib/aiCap').state(db, scope.businessId);
  const capReached = cap.blocked && st.mode === 'platform';
  const ownDown = st.mode === 'own' && st.checkStatus === 'bad';
  const platformDown = st.mode === 'platform' && !st.platform.configured;

  // The banner carries the story once. The key card below says only the state
  // and the time, because saying it twice on one screen is noise.
  let banner = '';
  if (ownDown) {
    banner = `<div class="notice notice-warn">
      <strong>${e(T('مفتاح العيادة متوقف'))}${st.checkAt ? ' ' + e(T('من')) + ' ' + e(at(st.checkAt)) : ''}${e(T(' — البوت يرد الآن بالقواعد فقط.'))}</strong>
      <p>${e(T('آخر فحص للمفتاح ما نجح'))}${noteLabel(st.checkNote) ? ' (' + e(T(noteLabel(st.checkNote))) + ')' : ''}${e(T('. المرضى ما انقطعوا: الأسعار والمواعيد والحجز شغالة. حدّث المفتاح، أو ارجع لموديل المنصة.'))}</p>
    </div>`;
  } else if (capReached) {
    banner = `<div class="notice notice-warn">
      <strong>${e(T('البوت يرد بالقواعد لحد بكرة: رصيد الموديل اليومي ({n} توكن) خلص.').replace('{n}', String(cap.cap)))}</strong>
      <p>${e(T('الأسعار والمواعيد والحجز شغالة زي ما هي، والسقف يرجع من أول بكرة. تبي أكثر من كذا؟ اربط مفتاح عيادتك من الكارت تحت.'))}</p>
    </div>`;
  } else if (platformDown) {
    banner = `<div class="notice notice-warn">
      <strong>${e(T('موديل المنصة غير مهيّأ على هذه النسخة — البوت يرد بالقواعد فقط.'))}</strong>
      <p>${e(T('الأسعار والمواعيد والحجز شغالة، وأي سؤال مفتوح يتحوّل لموظف. تقدر تحط مفتاح عيادتك من هنا.'))}</p>
    </div>`;
  } else if (fellBackToday && st.mode !== 'rules') {
    banner = `<div class="notice notice-warn">
      <strong>${e(T('البوت رد بالقواعد من {t}.').replace('{t}', at(st.fallbackAt)))}</strong>
      <p>${e(T('محاولة الموديل ما نجحت في آخر رسالة، والرد طلع من القواعد. المرضى ما انقطعوا.'))}</p>
    </div>`;
  }

  const modeCard = (o) => `<label class="mode-card${o.on ? ' is-on' : ''}${o.down ? ' is-down' : ''}">
    <input class="mode-input" type="radio" name="mode" value="${e(o.value)}"${o.on ? ' checked' : ''}>
    <span class="mode-top"><span class="mode-radio" aria-hidden="true"></span><span class="mode-title">${e(T(o.title))}</span>${badge(T(o.chip), o.chipKind)}</span>
    <span class="mode-line">${e(T(o.line))}</span>
    <span class="mode-list">${o.points.map((point) => `<span>${e(T(point))}</span>`).join('')}</span>
  </label>`;

  const ownChip = !st.hasKey ? T('يحتاج مفتاح')
    : st.checkStatus === 'bad' ? T('متوقف')
      : st.checkStatus === 'ok' ? T('مربوط')
        : T('بانتظار الفحص');

  const modesCard = card({
    title: T('مين يرد على المرضى'),
    desc: T('اختيار واحد لكل عيادة. الافتراضي: موديل المنصة.'),
    body: `<form method="post" action="${e(pages.link('/bot/model', scope))}">
      <input type="hidden" name="tab" value="model">
      <div class="mode-grid">
        ${modeCard({
          value: 'rules',
          title: 'قواعد بس',
          chip: 'بدون تكلفة',
          chipKind: 'muted',
          on: st.mode === 'rules',
          line: 'بدون موديل وبدون مفتاح. يرد من بيانات العيادة فقط.',
          points: [
            'الأسعار والمواعيد والحجز والتحويل تشتغل كاملة',
            'أي سؤال خارجها يتحوّل لموظف',
            'ما يستهلك أي رصيد',
          ],
        })}
        ${modeCard({
          value: 'platform',
          title: 'موديل المنصة',
          // A card can be the chosen one and still not be in force. Saying only
          // "not set up" beside a selected card reads as a contradiction, so the
          // chip carries both facts.
          chip: st.platform.configured ? 'جاهز'
            : (st.mode === 'platform' ? 'مختار · غير مهيّأ' : 'غير مهيّأ'),
          chipKind: st.platform.configured ? 'ok' : 'warn',
          on: st.mode === 'platform',
          line: 'الموديل يشتغل على حساب المنصة، وما تحتاج مفتاح.',
          points: [
            'ردود طبيعية على الأسئلة المفتوحة',
            'لو فشل، نفس الرسالة تنرد من القواعد',
            'المفتاح عندنا، مو عند العيادة',
          ],
        })}
        ${modeCard({
          value: 'own',
          title: 'مفتاح العيادة',
          chip: ownChip,
          chipKind: !st.hasKey ? 'muted' : st.checkStatus === 'bad' ? 'danger' : st.checkStatus === 'ok' ? 'ok' : 'warn',
          on: st.mode === 'own',
          down: st.hasKey && st.checkStatus === 'bad',
          line: 'عيادتك تدفع فاتورة الموديل من حسابها، والمفتاح مفتاحها.',
          points: [
            'OpenAI أو Gemini أو Groq',
            'ينحفظ مشفّر وما ينعرض كامل',
            'لو توقف، البوت يكمل بالقواعد',
          ],
        })}
      </div>
      <button class="btn" type="submit">${e(T('حفظ الاختيار'))}</button>
    </form>`,
  });

  const keyStatus = !st.hasKey ? '<span class="muted">' + e(T('ما فيه مفتاح محفوظ')) + '</span>'
    : `${badge(T(st.checkStatus === 'ok' ? 'شغّال' : st.checkStatus === 'bad' ? 'متوقف' : 'بانتظار الفحص'), st.checkStatus === 'ok' ? 'ok' : st.checkStatus === 'bad' ? 'danger' : 'muted')} <span class="muted">· ${e(st.checkAt ? T('آخر فحص ') + at(st.checkAt) : T('ما انفحص بعد'))}</span>`;

  const keyCard = card({
    title: T('مفتاح العيادة'),
    desc: T('يُحفظ مشفّرًا، ويظهر منه آخر أربعة أحرف فقط.'),
    body: `<form method="post" action="${e(pages.link('/bot/model', scope))}">
      <input type="hidden" name="tab" value="model">
      <input type="hidden" name="mode" value="${e(st.mode)}">
      <div class="row2">
        ${field(T('المزوّد'), select('provider', model.PROVIDERS.map((p) => ({ value: p.value, label: p.label })), st.provider))}
        ${field(T('الموديل'), select('model', st.models.map((m) => ({ value: m.value, label: T(m.label) })), st.model))}
      </div>
      ${field(T('المفتاح'), input('api_key', '', { type: 'password', placeholder: st.hasKey ? T('المحفوظ ينتهي بـ ') + st.last4 : T('الصق المفتاح هنا') }), st.hasKey ? T('اتركه فاضي عشان يبقى المفتاح المحفوظ زي ما هو.') : T('ينحفظ مشفّرًا على السيرفر.'))}
      <button class="btn" type="submit">${e(T('حفظ المفتاح'))}</button>
    </form>
    <form method="post" action="${e(pages.link('/bot/model/check', scope))}" class="btn-row" style="margin-top:10px">
      <button class="btn btn-ghost" type="submit">${e(T('افحص المفتاح'))}</button>
      <span class="muted">${e(T('الفحص يرسل رسالة وحدة للمزوّد ويتأكد إن المفتاح يشتغل.'))}</span>
    </form>
    <div class="panel-row"><b>${e(T('الحالة'))}</b><span class="v">${keyStatus}</span></div>`,
  });

  const usedPct = Math.min(100, Math.round((planState.used.conversations / Math.max(1, planState.limits.conversations)) * 100));
  const usageCard = card({
    title: T('المحادثات هذا الشهر'),
    desc: T('سقف الخطة الشهري على المحادثات.'),
    body: `<div class="meter"><span style="width:${usedPct}%"></span></div>
      <div class="panel-row"><b>${e(T('محادثات'))}</b><span class="v"><bdi>${e(T('{a} من {b}').replace('{a}', String(planState.used.conversations)).replace('{b}', String(planState.limits.conversations)))}</bdi></span></div>
      <div class="panel-row"><b>${e(T('التنبيه'))}</b><span class="v">${e(T('يوصلك إشعار عند 80 بالمئة من الحد'))}</span></div>
      <p class="muted">${e(T('هذا السقف على المحادثات. والتوكنات لها حدّها اليومي في الكارت اللي جنبه.'))}</p>`,
  });

  // The day's allowance, in the unit the provider bills. The figure is the
  // clinic's own when its owner set one, and the card says which of the two is in
  // force, because a number nobody chose should not look like one they did.
  const tokenPct = Math.min(100, Math.round((cap.tokens / Math.max(1, cap.cap)) * 100));
  const capCard = card({
    title: T('حد الموديل اليومي'),
    desc: T('كم توكن يستهلك البوت في اليوم على موديل المنصة، ومتى يرجع للقواعد.'),
    body: `<div class="meter"><span style="width:${tokenPct}%"></span></div>
      <div class="panel-row"><b>${e(T('استهلكت اليوم'))}</b><span class="v"><bdi>${e(num(cap.tokens) + ' ' + T('من') + ' ' + num(cap.cap) + ' ' + T('توكن'))}</bdi></span></div>
      <div class="panel-row"><b>${e(T('الباقي لك اليوم'))}</b><span class="v"><bdi>${e(num(cap.left) + ' ' + T('توكن'))}</bdi></span></div>
      <div class="panel-row"><b>${e(T('عدد نداءات الموديل اليوم'))}</b><span class="v">${e(num(cap.calls))}</span></div>
      <div class="panel-row"><b>${e(T('الحد اليومي'))}</b><span class="v"><bdi>${e(num(cap.cap) + ' ' + T('توكن'))}</bdi></span></div>
      <p class="muted">${e(cap.own
        ? T('الحد اليومي هو الرقم اللي حددته لعيادتك.')
        : T('عيادتك ما حددت رقمًا بعد، فالمعمول به افتراضي المنصة. حط رقمك تحت ويصير هو الحد.'))}</p>
      <form method="post" action="${e(pages.link('/bot/model/cap', scope))}">
        <label class="field"><span class="field-label">${e(T('رقم عيادتك اليومي (توكن)'))}</span>
          <input class="input" type="number" name="ai_daily_tokens" min="0" step="1000"
            value="${cap.own ? e(String(cap.cap)) : ''}" placeholder="${e(T('اتركه فاضي لافتراضي المنصة'))}">
          <span class="field-hint">${e(T('اتركه فاضي ويرجع الرقم لافتراضي المنصة. الرقم بالتوكن، مش بعدد الرسائل.'))}</span>
        </label>
        <button class="btn btn-sm" type="submit">${e(T('احفظ الرقم'))}</button>
      </form>`,
  });

  const fallbackCard = card({
    title: T('لو توقف الموديل'),
    desc: T('ما يصير مريض بدون رد.'),
    body: `<div class="panel-list">
      <div class="panel-row"><b>${e(T('ما يوقف المحادثة'))}</b><span class="v">${e(T('ولا يخلي المريض ينتظر'))}</span></div>
      <div class="panel-row"><b>${e(T('يرد بالقواعد فورًا'))}</b><span class="v">${e(T('الأسعار والمواعيد والحجز'))}</span></div>
      <div class="panel-row"><b>${e(T('يكتب تنبيه هنا'))}</b><span class="v">${e(T('ومن الإشعارات'))}</span></div>
      <div class="panel-row"><b>${e(T('آخر تحويل للقواعد'))}</b><span class="v">${e(st.fallbackAt ? at(st.fallbackAt) : T('ما صار'))}</span></div>
    </div>`,
  });

  return `${banner}${modesCard}${keyCard}${cols(usageCard, capCard)}${fallbackCard}`;
}

/* ---------------- pages ---------------- */

router.get('/', (req, res) => {
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');

  const cfg = scope.businessId ? botconfig.getConfig(db, scope.businessId) : null;
  if (!cfg) {
    return res.send(shell({
      lang,
      title: T('محرر البوت'),
      subtitle: '',
      active: 'bot',
      nav: pages.nav(scope, 'bot'),
    tabs: pages.agentTabs(scope, 'bot').map((item) => Object.assign({}, item, { label: T(item.label) })),
      userName: scope.name,
    railClinic: pages.railClinic(scope),
      body: `<div class="notice notice-warn"><strong>ما فيه عيادة بعد.</strong>
        <p>أضف عيادة من <a href="/admin/clinics/new">لوحة المالك</a> أول، وبعدها يشتغل محرر البوت.</p></div>`,
    }));
  }

  const tab = TABS.some((t) => t.key === req.query.tab) ? req.query.tab : 'overview';
  let body = '';
  if (tab === 'overview') body = overviewTab(db, scope, cfg, T, lang);
  else if (tab === 'knows') body = knowsTab(db, scope, cfg, T);
  else if (tab === 'abilities') body = abilitiesTab(cfg, scope, T);
  else if (tab === 'channels') body = channelsTab(cfg, scope, T);
  else if (tab === 'style') body = styleTab(db, scope, cfg, T);
  else if (tab === 'model') body = modelTab(db, scope, cfg, T);
  else if (tab === 'settings') body = settingsTab(db, scope, cfg, T, lang);
  else body = historyTab(db, scope, T, lang);

  res.send(shell({
    lang,
    title: T('محرر البوت'),
    subtitle: cfg.name + T(cfg.botEnabled ? ' · البوت شغّال' : ' · البوت متوقف'),
    active: 'bot',
    nav: pages.nav(scope, 'bot'),
    tabs: pages.agentTabs(scope, 'bot').map((item) => Object.assign({}, item, { label: T(item.label) })),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}${pages.switcher(scope, '/bot')}${pages.tabs(scope, tab, tabItems(T))}${body}`,
  }));
});

router.post('/save', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const tab = TABS.some((t) => t.key === req.body.tab) ? req.body.tab : 'overview';
  const body = Object.assign({}, req.body);
  // A checkbox that is not on the page must not be read as "off".
  if (body.use_emoji !== undefined) body.use_emoji = one(body.use_emoji);
  if (body.bot_enabled !== undefined) body.bot_enabled = one(body.bot_enabled);
  if (tab === 'abilities') body.abilities = '1';
  if (tab === 'knows') {
    const ids = req.body.knowledge_ids;
    body.knowledge_ids = ids ? [].concat(ids) : [];
  }
  const result = botconfig.saveConfig(db, scope.businessId, body, scope.name);
  const ok = result ? say(req, 'تم الحفظ: ') + result.summary : say(req, 'ما قدرنا نحفظ');
  res.redirect(pages.link('/bot', scope, { tab, ok }));
});

router.post('/toggle', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const biz = db.prepare('SELECT bot_enabled FROM businesses WHERE id = ?').get(scope.businessId);
  const next = biz && biz.bot_enabled ? 0 : 1;
  const result = botconfig.saveConfig(db, scope.businessId, { bot_enabled: next }, scope.name);
  res.redirect(pages.link('/bot', scope, { tab: 'overview', ok: result ? result.summary : say(req, 'تم') }));
});

router.post('/persona', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const personas = require('../lib/personas');
  const applied = personas.apply(db, scope.businessId, Number(req.body.persona_id), scope.name);
  const ok = applied ? say(req, 'تم تطبيق الشخصية: ') + applied.persona.name : say(req, 'الشخصية غير موجودة');
  res.redirect(pages.link('/bot', scope, { tab: 'style', ok }));
});

router.post('/restore/:id', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const result = botconfig.restoreVersion(db, Number(req.params.id), scope.businessId, scope.name);
  const ok = result ? say(req, 'تم استرجاع النسخة #') + req.params.id : say(req, 'ما قدرنا نسترجع هذي النسخة');
  res.redirect(pages.link('/bot', scope, { tab: 'history', ok }));
});


router.post('/model', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const body = Object.assign({}, req.body);
  // A mode card that was not the one picked still posts its value once; the
  // form sends one mode and the radios settle it.
  if (Array.isArray(body.mode)) body.mode = body.mode[body.mode.length - 1];
  const result = model.save(db, scope.businessId, body);
  const ok = result.ok ? say(req, result.summary) : say(req, result.error);
  res.redirect(pages.link('/bot', scope, { tab: 'model', ok }));
});

// The clinic's own daily figure. Empty hands the number back to the platform
// default; a zero or a word is the same as empty, so a slip cannot stop the bot.
router.post('/model/cap', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const set = require('../lib/aiCap').setClinicTokens(db, scope.businessId, req.body.ai_daily_tokens);
  const ok = say(req, set ? 'حد الموديل اليومي صار ' + set + ' توكن' : 'رجع حد الموديل اليومي لافتراضي المنصة');
  res.redirect(pages.link('/bot', scope, { tab: 'model', ok }));
});

router.post('/model/check', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  let out;
  try {
    out = await model.check(db, scope.businessId);
  } catch (err) {
    out = { ok: false, error: 'check_failed', note: err.message };
  }
  const ok = out.ok ? say(req, 'المفتاح شغّال') : out.error === 'no_key' ? say(req, 'ما فيه مفتاح محفوظ تفحصه') : say(req, 'الفحص ما نجح');
  res.redirect(pages.link('/bot', scope, { tab: 'model', ok }));
});

module.exports = router;
