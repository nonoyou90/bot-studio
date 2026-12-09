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

// Written here in both languages rather than swapped by the dictionary: this
// page is about a file the clinic made, and the column names it typed are theirs.
function T(lang, ar, en) { return lang === 'en' ? en : ar; }

const STATUS = {
  add: ['ينضاف', 'Added', 'ok'],
  duplicate: ['متخطّي', 'Skipped', 'muted'],
  bad: ['مرفوض', 'Rejected', 'dgr'],
};

// The reasons the importer writes itself, in the same order the file says them.
// A reason with a value in it keeps that value exactly as the clinic typed it.
const REASONS = [
  ['الاسم فاضي', 'The name is empty'],
  ['رقم الجوال مش صحيح: ', 'Not a valid mobile: '],
  ['الرقم متكرر في نفس الملف', 'The same number appears twice in the file'],
  ['الرقم موجود عند العيادة', 'The number is already in the clinic'],
  ['السعر مش رقم: ', 'The price is not a number: '],
  ['الخدمة متكررة في نفس الملف', 'The same service appears twice in the file'],
  ['الخدمة موجودة عند العيادة', 'The service is already in the clinic'],
].sort((a, b) => b[0].length - a[0].length);

function reasonText(lang, reason) {
  const text = String(reason || '');
  if (lang !== 'en' || !text) return text;
  for (const [ar, en] of REASONS) {
    if (text === ar) return en;
    if (text.startsWith(ar)) return en + text.slice(ar.length);
  }
  return text;
}

function labelOf(meta, lang) {
  return lang === 'en' ? meta.en || meta.label : meta.label;
}

function columnName(column, lang) {
  return lang === 'en' ? column.en || column.key : column.label;
}

function ownerOnly(scope) {
  return !scope.role || scope.role === 'owner';
}

function picker(kind, scope, meta, lang) {
  const columns = meta.columns.filter((c) => c.required).map((c) => columnName(c, lang)).join(T(lang, '، ', ', '));
  return card({
    title: T(lang, 'استيراد ', 'Import ') + labelOf(meta, lang),
    desc: T(lang, 'صدّر القائمة من Excel كملف CSV، واختر الملف. تقدر كذلك تلصق الصفوف هنا مباشرة.',
      'Export the list from Excel as CSV and choose the file. You can also paste the rows here.'),
    body: `<form method="post" action="${e(pages.link('/import/preview', scope))}" enctype="application/x-www-form-urlencoded">
      <input type="hidden" name="kind" value="${e(kind)}">
      <div class="field">
        <span class="field-label">${T(lang, 'الملف', 'File')}</span>
        <label class="file-pick">
          <input class="file-pick-input" type="file" accept=".csv,text/csv" data-import-file>
          <span class="file-pick-btn">${T(lang, 'اختر ملف CSV', 'Choose a CSV file')}</span>
          <span class="file-pick-name" data-file-name>${T(lang, 'ما فيه ملف مختار للحين', 'No file chosen yet')}</span>
        </label>
        <span class="field-hint">${T(lang, 'الأعمدة المطلوبة: ', 'Required columns: ')}${e(columns)}. ${T(lang, 'الباقي اختياري.', 'The rest are optional.')}</span>
      </div>
      ${kind === 'patients'
    ? `<label class="field"><span class="field-label">${T(lang, 'دولة أرقام المرضى', "The country of the patients' numbers")}</span>
        <select class="input" name="country">${Object.keys(importer.COUNTRIES).map((code) => `<option value="${e(code)}">${e(lang === 'en' ? importer.COUNTRIES[code].en : importer.COUNTRIES[code].label)} (+${e(importer.COUNTRIES[code].code)})</option>`).join('')}</select>
        <span class="field-hint">${T(lang,
      'الرقم المحلي (05… أو 01…) يتحول إلى كود الدولة قبل الحفظ، فالتذكير يوصل، والرقم ما يتكرر مرتين.',
      'A local number (05… or 01…) is turned into the country code before saving, so a reminder reaches the right person and the same number is never stored twice.')}</span>
      </label>`
    : ''}
      ${field(T(lang, 'أو الصق الصفوف', 'Or paste the rows'),
    textarea('text', '', { rows: 6, placeholder: meta.columns.map((c) => columnName(c, lang)).join(',') + '\n' }),
    T(lang, 'أول سطر هو أسماء الأعمدة. العربي والإنجليزي مقبولين.', 'The first line is the column names. Arabic and English are both accepted.'))}
      <button class="btn btn-sm" type="submit">${T(lang, 'معاينة قبل الإضافة', 'Preview before adding')}</button>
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
    const state = STATUS[row.status] || ['—', '—', 'muted'];
    const cells = kind === 'patients'
      ? [row.name, row.raw_phone || row.phone || '—', row.birth_date || '—', row.notes || '—',
        row.status === 'add' ? T(lang, row.marketing ? 'نعم' : 'لا', row.marketing ? 'Yes' : 'No') : '—']
      : [row.name, row.price == null ? '—' : String(row.price), row.duration_minutes == null ? '—' : String(row.duration_minutes)];
    return `<tr>
      <td class="mono" dir="ltr">${e(String(row.line))}</td>
      ${cells.map((cell) => `<td>${e(String(cell))}</td>`).join('')}
      <td>${badge(T(lang, state[0], state[1]), state[2])}${row.reason ? `<div class="muted">${e(reasonText(lang, row.reason))}</div>` : ''}</td>
    </tr>`;
  }).join('');
  const headers = kind === 'patients'
    ? [T(lang, 'السطر', 'Line'), T(lang, 'الاسم', 'Name'), T(lang, 'الجوال', 'Mobile'),
      T(lang, 'تاريخ الميلاد', 'Birth date'), T(lang, 'ملاحظات', 'Notes'),
      T(lang, 'رسائل تسويقية', 'Marketing'), T(lang, 'النتيجة', 'Result')]
    : [T(lang, 'السطر', 'Line'), T(lang, 'الخدمة', 'Service'), T(lang, 'السعر', 'Price'),
      T(lang, 'المدة (دقيقة)', 'Duration (min)'), T(lang, 'النتيجة', 'Result')];
  const noun = kind === 'patients'
    ? T(lang, 'مريض', counts.add === 1 ? 'patient' : 'patients')
    : T(lang, 'خدمة', counts.add === 1 ? 'service' : 'services');
  return shell({
    lang,
    title: T(lang, 'معاينة استيراد ', 'Import preview: ') + labelOf(meta, lang),
    subtitle: T(lang, 'ما اتكتب فيه شي للحين', 'Nothing written yet'),
    active: 'patients',
    nav: pages.nav(scope, 'patients'),
    tabs: pages.agentTabs(scope, 'patients'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${card({
      title: T(lang, 'الخطة قبل الإضافة', 'The plan before adding'),
      desc: T(lang, 'اقرأ السطور المرفوضة قبل ما تضغط الزر. ما ينضاف شي إلا السطور المكتوب عليها «ينضاف».',
        'Read the rejected lines before pressing the button. Nothing is added except the lines marked Added.'),
      actions: counts.add
        ? `<form method="post" action="${e(pages.link('/import/apply', scope))}">
            <input type="hidden" name="kind" value="${e(kind)}">
            <input type="hidden" name="country" value="${e(country || '')}">
            <textarea name="text" hidden>${e(text || '')}</textarea>
            <button class="btn btn-sm" type="submit">${T(lang, 'أضف ' + counts.add + ' ' + noun, 'Add ' + counts.add + ' ' + noun)}</button>
          </form>`
        : badge(T(lang, 'ما فيه شي ينضاف', 'Nothing to add'), 'muted'),
      body: `<div class="num-grid">
          ${[[T(lang, 'كل السطور', 'All lines'), counts.total], [T(lang, 'تنضاف', 'To add'), counts.add],
    [T(lang, 'متخطّي', 'Skipped'), counts.duplicate], [T(lang, 'مرفوض', 'Rejected'), counts.bad]]
      .concat(kind === 'patients'
        ? [[T(lang, 'عليهم موافقة تسويقية', 'With a marketing yes'), counts.marketing || 0]]
        : [])
    .map((pair) => `<div class="num-tile"><div class="num-label">${e(pair[0])}</div><div class="num-value mono" dir="ltr">${e(String(pair[1]))}</div></div>`).join('')}
        </div>
        ${table(headers, rows ? [rows] : [], T(lang, 'ما فيه سطور في الملف.', 'The file has no lines.'))}
        <p class="num-note">${T(lang, 'السطر المتخطّي رقمه موجود عند العيادة من قبل، أو متكرر في نفس الملف. والسطر المرفوض مكتوب جنبه السبب.',
    'A skipped line is a number the clinic already has, or one that appears twice in the same file. A rejected line says why beside it.')}</p>
        ${kind === 'patients' ? `<p class="num-note">${T(lang,
    'عمود الموافقة التسويقية يقبل نعم/لا أو y/n أو 1/0. الخانة الفاضية، أو أي كلمة ما نقدر نقراها، تنحسب «لا»، لأن السكوت ما هو موافقة. وكل سطر عليه «نعم» يتسجل معاه موافقة تسويقية، والسطر نفسه هو المرجع اللي ترجع له العيادة لو أحد سأل. والرقم اللي سحب موافقته من قبل ما ترجع له موافقة من ملف قديم.',
    'The marketing column takes yes/no, y/n or 1/0. A blank cell, or anything we cannot read, counts as no, because silence is not consent. Only the lines marked Yes get a consent row written, and the line is its evidence. A number that withdrew earlier is not granted again by an old file.')}</p>` : ''}
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/import', scope))}">${T(lang, 'ملف ثاني', 'Another file')}</a>`,
    })}`,
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  if (!ownerOnly(scope)) {
    return res.status(403).send(shell({
      lang,
      title: T(lang, 'ما عندك صلاحية', 'You do not have permission'),
      active: 'patients',
      nav: pages.nav(scope, 'patients'),
      userName: scope.name,
      railClinic: pages.railClinic(scope),
      body: card({
        title: T(lang, 'ما عندك صلاحية', 'You do not have permission'),
        desc: T(lang, 'الاستيراد للمالك بس.', 'Importing is for the owner only.'),
        body: '',
      }),
    }));
  }
  res.send(shell({
    lang,
    title: T(lang, 'استيراد', 'Import'),
    subtitle: scope.business ? scope.business.name : '',
    active: 'patients',
    nav: pages.nav(scope, 'patients'),
    tabs: pages.agentTabs(scope, 'patients'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/import', lang)}
    ${picker('patients', scope, importer.FIELDS.patients, lang)}
    ${picker('services', scope, importer.FIELDS.services, lang)}
    ${card({
      title: T(lang, 'تصدير كل بيانات العيادة', 'Export all the clinic data'),
      desc: T(lang, 'ملف واحد يفتح في Excel، فيه المرضى والحجوزات والخدمات والأطباء وسجل الأتمتة، وأول سطر فيه يوضح وش الملف هذا ومتى أُخذ.',
        'One file that opens in Excel with the patients, bookings, services, doctors and the automation log, and a first line saying what the file is and when it was taken.'),
      body: `<a class="btn btn-sm" href="${e(pages.link('/import/export.csv', scope))}">${T(lang, 'نزّل الملف', 'Download the file')}</a>`,
    })}`,
  }));
});

router.get('/export.csv', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  if (!ownerOnly(scope)) {
    return res.redirect(pages.link('/import', scope, { err: T(lang, 'التصدير للمالك بس.', 'Exporting is for the owner only.') }));
  }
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
  const lang = i18n.langOf(req);
  if (!ownerOnly(scope)) {
    return res.redirect(pages.link('/import', scope, { err: T(lang, 'الاستيراد للمالك بس.', 'Importing is for the owner only.') }));
  }
  const kind = String(req.body.kind || '');
  const planned = importer.plan(db, scope.businessId, kind, req.body.text, { country: req.body.country });
  if (!planned.ok) {
    const why = planned.error === 'missing_columns'
      ? T(lang, 'الملف ناقص عمود مطلوب: ', 'The file is missing a required column: ')
        + planned.missing.map((c) => {
          const column = (importer.FIELDS[kind] ? importer.FIELDS[kind].columns : []).find((col) => col.label === c);
          return column ? columnName(column, lang) : c;
        }).join(T(lang, '، ', ', '))
      : planned.error === 'empty'
        ? T(lang, 'الملف فاضي.', 'The file is empty.')
        : T(lang, 'ما قدرنا نقرا الملف.', 'We could not read the file.');
    return res.redirect(pages.link('/import', scope, { err: why }));
  }
  res.send(planPage(scope, kind, planned, String(req.body.text || ''), req.body.country, lang));
});

router.post('/apply', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  if (!ownerOnly(scope)) {
    return res.redirect(pages.link('/import', scope, { err: T(lang, 'الاستيراد للمالك بس.', 'Importing is for the owner only.') }));
  }
  const kind = String(req.body.kind || '');
  // The plan is rebuilt from the same text server-side; the browser cannot post
  // a plan of its own making.
  const planned = importer.plan(db, scope.businessId, kind, req.body.text, { country: req.body.country });
  if (!planned.ok) {
    return res.redirect(pages.link('/import', scope, { err: T(lang, 'ما قدرنا نقرا الملف.', 'We could not read the file.') }));
  }
  const result = importer.apply(db, scope.businessId, kind, planned);
  const noun = kind === 'patients'
    ? T(lang, 'مريض', result.added === 1 ? 'patient' : 'patients')
    : T(lang, 'خدمة', result.added === 1 ? 'service' : 'services');
  const said = T(lang, 'أضفنا ' + result.added + ' ' + noun, 'Added ' + result.added + ' ' + noun)
    + (result.skipped
      ? T(lang, '، وتخطّينا ' + result.skipped, ', skipped ' + result.skipped)
      : '')
    + (result.granted
      ? T(lang, '، وسجلنا ' + result.granted + ' موافقة تسويقية', ', recorded ' + result.granted + ' marketing consent')
      : '')
    + (result.held
      ? T(lang, '، و' + result.held + ' رقم سحب موافقته من قبل فما رجعناها', ', and ' + result.held + ' had withdrawn before, so no consent was written back')
      : '') + '.';
  res.redirect(pages.link('/import', scope, { ok: said }));
});

module.exports = router;
