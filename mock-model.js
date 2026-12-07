'use strict';
// Builds a static mock of the bot model screen so the layout can be reviewed
// before any route exists. Writes public/mock-model.html, which is deleted
// after the screenshot; nothing here ships.
const fs = require('fs');
const path = require('path');
const pages = require('./src/lib/botpages');
const { shell, e, card, field, input, select, badge } = require('./src/views/layout');

const scope = {
  isAdmin: false,
  businessId: 1,
  name: 'عيادة الابتسامة',
  staffName: 'ريم',
  isOwner: true,
  clinics: [],
  business: { id: 1, name: 'عيادة الابتسامة', slug: 'alibtisama', serial: 'BS-100001' },
};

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

function modeCard(o) {
  return `<label class="mode-card${o.selected ? ' is-on' : ''}${o.down ? ' is-down' : ''}">
    <span class="mode-top">
      <span class="mode-radio" aria-hidden="true"></span>
      <span class="mode-title">${e(o.title)}</span>
      ${o.chip ? badge(o.chip, o.chipKind || 'muted') : ''}
    </span>
    <span class="mode-line">${e(o.line)}</span>
    <span class="mode-list">${o.points.map((p) => `<span>${e(p)}</span>`).join('')}</span>
  </label>`;
}

const warn = `<div class="notice notice-warn">
  <strong>مفتاح العيادة متوقف من 12:40 ظهرًا — البوت يرد الآن بالقواعد فقط.</strong>
  <p>آخر محاولة رجعت 401 (المفتاح غير صالح). المرضى ما انقطعوا: الأسعار والمواعيد والحجز شغالة. حدّث المفتاح أو ارجع لموديل المنصة.</p>
</div>`;

const modes = `<div class="mode-grid">
  ${modeCard({
    title: 'قواعد بس',
    chip: 'بدون تكلفة',
    line: 'بدون موديل وبدون مفتاح. يرد من بيانات العيادة فقط.',
    points: ['الأسعار والمواعيد والحجز والتحويل تشتغل كاملة', 'أي سؤال خارجها يتحوّل لموظف', 'ما يستهلك أي رصيد'],
  })}
  ${modeCard({
    title: 'موديل المنصة',
    line: 'الموديل على حسابنا، بسقف شهري لكل عيادة.',
    points: ['ردود طبيعية على الأسئلة المفتوحة', 'سقف توكنات وتنبيه عند ٨٠٪', 'إذا وصل السقف يرجع للقواعد تلقائي'],
  })}
  ${modeCard({
    title: 'مفتاح العيادة',
    chip: 'متوقف',
    chipKind: 'danger',
    selected: true,
    down: true,
    line: 'عيادتك تدفع على حسابها، ونحن نستخدم مفتاحها.',
    points: ['Claude أو OpenAI أو Gemini', 'ينحفظ مشفّر وما ينعرض كامل', 'لو توقف، البوت يكمل بالقواعد'],
  })}
</div>`;

const keyPanel = card({
  title: 'مفتاح العيادة',
  desc: 'يُحفظ مشفّرًا، ويظهر منه آخر أربعة أحرف فقط.',
  actions: '<span class="badge badge-danger">متوقف · 401</span>',
  body: `<div class="row2">
    ${field('المزوّد', select('provider', [
      { value: 'anthropic', label: 'Anthropic — Claude' },
      { value: 'openai', label: 'OpenAI — GPT' },
      { value: 'gemini', label: 'Google — Gemini' },
    ], 'anthropic'))}
    ${field('الموديل', select('model', [
      { value: 'claude-sonnet', label: 'Claude Sonnet' },
      { value: 'claude-haiku', label: 'Claude Haiku (أسرع وأرخص)' },
    ], 'claude-haiku'))}
  </div>
  ${field('المفتاح', `<div class="key-row">${input('api_key', '••••••••••••••••••••3f9a', { type: 'password' })}<button class="btn btn-ghost" type="button">افحص المفتاح</button></div>`, 'آخر فحص: 12:40 ظهرًا · رجع 401. آخر نجاح: أمس 9:12 م.')}
  <div class="panel-row"><b>الحالة</b><span class="v">${badge('متوقف', 'danger')} <span class="muted">· البوت يرد بالقواعد من 12:40</span></span></div>`,
});

const sideCards = `<div class="row2" style="align-items:start">
  ${card({
    title: 'الاستخدام هذا الشهر',
    desc: 'سقف الخطة والتنبيه.',
    body: `<div class="meter"><span style="width:25%"></span></div>
      <div class="panel-row"><b>محادثات</b><span class="v mono">1,240 / 5,000</span></div>
      <div class="panel-row"><b>توكنات الموديل</b><span class="v mono">318 ألف / 1.2 مليون</span></div>
      <div class="panel-row"><b>تنبيه عند</b><span class="v">٨٠٪ · يوصلك في الإشعارات</span></div>`,
  })}
  ${card({
    title: 'لو توقف الموديل',
    desc: 'ما يصير مريض بدون رد.',
    body: `<div class="panel-list">
      <div class="panel-row"><b>يرد بالقواعد فورًا</b><span class="v">الأسعار والمواعيد والحجز</span></div>
      <div class="panel-row"><b>يكتب تنبيه هنا</b><span class="v">ومن الإشعارات</span></div>
      <div class="panel-row"><b>ما يوقف المحادثة</b><span class="v">ولا يخلي المريض ينتظر</span></div>
      <div class="panel-row"><b>آخر تحويل للقواعد</b><span class="v">اليوم 12:40 ظهرًا</span></div>
    </div>`,
  })}
</div>`;

const voice = card({
  title: 'الرسائل الصوتية',
  desc: 'مفتاح ElevenLabs لكل عيادة. الإرسال غير مفعّل بعد.',
  actions: badge('قيد التجهيز', 'warn'),
  body: `<div class="row2">
    ${field('مفتاح ElevenLabs', input('voice_key', '', { type: 'password', placeholder: 'xi-...' }), 'ينحفظ مشفّرًا مثل مفتاح الموديل.')}
    ${field('الصوت', select('voice', [{ value: 'sara', label: 'سارة — هادئ وودود' }], 'sara'), 'يُختار بعد ما يشتغل رقم الواتساب.')}
  </div>
  <div class="panel-row"><b>الإرسال</b><span class="v">${badge('متوقف', 'muted')} <span class="muted">· يُفتح بعد رقم الواتساب وطريقة الدفع</span></span></div>`,
});

const body = `${pages.switcher(scope, '/bot')}${pages.tabs(scope, 'model', TABS)}
${warn}
${card({ title: 'مين يرد على المرضى', desc: 'اختيار واحد لكل عيادة. الافتراضي: موديل المنصة.', body: modes })}
${keyPanel}
${sideCards}
${voice}`;

const html = shell({
  title: 'محرر البوت',
  subtitle: 'عيادة الابتسامة · الموديل',
  active: 'bot',
  nav: pages.nav(scope, 'bot'),
  userName: scope.name,
  roleLabel: 'صاحبة العيادة',
  body,
});

const out = path.join(__dirname, 'public', 'mock-model.html');
fs.writeFileSync(out, html.replace('href="/assets/style.css"', 'href="/assets/style.css"'), 'utf8');
console.log('written', out, html.length);
