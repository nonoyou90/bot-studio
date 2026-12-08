'use strict';
// /assistant — write a request in plain Arabic, see the exact change with the
// before and after, confirm, and it is applied with a version in the history.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, textarea, table, flash, stamp, whenAr } = require('../views/layout');
const staff = require('../lib/staff');
const assistant = require('../lib/assistant');
const llm = require('../lib/llm');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

const EXAMPLES = [
  'خلّ البوت يرد بالإماراتي',
  'اقفل ذكر الأسعار',
  'خلّ الردود قصيرة',
  'أضف خدمة تنظيف الأسنان بـ250 ريال ومدتها 30 دقيقة',
  'خلّ الترحيب: هلا بك في عيادة الابتسامة، كيف نقدر نخدمك؟',
];

const ACTION_LABEL = {
  set_dialect: 'لهجة البوت',
  set_ability: 'صلاحية',
  set_length: 'طول الرد',
  set_greeting: 'رسالة الترحيب',
  add_service: 'خدمة جديدة',
};

function page(req, scope, extra) {
  const db = getDb();
  const lang = i18n.langOf(req);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const cfg = llm.getConfig();
  const changes = assistant.recent(db, scope.businessId, 12);

  // The before and after are the clinic's own values, so they are isolated in
  // English and the two words between them are written here, not swapped later.
  const pair = (row) => (lang === 'en'
    ? 'From ' + e(i18n.isolateArabic(row.before_text || '')) + ' to ' + e(i18n.isolateArabic(row.after_text || ''))
    : 'من ' + e(row.before_text || '') + ' إلى ' + e(row.after_text || ''));
  const rows = changes.map((row) => `<tr>
    <td class="mono">${e(whenAr(row.created_at))}</td>
    <td>${e(row.request || '')}</td>
    <td>${e(i18n.t(lang, ACTION_LABEL[row.action] || row.action))}</td>
    <td>${pair(row)}</td>
    <td>${row.undone_at ? badge(i18n.t(lang, 'تراجعنا عنها'), 'muted') : badge(i18n.t(lang, 'مطبّقة'), 'ok')}</td>
    <td>${row.undone_at ? '' : `<form method="post" action="/assistant/undo/${row.id}"><button class="btn btn-sm btn-ghost" type="submit">${e(i18n.t(lang, 'تراجع'))}</button></form>`}</td>
  </tr>`);

  return shell({
    lang,
    title: i18n.t(lang, 'المساعد'),
    subtitle: biz ? biz.name : '',
    active: 'assistant',
    nav: pages.nav(scope, 'assistant'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: i18n.html(lang, `${flash(req)}
    ${pages.switcher(scope, '/assistant')}
    ${cfg && cfg.configured ? '' : `<div class="flash flash-warn">مفتاح الموديل مو مضبوط، فالمساعد الحين يفهم أوامر الإعدادات المباشرة بس (لهجة، أسلوب، صلاحيات، ترحيب، خدمة). أي طلب ثاني بيرد «مش فاهم الطلب».</div>`}
    ${card({
      title: 'اكتب طلبك بالعربي',
      desc: 'المساعد يقرأ إعدادات البوت الحالية، ويعرض التغيير قبل وبعد. ما يطبّق شي إلا بعد ما تأكّد.',
      body: `<form method="post" action="${e(pages.link('/assistant/preview', scope))}">
        ${field('الطلب', textarea('request', req.body && req.body.request ? req.body.request : '', { rows: 3, placeholder: 'مثال: اقفل ذكر الأسعار' }))}
        <div class="row-actions">
          <button class="btn btn-sm" type="submit">شوف التغيير</button>
        </div>
        <p class="muted">أمثلة: ${EXAMPLES.map((x) => `<span class="chip">${e(lang === 'en' ? i18n.isolateArabic(x) : x)}</span>`).join(' ')}</p>
      </form>`,
    })}
    ${extra || ''}
    ${card({
      title: 'تغييرات المساعد',
      desc: 'كل تغيير ينحفظ كنسخة في سجل البوت باسم «المساعد الذكي»، وتقدر ترجع عنه من هنا أو من سجل النسخ.',
      actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/bot', scope, { tab: 'history' }))}">سجل النسخ</a>`,
      body: table(['الوقت', 'الطلب', 'النوع', 'قبل → بعد', 'الحالة', ''], rows, 'ما فيه تغييرات من المساعد بعد.'),
    })}`),
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  res.send(page(req, scope, ''));
});

router.post('/preview', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const request = String(req.body.request || '').trim();
  const change = await assistant.preview(db, scope.businessId, request);
  change.request = request;

  if (!change.ok) {
    const box = `<div class="flash flash-err">${e(change.message || 'مش فاهم الطلب.')}</div>`;
    return res.send(page(req, scope, box));
  }

  const preview = card({
    title: 'التغيير المقترح',
    desc: 'راجعه قبل التطبيق. ما انطبق شي إلى الآن.',
    actions: badge(ACTION_LABEL[change.action] || change.action, 'muted'),
    body: `<div class="preview-grid">
      <div class="preview-col"><div class="muted">قبل التغيير</div><div class="preview-value">${e(lang === 'en' ? i18n.isolateArabic(String(change.before == null ? '' : change.before)) : change.before)}</div></div>
      <div class="preview-col"><div class="muted">بعد التغيير</div><div class="preview-value preview-after">${e(lang === 'en' ? i18n.isolateArabic(String(change.after == null ? '' : change.after)) : change.after)}</div></div>
    </div>
    <p class="muted">${e(change.summary || '')}</p>
    <form method="post" action="${e(pages.link('/assistant/apply', scope))}">
      <input type="hidden" name="request" value="${e(request)}">
      <div class="row-actions">
        <button class="btn btn-sm" type="submit">أكّد وطبّق</button>
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/assistant', scope))}">إلغاء</a>
      </div>
    </form>`,
  });
  res.send(page(req, scope, preview));
});

router.post('/apply', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const request = String(req.body.request || '').trim();
  const change = await assistant.preview(db, scope.businessId, request);
  change.request = request;
  const back = pages.link('/assistant', scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!change.ok) {
    return res.redirect(back + sep + 'err=' + encodeURIComponent(change.message || 'مش فاهم الطلب.'));
  }
  const out = assistant.apply(db, scope.businessId, change, assistant.AUTHOR);
  if (!out.ok) {
    return res.redirect(back + sep + 'err=' + encodeURIComponent('ما قدرنا نطبّق التغيير.'));
  }
  res.redirect(back + sep + 'ok=' + encodeURIComponent('تم: ' + (change.summary || '') + ' — وانحفظت نسخة في سجل البوت باسم المساعد.'));
});

router.post('/undo/:id', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = assistant.undoChange(db, scope.businessId, Number(req.params.id), scope.name);
  const back = pages.link('/assistant', scope);
  const sep = back.includes('?') ? '&' : '?';
  res.redirect(back + sep + (out.ok ? 'ok=' : 'err=') + encodeURIComponent(out.ok ? 'ترجعنا عن التغيير، وانحفظت نسخة بالتراجع.' : 'ما قدرنا نتراجع عن هذا التغيير.'));
});

module.exports = router;
