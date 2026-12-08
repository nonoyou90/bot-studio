'use strict';
// /knowledge — knowledge bases per clinic: create a base, add what the bot
// should know (notes, Q&A, pasted text, uploaded text/markdown file), search
// inside it, and link it to the bot.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, select, table, flash, stamp, whenAr, activity } = require('../views/layout');
const staff = require('../lib/staff');
const knowledge = require('../lib/knowledge');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

const KINDS = [
  { value: 'note', label: 'ملاحظة' },
  { value: 'qa', label: 'سؤال وجواب' },
  { value: 'text', label: 'نص جاهز' },
  { value: 'file', label: 'ملف نصي' },
];

const KIND_LABEL = { note: 'ملاحظة', qa: 'سؤال وجواب', text: 'نص', file: 'ملف' };
const KIND_EN = { note: 'Note', qa: 'Question and answer', text: 'Text', file: 'File' };

function entryRow(entry, withBase, tz, T, lang) {
  const title = entry.kind === 'qa' ? entry.question : (entry.title || T('بدون عنوان', 'No title'));
  const preview = entry.kind === 'qa' ? entry.answer : entry.body;
  return `<tr>
    <td>${badge(T(KIND_LABEL[entry.kind] || entry.kind, (KIND_EN[entry.kind] || entry.kind)), entry.kind === 'qa' ? 'ok' : 'muted')}</td>
    ${withBase ? `<td>${e(entry.base_name || '')}</td>` : ''}
    <td><strong>${e(title || '')}</strong>
      <div class="muted">${e(String(preview || '').slice(0, 110))}${String(preview || '').length > 110 ? '…' : ''}</div></td>
    <td class="mono">${e(lang === 'en' ? i18n.dateEn(String(entry.created_at || '').slice(0, 10)) : whenAr(entry.created_at, tz))}</td>
  </tr>`;
}

/* ---------------- list + search ---------------- */

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const q = String(req.query.q || '').trim();
  const tz = scope.businessId ? (db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(scope.businessId) || {}).timezone : null;
  const bases = scope.businessId ? knowledge.listBases(db, scope.businessId) : [];
  const results = q && scope.businessId ? knowledge.searchEntries(db, scope.businessId, q) : [];

  const cards = bases.map((b) => `<a class="kb-card" href="${e(pages.link('/knowledge/' + b.id, scope))}">
    <div class="kb-card-head"><strong>${e(b.name)}</strong>
      ${b.linked ? badge(T('مربوطة بالبوت', 'Linked to the bot'), 'ok') : badge(T('غير مربوطة', 'Not linked'), 'muted')}</div>
    <p class="muted">${e(b.description || T('بدون وصف', 'No description'))}</p>
    <div class="kb-card-foot"><span>${e(i18n.counted(lang, b.entries, 'entry', ['entry', 'entries']))}</span><span>${T('فتح ←', 'Open →')}</span></div>
  </a>`).join('');

  const recent = scope.businessId ? knowledge.recentEntries(db, scope.businessId, 6) : [];
  const recentRows = recent.map((entry) => ({
    icon: entry.kind === 'qa' ? 'chat' : 'book',
    title: entry.kind === 'qa' ? (entry.question || T('سؤال', 'Question')) : (entry.title || T('معلومة', 'Entry')),
    sub: (entry.base_name || '') + ' · ' + (lang === 'en' ? (KIND_EN[entry.kind] || entry.kind) : (KIND_LABEL[entry.kind] || entry.kind)),
    href: pages.link('/knowledge/' + entry.base_id, scope),
    time: lang === 'en' ? i18n.dateEn(String(entry.created_at || '').slice(0, 10)) : whenAr(entry.created_at, tz),
  }));

  const resultTable = q
    ? table([T('النوع', 'Kind'), T('القاعدة', 'Base'), T('المعلومة', 'Entry'), T('أُضيفت', 'Added')],
      [results.map((r) => entryRow(r, true, tz, T, lang)).join('')],
      T('ما فيه نتيجة في قواعد المعرفة لهذا البحث.', 'No knowledge base entry matches this search.'))
    : '';

  res.send(shell({
    lang,
    title: T('قواعد المعرفة', 'Knowledge bases'),
    subtitle: scope.business ? scope.business.name : '',
    active: 'knowledge',
    nav: pages.nav(scope, 'knowledge'),
    tabs: pages.agentTabs(scope, 'knowledge'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    roleLabel: T('فريق العيادة', 'Clinic team'),
    actions: `<button class="btn btn-sm" type="button" data-modal-open="kb-new">${T('قاعدة جديدة', 'New base')}</button>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/knowledge')}
    <form class="inbox-filters" method="get" action="/knowledge">
      <label class="field" style="min-width:300px"><span class="field-label">${T('بحث داخل كل القواعد', 'Search every base')}</span>
        <input class="input" name="q" value="${e(q)}" placeholder="${T('مثال: تأمين، دوام رمضان، سن التقويم', 'For example: insurance, braces')}"></label>
      <button class="btn btn-sm" type="submit">${T('بحث', 'Search')}</button>
      ${q ? `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">${T('مسح', 'Clear')}</a>` : ''}
    </form>
    ${q ? card({ title: T('نتائج البحث', 'Search results'), desc: `${results.length} ${T('نتيجة عن', results.length === 1 ? 'result for' : 'results for')} «${q}»`, body: resultTable }) : ''}
    ${card({
      title: T('قواعد العيادة', 'Clinic bases'),
      desc: T('كل قاعدة تجمع معلومات البوت. اربطها بالبوت من هنا أو من محرر البوت.', 'Each base gathers what the bot knows. Link it to the bot here or from the bot editor.'),
      body: `${cards ? `<div class="kb-grid">${cards}</div>` : `<div class="empty">${T('ما فيه قواعد بعد. أنشئ أول قاعدة من تحت.', 'No bases yet. Create the first one below.')}</div>`}`,
    })}
    ${recentRows.length ? card({
      title: T('أحدث المعلومات', 'Latest entries'),
      desc: T('آخر ما دخل القواعد، من أي قاعدة', 'The most recent entries, from any base'),
      body: activity(recentRows),
    }) : ''}
    <div class="modal-overlay scrim" id="kb-new" hidden>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="kb-new-title">
        <form method="post" action="${e(pages.link('/knowledge/create', scope))}">
          <div class="modal-head">
            <h3 id="kb-new-title">${T('قاعدة معرفة جديدة', 'New knowledge base')}</h3>
            <p>${T('اسم واضح يساعدك تلاقيها بعدين.', 'A clear name so you can find it later.')}</p>
          </div>
          <div class="modal-body">
            <div class="form-grid">
              ${field(T('الاسم', 'Name'), input('name', '', { placeholder: T('سياسات العيادة', 'Clinic policies'), required: true }))}
              ${field(T('الوصف', 'Description'), input('description', '', { placeholder: T('تعليمات وتعريفات عامة', 'General instructions and definitions') }))}
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" type="submit">${T('إنشاء القاعدة', 'Create the base')}</button>
            <button class="btn btn-ghost" type="button" data-modal-close>${T('إلغاء', 'Cancel')}</button>
          </div>
        </form>
      </div>
    </div>`,
  }));
});

/* ---------------- one base ---------------- */

router.get('/:id', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const base = scope.businessId ? knowledge.getBase(db, Number(req.params.id), scope.businessId) : null;
  if (!base) {
    return res.status(404).send(shell({
      lang,
      title: T('القاعدة غير موجودة', 'Base not found'),
      subtitle: T('أو إنها لعيادة ثانية', 'Or it belongs to another clinic'),
      active: 'knowledge',
      nav: pages.nav(scope, 'knowledge'),
    tabs: pages.agentTabs(scope, 'knowledge'),
      userName: scope.name,
    railClinic: pages.railClinic(scope),
      roleLabel: T('فريق العيادة', 'Clinic team'),
      body: `<div class="notice notice-warn"><strong>${T('ما نقدر نفتح هذي القاعدة.', 'We cannot open this base.')}</strong>
        <p>${T('إما إنها محذوفة، أو إنها لعيادة ثانية — كل عيادة تشوف قواعدها بس.', 'Either it was deleted or it belongs to another clinic: each clinic only sees its own bases.')}</p></div>
        <p><a class="btn" href="${e(pages.link('/knowledge', scope))}">${T('رجوع للقواعد', 'Back to the bases')}</a></p>`,
    }));
  }

  const q = String(req.query.q || '').trim();
  const tz = (db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(scope.businessId) || {}).timezone;
  const entries = knowledge.entriesOf(db, base.id, scope.businessId, q);
  const linked = knowledge.isLinked(db, base.id, scope.businessId);
  const rows = entries.map((entry) => `<tr>
    <td>${badge(lang === 'en' ? (KIND_EN[entry.kind] || entry.kind) : (KIND_LABEL[entry.kind] || entry.kind), entry.kind === 'qa' ? 'ok' : 'muted')}</td>
    <td><strong>${e(entry.kind === 'qa' ? entry.question : (entry.title || T('بدون عنوان', 'No title')))}</strong>
      <div class="muted">${e(String(entry.kind === 'qa' ? entry.answer : entry.body || '').slice(0, 200))}</div>
      ${entry.source ? `<div class="muted">${T('المصدر: ', 'Source: ')}${e(entry.source)}</div>` : ''}</td>
    <td class="mono">${e(lang === 'en' ? i18n.dateEn(String(entry.created_at || '').slice(0, 10)) : whenAr(entry.created_at, tz))}</td>
    <td><form method="post" action="${e(pages.link('/knowledge/' + base.id + '/entry/' + entry.id + '/delete', scope))}">
      <button class="btn btn-sm btn-danger" type="submit">${T('حذف', 'Delete')}</button></form></td>
  </tr>`).join('');

  res.send(shell({
    lang,
    title: base.name,
    subtitle: `${i18n.counted(lang, entries.length, 'entry', ['entry', 'entries'])} · ${linked ? T('مربوطة بالبوت', 'linked to the bot') : T('غير مربوطة بالبوت', 'not linked to the bot')}`,
    active: 'knowledge',
    nav: pages.nav(scope, 'knowledge'),
    tabs: pages.agentTabs(scope, 'knowledge'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    roleLabel: T('فريق العيادة', 'Clinic team'),
    body: `${flash(req)}
    ${pages.switcher(scope, '/knowledge/' + base.id)}
    <div class="btn-row" style="margin-bottom:14px">
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">${T('كل القواعد', 'All bases')}</a>
      <form method="post" action="${e(pages.link('/knowledge/' + base.id + '/link', scope))}">
        <input type="hidden" name="on" value="${linked ? '0' : '1'}">
        <button class="btn btn-sm" type="submit">${linked ? T('فك الربط عن البوت', 'Unlink from the bot') : T('ربطها بالبوت', 'Link it to the bot')}</button>
      </form>
      <form method="post" action="${e(pages.link('/knowledge/' + base.id + '/delete', scope))}">
        <button class="btn btn-sm btn-danger" type="submit">${T('حذف القاعدة', 'Delete the base')}</button>
      </form>
    </div>
    <form class="inbox-filters" method="get" action="/knowledge/${base.id}">
      ${scope.isAdmin && scope.businessId ? `<input type="hidden" name="clinic" value="${scope.businessId}">` : ''}
      <label class="field" style="min-width:280px"><span class="field-label">${T('بحث داخل القاعدة', 'Search this base')}</span>
        <input class="input" name="q" value="${e(q)}" placeholder="${T('كلمة من المعلومة', 'A word from the entry')}"></label>
      <button class="btn btn-sm" type="submit">${T('بحث', 'Search')}</button>
      ${q ? `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge/' + base.id, scope))}">${T('مسح', 'Clear')}</a>` : ''}
    </form>
    ${card({
      title: T('المعلومات', 'Entries'),
      desc: q ? `${entries.length} ${T('نتيجة عن', entries.length === 1 ? 'result for' : 'results for')} «${q}»` : T('كل اللي البوت بيقراه من هذي القاعدة', 'Everything the bot reads from this base'),
      body: table([T('النوع', 'Kind'), T('المعلومة', 'Entry'), T('أُضيفت', 'Added'), ''], [rows], T('ما فيه معلومات بعد. أضف أول معلومة من تحت.', 'No entries yet. Add the first one below.')),
    })}
    ${card({
      title: T('إضافة معلومة', 'Add an entry'),
      desc: T('الصق نص، أو اكتب سؤال وجواب، أو ارفع ملف .txt أو .md', 'Paste text, write a question and answer, or upload a .txt or .md file'),
      body: `<form method="post" action="${e(pages.link('/knowledge/' + base.id + '/entry', scope))}" id="entry-form">
        <div class="form-grid">
          ${field(T('النوع', 'Kind'), select('kind', lang === 'en' ? KINDS.map((k) => ({ value: k.value, label: KIND_EN[k.value] || k.label })) : KINDS, 'note'))}
          ${field(T('العنوان (اختياري)', 'Title (optional)'), input('title', '', { placeholder: T('سياسة التأمين', 'Insurance policy') }))}
        </div>
        ${field(T('النص', 'Text'), textarea('body', '', { rows: 6, placeholder: T('الصق هنا كل اللي لازم البوت يعرفه.', 'Paste everything the bot needs to know here.') }))}
        <div class="form-grid">
          ${field(T('السؤال (لنوع سؤال وجواب)', 'Question (for question and answer)'), input('question', String(req.query.newq || ''), { placeholder: T('هل تقبلون تأمين بوبا؟', 'Do you accept Bupa insurance?') }))}
          ${field(T('الجواب', 'Answer'), textarea('answer', '', { rows: 2, placeholder: T('نعم، نقبل بوبا وفروعها.', 'Yes, we accept Bupa and its branches.') }))}
        </div>
        <div class="field">
          <span class="field-label">${T('أو ارفع ملف نصي', 'Or upload a text file')}</span>
          <label class="file-pick">
            <input class="file-pick-input" type="file" id="kb-file" accept=".txt,.md,text/plain,text/markdown">
            <span class="file-pick-btn">${T('اختر ملف نصي', 'Choose a text file')}</span>
            <span class="file-pick-name" data-file-name>${T('ما اخترت ملف بعد', 'No file chosen yet')}</span>
          </label>
          <input type="hidden" name="source" id="kb-source">
          <span class="field-hint">${T('نقرأ الملف في المتصفح ونحطه في خانة النص. ما ينرفع أي شي على الإنترنت.', 'The file is read in the browser and put in the text box. Nothing is uploaded.')}</span>
        </div>
        <button class="btn" type="submit">${T('إضافة', 'Add')}</button>
      </form>
      <script>
      (function(){
        var file = document.getElementById('kb-file');
        var form = document.getElementById('entry-form');
        if (!file || !form) return;
        file.addEventListener('change', function(){
          var f = file.files && file.files[0];
          if (!f) return;
          var reader = new FileReader();
          reader.onload = function(){
            form.body.value = String(reader.result || '').slice(0, 20000);
            form.kind.value = 'file';
            if (!form.title.value) form.title.value = f.name.replace(/\\.(txt|md)$/i, '');
            document.getElementById('kb-source').value = f.name;
          };
          reader.readAsText(f);
        });
      })();
      </script>`,
    })}`,
  }));
});

/* ---------------- actions ---------------- */

router.post('/create', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const en = i18n.langOf(req) === 'en';
  const base = knowledge.createBase(db, scope.businessId, req.body);
  if (!base) return res.redirect(pages.link('/knowledge', scope, { err: en ? 'Write the name of the base.' : 'اكتب اسم القاعدة.' }));
  res.redirect(pages.link('/knowledge/' + base.id, scope, { ok: en ? 'Base created.' : 'تم إنشاء القاعدة.' }));
});

router.post('/:id/entry', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const id = Number(req.params.id);
  const entry = knowledge.addEntry(db, id, scope.businessId, req.body);
  if (!entry) {
    return res.redirect(pages.link('/knowledge/' + id, scope, { err: i18n.langOf(req) === 'en' ? 'The entry is empty: write text or a question and answer.' : 'المعلومة فاضية: اكتب نص أو سؤال وجواب.' }));
  }
  res.redirect(pages.link('/knowledge/' + id, scope, { ok: i18n.langOf(req) === 'en' ? 'Entry added.' : 'تمت إضافة المعلومة.' }));
});

router.post('/:id/entry/:entryId/delete', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const done = knowledge.deleteEntry(db, Number(req.params.entryId), scope.businessId);
  const en = i18n.langOf(req) === 'en';
  res.redirect(pages.link('/knowledge/' + Number(req.params.id), scope, { ok: done ? (en ? 'Entry deleted.' : 'تم حذف المعلومة.') : (en ? 'We could not find that entry.' : 'ما لقينا المعلومة.') }));
});

router.post('/:id/link', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const id = Number(req.params.id);
  const on = String(req.body.on || '') === '1';
  const done = knowledge.setLinked(db, id, scope.businessId, on);
  if (done) {
    const botconfig = require('../lib/botconfig');
    botconfig.addVersion(db, scope.businessId, (on ? 'ربط قاعدة معرفة: ' : 'فك ربط قاعدة معرفة: ') + (knowledge.getBase(db, id, scope.businessId) || {}).name, scope.name);
  }
  const en = i18n.langOf(req) === 'en';
  res.redirect(pages.link('/knowledge/' + id, scope, { ok: done ? (on ? (en ? 'The base is linked to the bot.' : 'تم ربط القاعدة بالبوت.') : (en ? 'The link was removed.' : 'تم فك الربط.')) : (en ? 'We could not change the link.' : 'ما قدرنا نغيّر الربط.') }));
});

router.post('/:id/delete', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const done = knowledge.deleteBase(db, Number(req.params.id), scope.businessId);
  const en = i18n.langOf(req) === 'en';
  res.redirect(pages.link('/knowledge', scope, { ok: done ? (en ? 'Base deleted.' : 'تم حذف القاعدة.') : (en ? 'We could not find that base.' : 'ما لقينا القاعدة.') }));
});

module.exports = router;
