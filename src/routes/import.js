'use strict';
// Importing a clinic's own list: pick the file, look at the plan, then write.
// Nothing is written until the person presses the button on the preview, and the
// preview is the same plan object the write uses.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, textarea, table, flash } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const importer = require('../lib/importer');
const exporter = require('../lib/exporter');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);
router.use(express.urlencoded({ extended: true, limit: '4mb' }));

const STATUS = {
  add: ['ينضاف', 'ok'],
  duplicate: ['متخطّي', 'muted'],
  bad: ['مرفوض', 'dgr'],
};

function ownerOnly(scope) {
  return !scope.role || scope.role === 'owner';
}

function picker(kind, scope, meta) {
  return card({
    title: 'استيراد ' + meta.label,
    desc: 'صدّر القائمة من Excel كـ CSV، واختار الملف. تقدر كمان تلصق الصفوف هنا مباشرة.',
    body: `<form method="post" action="${e(pages.link('/import/preview', scope))}" enctype="application/x-www-form-urlencoded">
      <input type="hidden" name="kind" value="${e(kind)}">
      <div class="field">
        <span class="field-label">الملف</span>
        <label class="file-pick">
          <input class="file-pick-input" type="file" accept=".csv,text/csv" data-import-file>
          <span class="file-pick-btn">اختر ملف CSV</span>
          <span class="file-pick-name" data-file-name>ما اخترت ملف بعد</span>
        </label>
        <span class="field-hint">الأعمدة المطلوبة: ${e(meta.columns.filter((c) => c.required).map((c) => c.label).join('، '))}. الباقي اختياري.</span>
      </div>
      ${kind === 'patients'
    ? `<label class="field"><span class="field-label">دولة أرقام المرضى</span>
        <select class="input" name="country">${Object.keys(importer.COUNTRIES).map((code) => `<option value="${e(code)}">${e(importer.COUNTRIES[code].label)} (+${e(importer.COUNTRIES[code].code)})</option>`).join('')}</select>
        <span class="field-hint">الرقم المحلي (05… أو 01…) يتحول لكود الدولة قبل الحفظ، فالتذكير يوصل والرقم ما يتكررش مرتين.</span>
      </label>`
    : ''}
      ${field('أو الصق الصفوف', textarea('text', '', { rows: 6, placeholder: meta.columns.map((c) => c.label).join(',') + '\n' }), 'أول سطر هو أسماء الأعمدة. العربي والإنجليزي مقبولين.')}
      <button class="btn btn-sm" type="submit">معاينة قبل الإضافة</button>
    </form>
    <script>
      document.querySelectorAll('[data-import-file]').forEach(function (input) {
        input.addEventListener('change', function () {
          var file = input.files && input.files[0];
          if (!file) return;
          var box = input.closest('form').querySelector('textarea[name=text]');
          var reader = new FileReader();
          reader.onload = function () { box.value = String(reader.result || ''); };
          reader.readAsText(file, 'utf-8');
        });
      });
    </script>`,
  });
}

function planPage(scope, kind, planned, text, country, lang) {
  const meta = importer.FIELDS[kind];
  const counts = planned.counts;
  const rows = planned.rows.map((row) => {
    const state = STATUS[row.status] || ['—', 'muted'];
    const cells = kind === 'patients'
      ? [row.name, row.phone || '—', row.birth_date || '—', row.notes || '—']
      : [row.name, row.price == null ? '—' : String(row.price), row.duration_minutes == null ? '—' : String(row.duration_minutes)];
    return `<tr>
      <td class="mono" dir="ltr">${e(String(row.line))}</td>
      ${cells.map((cell) => `<td>${e(String(cell))}</td>`).join('')}
      <td>${badge(state[0], state[1])}${row.reason ? `<div class="muted">${e(row.reason)}</div>` : ''}</td>
    </tr>`;
  }).join('');
  const headers = kind === 'patients'
    ? ['السطر', 'الاسم', 'الجوال', 'تاريخ الميلاد', 'ملاحظات', 'النتيجة']
    : ['السطر', 'الخدمة', 'السعر', 'المدة (دقيقة)', 'النتيجة'];
  return shell({
    lang,
    title: 'معاينة استيراد ' + meta.label,
    subtitle: 'ما انكتب شي بعد',
    active: 'patients',
    nav: pages.nav(scope, 'patients'),
    tabs: pages.agentTabs(scope, 'patients'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${card({
      title: 'الخطة قبل الإضافة',
      desc: 'اقرأ السطور المرفوضة قبل ما تضغط الزر. ما بينضاف شي غير السطور اللي مكتوب عليها «ينضاف».',
      actions: counts.add
        ? `<form method="post" action="${e(pages.link('/import/apply', scope))}">
            <input type="hidden" name="kind" value="${e(kind)}">
            <input type="hidden" name="country" value="${e(country || '')}">
            <textarea name="text" hidden>${e(text || '')}</textarea>
            <button class="btn btn-sm" type="submit">أضف ${e(String(counts.add))} ${e(kind === 'patients' ? 'مريض' : 'خدمة')}</button>
          </form>`
        : badge('ما فيه شي ينضاف', 'muted'),
      body: `<div class="num-grid">
          ${[['كل السطور', counts.total], ['تنضاف', counts.add], ['متخطّية', counts.duplicate], ['مرفوضة', counts.bad]]
    .map((pair) => `<div class="num-tile"><div class="num-label">${e(pair[0])}</div><div class="num-value mono" dir="ltr">${e(String(pair[1]))}</div></div>`).join('')}
        </div>
        ${table(headers, rows ? [rows] : [], 'ما فيه سطور في الملف.')}
        <p class="num-note">المتخطّي رقمه موجود عند العيادة أصلاً أو متكرر في نفس الملف. المرفوض مكتوب جنبه السبب.</p>
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/import', scope))}">ملف تاني</a>`,
    })}`,
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  if (!ownerOnly(scope)) {
    return res.status(403).send(shell({
    lang: i18n.langOf(req),
      title: 'ما عندك صلاحية',
      active: 'patients',
      nav: pages.nav(scope, 'patients'),
      userName: scope.name,
    railClinic: pages.railClinic(scope),
      body: card({ title: 'ما عندك صلاحية', desc: 'الاستيراد للمالك بس.', body: '' }),
    }));
  }
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'استيراد',
    subtitle: scope.business ? scope.business.name : '',
    active: 'patients',
    nav: pages.nav(scope, 'patients'),
    tabs: pages.agentTabs(scope, 'patients'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/import')}
    ${picker('patients', scope, importer.FIELDS.patients)}
    ${picker('services', scope, importer.FIELDS.services)}
    ${card({
      title: 'تصدير كل بيانات العيادة',
      desc: 'ملف واحد يفتح في Excel فيه المرضى والحجوزات والخدمات والأطباء وسجل الأتمتة، وأول سطر فيه بيقول إيه الملف ده واتاخد امتى.',
      body: `<a class="btn btn-sm" href="${e(pages.link('/import/export.csv', scope))}">نزّل الملف</a>`,
    })}`,
  }));
});

router.get('/export.csv', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  if (!ownerOnly(scope)) return res.redirect(pages.link('/import', scope, { err: 'التصدير للمالك بس.' }));
  const clinic = db.prepare('SELECT name, serial FROM businesses WHERE id = ?').get(scope.businessId);
  const date = new Date().toISOString().slice(0, 10);
  const csv = exporter.all(db, scope.businessId, { clinic: clinic.name, date });
  // The BOM is what makes Excel read the Arabic as Arabic.
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bot-studio-${clinic.serial}-${date}.csv"`);
  res.send('\ufeff' + csv);
});

router.post('/preview', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  if (!ownerOnly(scope)) return res.redirect(pages.link('/import', scope, { err: 'الاستيراد للمالك بس.' }));
  const kind = String(req.body.kind || '');
  const planned = importer.plan(db, scope.businessId, kind, req.body.text, { country: req.body.country });
  if (!planned.ok) {
    const why = planned.error === 'missing_columns'
      ? 'الملف ناقص عمود مطلوب: ' + planned.missing.join('، ')
      : planned.error === 'empty' ? 'الملف فاضي.' : 'ما قدرنا نقرا الملف.';
    return res.redirect(pages.link('/import', scope, { err: why }));
  }
  res.send(planPage(scope, kind, planned, String(req.body.text || ''), req.body.country, i18n.langOf(req)));
});

router.post('/apply', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  if (!ownerOnly(scope)) return res.redirect(pages.link('/import', scope, { err: 'الاستيراد للمالك بس.' }));
  const kind = String(req.body.kind || '');
  // The plan is rebuilt from the same text server-side; the browser cannot post
  // a plan of its own making.
  const planned = importer.plan(db, scope.businessId, kind, req.body.text, { country: req.body.country });
  if (!planned.ok) return res.redirect(pages.link('/import', scope, { err: 'ما قدرنا نقرا الملف.' }));
  const result = importer.apply(db, scope.businessId, kind, planned);
  const said = 'أضفنا ' + result.added + ' ' + (kind === 'patients' ? 'مريض' : 'خدمة')
    + (result.skipped ? '، وتخطّينا ' + result.skipped : '') + '.';
  res.redirect(pages.link('/import', scope, { ok: said }));
});

module.exports = router;
