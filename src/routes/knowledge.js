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

const router = express.Router();
router.use(staff.requireStaff);

const KINDS = [
  { value: 'note', label: 'ملاحظة' },
  { value: 'qa', label: 'سؤال وجواب' },
  { value: 'text', label: 'نص جاهز' },
  { value: 'file', label: 'ملف نصي' },
];

const KIND_LABEL = { note: 'ملاحظة', qa: 'سؤال وجواب', text: 'نص', file: 'ملف' };

function entryRow(entry, withBase, tz) {
  const title = entry.kind === 'qa' ? entry.question : (entry.title || 'بدون عنوان');
  const preview = entry.kind === 'qa' ? entry.answer : entry.body;
  return `<tr>
    <td>${badge(KIND_LABEL[entry.kind] || entry.kind, entry.kind === 'qa' ? 'ok' : 'muted')}</td>
    ${withBase ? `<td>${e(entry.base_name || '')}</td>` : ''}
    <td><strong>${e(title || '')}</strong>
      <div class="muted">${e(String(preview || '').slice(0, 110))}${String(preview || '').length > 110 ? '…' : ''}</div></td>
    <td class="mono">${e(whenAr(entry.created_at, tz))}</td>
  </tr>`;
}

/* ---------------- list + search ---------------- */

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const q = String(req.query.q || '').trim();
  const tz = scope.businessId ? (db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(scope.businessId) || {}).timezone : null;
  const bases = scope.businessId ? knowledge.listBases(db, scope.businessId) : [];
  const results = q && scope.businessId ? knowledge.searchEntries(db, scope.businessId, q) : [];

  const cards = bases.map((b) => `<a class="kb-card" href="${e(pages.link('/knowledge/' + b.id, scope))}">
    <div class="kb-card-head"><strong>${e(b.name)}</strong>
      ${b.linked ? badge('مربوطة بالبوت', 'ok') : badge('غير مربوطة', 'muted')}</div>
    <p class="muted">${e(b.description || 'بدون وصف')}</p>
    <div class="kb-card-foot"><span>${b.entries} معلومة</span><span>فتح ←</span></div>
  </a>`).join('');

  const recent = scope.businessId ? knowledge.recentEntries(db, scope.businessId, 6) : [];
  const recentRows = recent.map((entry) => ({
    icon: entry.kind === 'qa' ? 'chat' : 'book',
    title: entry.kind === 'qa' ? (entry.question || 'سؤال') : (entry.title || 'معلومة'),
    sub: (entry.base_name || '') + ' · ' + (KIND_LABEL[entry.kind] || entry.kind),
    href: pages.link('/knowledge/' + entry.base_id, scope),
    time: whenAr(entry.created_at, tz),
  }));

  const resultTable = q
    ? table(['النوع', 'القاعدة', 'المعلومة', 'أُضيفت'],
      [results.map((r) => entryRow(r, true, tz)).join('')],
      'ما فيه نتيجة في قواعد المعرفة لهذا البحث.')
    : '';

  res.send(shell({
    title: 'قواعد المعرفة',
    subtitle: scope.business ? scope.business.name : '',
    active: 'knowledge',
    nav: pages.nav(scope, 'knowledge'),
    tabs: pages.agentTabs(scope, 'knowledge'),
    userName: scope.name,
    actions: `<button class="btn btn-sm" type="button" data-modal-open="kb-new">قاعدة جديدة</button>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/knowledge')}
    <form class="inbox-filters" method="get" action="/knowledge">
      <label class="field" style="min-width:300px"><span class="field-label">بحث داخل كل القواعد</span>
        <input class="input" name="q" value="${e(q)}" placeholder="مثال: تأمين، دوام رمضان، سن التقويم"></label>
      <button class="btn btn-sm" type="submit">بحث</button>
      ${q ? `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">مسح</a>` : ''}
    </form>
    ${q ? card({ title: 'نتائج البحث', desc: `${results.length} نتيجة عن «${q}»`, body: resultTable }) : ''}
    ${card({
      title: 'قواعد العيادة',
      desc: 'كل قاعدة تجمع معلومات البوت. اربطها بالبوت من هنا أو من محرر البوت.',
      body: `${cards ? `<div class="kb-grid">${cards}</div>` : '<div class="empty">ما فيه قواعد بعد. أنشئ أول قاعدة من تحت.</div>'}`,
    })}
    ${recentRows.length ? card({
      title: 'أحدث المعلومات',
      desc: 'آخر ما دخل القواعد، من أي قاعدة',
      body: activity(recentRows),
    }) : ''}
    <div class="modal-overlay scrim" id="kb-new" hidden>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="kb-new-title">
        <form method="post" action="${e(pages.link('/knowledge/create', scope))}">
          <div class="modal-head">
            <h3 id="kb-new-title">قاعدة معرفة جديدة</h3>
            <p>اسم واضح يساعدك تلاقيها بعدين.</p>
          </div>
          <div class="modal-body">
            <div class="form-grid">
              ${field('الاسم', input('name', '', { placeholder: 'سياسات العيادة', required: true }))}
              ${field('الوصف', input('description', '', { placeholder: 'تعليمات وتعريفات عامة' }))}
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" type="submit">إنشاء القاعدة</button>
            <button class="btn btn-ghost" type="button" data-modal-close>إلغاء</button>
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
  const base = scope.businessId ? knowledge.getBase(db, Number(req.params.id), scope.businessId) : null;
  if (!base) {
    return res.status(404).send(shell({
      title: 'القاعدة غير موجودة',
      subtitle: 'أو إنها لعيادة ثانية',
      active: 'knowledge',
      nav: pages.nav(scope, 'knowledge'),
    tabs: pages.agentTabs(scope, 'knowledge'),
      userName: scope.name,
      body: `<div class="notice notice-warn"><strong>ما نقدر نفتح هذي القاعدة.</strong>
        <p>إما إنها محذوفة، أو إنها لعيادة ثانية — كل عيادة تشوف قواعدها بس.</p></div>
        <p><a class="btn" href="${e(pages.link('/knowledge', scope))}">رجوع للقواعد</a></p>`,
    }));
  }

  const q = String(req.query.q || '').trim();
  const tz = (db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(scope.businessId) || {}).timezone;
  const entries = knowledge.entriesOf(db, base.id, scope.businessId, q);
  const linked = knowledge.isLinked(db, base.id, scope.businessId);
  const rows = entries.map((entry) => `<tr>
    <td>${badge(KIND_LABEL[entry.kind] || entry.kind, entry.kind === 'qa' ? 'ok' : 'muted')}</td>
    <td><strong>${e(entry.kind === 'qa' ? entry.question : (entry.title || 'بدون عنوان'))}</strong>
      <div class="muted">${e(String(entry.kind === 'qa' ? entry.answer : entry.body || '').slice(0, 200))}</div>
      ${entry.source ? `<div class="muted">المصدر: ${e(entry.source)}</div>` : ''}</td>
    <td class="mono">${e(whenAr(entry.created_at, tz))}</td>
    <td><form method="post" action="${e(pages.link('/knowledge/' + base.id + '/entry/' + entry.id + '/delete', scope))}">
      <button class="btn btn-sm btn-danger" type="submit">حذف</button></form></td>
  </tr>`).join('');

  res.send(shell({
    title: base.name,
    subtitle: `${entries.length} معلومة · ${linked ? 'مربوطة بالبوت' : 'غير مربوطة بالبوت'}`,
    active: 'knowledge',
    nav: pages.nav(scope, 'knowledge'),
    tabs: pages.agentTabs(scope, 'knowledge'),
    userName: scope.name,
    body: `${flash(req)}
    ${pages.switcher(scope, '/knowledge/' + base.id)}
    <div class="btn-row" style="margin-bottom:14px">
      <a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge', scope))}">كل القواعد</a>
      <form method="post" action="${e(pages.link('/knowledge/' + base.id + '/link', scope))}">
        <input type="hidden" name="on" value="${linked ? '0' : '1'}">
        <button class="btn btn-sm" type="submit">${linked ? 'فك الربط عن البوت' : 'ربطها بالبوت'}</button>
      </form>
      <form method="post" action="${e(pages.link('/knowledge/' + base.id + '/delete', scope))}">
        <button class="btn btn-sm btn-danger" type="submit">حذف القاعدة</button>
      </form>
    </div>
    <form class="inbox-filters" method="get" action="/knowledge/${base.id}">
      ${scope.isAdmin && scope.businessId ? `<input type="hidden" name="clinic" value="${scope.businessId}">` : ''}
      <label class="field" style="min-width:280px"><span class="field-label">بحث داخل القاعدة</span>
        <input class="input" name="q" value="${e(q)}" placeholder="كلمة من المعلومة"></label>
      <button class="btn btn-sm" type="submit">بحث</button>
      ${q ? `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/knowledge/' + base.id, scope))}">مسح</a>` : ''}
    </form>
    ${card({
      title: 'المعلومات',
      desc: q ? `${entries.length} نتيجة عن «${q}»` : 'كل اللي البوت بيقراه من هذي القاعدة',
      body: table(['النوع', 'المعلومة', 'أُضيفت', ''], [rows], 'ما فيه معلومات بعد. أضف أول معلومة من تحت.'),
    })}
    ${card({
      title: 'إضافة معلومة',
      desc: 'الصق نص، أو اكتب سؤال وجواب، أو ارفع ملف .txt أو .md',
      body: `<form method="post" action="${e(pages.link('/knowledge/' + base.id + '/entry', scope))}" id="entry-form">
        <div class="form-grid">
          ${field('النوع', select('kind', KINDS, 'note'))}
          ${field('العنوان (اختياري)', input('title', '', { placeholder: 'سياسة التأمين' }))}
        </div>
        ${field('النص', textarea('body', '', { rows: 6, placeholder: 'الصق هنا كل اللي لازم البوت يعرفه.' }))}
        <div class="form-grid">
          ${field('السؤال (لنوع سؤال وجواب)', input('question', String(req.query.newq || ''), { placeholder: 'هل تقبلون تأمين بوبا؟' }))}
          ${field('الجواب', textarea('answer', '', { rows: 2, placeholder: 'نعم، نقبل بوبا وفروعها.' }))}
        </div>
        <div class="field">
          <span class="field-label">أو ارفع ملف نصي</span>
          <label class="file-pick">
            <input class="file-pick-input" type="file" id="kb-file" accept=".txt,.md,text/plain,text/markdown">
            <span class="file-pick-btn">اختر ملف نصي</span>
            <span class="file-pick-name" data-file-name>ما اخترت ملف بعد</span>
          </label>
          <input type="hidden" name="source" id="kb-source">
          <span class="field-hint">نقرأ الملف في المتصفح ونحطه في خانة النص. ما ينرفع أي شي على الإنترنت.</span>
        </div>
        <button class="btn" type="submit">إضافة</button>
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
  const base = knowledge.createBase(db, scope.businessId, req.body);
  if (!base) return res.redirect(pages.link('/knowledge', scope, { err: 'اكتب اسم القاعدة.' }));
  res.redirect(pages.link('/knowledge/' + base.id, scope, { ok: 'تم إنشاء القاعدة.' }));
});

router.post('/:id/entry', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const id = Number(req.params.id);
  const entry = knowledge.addEntry(db, id, scope.businessId, req.body);
  if (!entry) {
    return res.redirect(pages.link('/knowledge/' + id, scope, { err: 'المعلومة فاضية: اكتب نص أو سؤال وجواب.' }));
  }
  res.redirect(pages.link('/knowledge/' + id, scope, { ok: 'تمت إضافة المعلومة.' }));
});

router.post('/:id/entry/:entryId/delete', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const done = knowledge.deleteEntry(db, Number(req.params.entryId), scope.businessId);
  res.redirect(pages.link('/knowledge/' + Number(req.params.id), scope, { ok: done ? 'تم حذف المعلومة.' : 'ما لقينا المعلومة.' }));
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
  res.redirect(pages.link('/knowledge/' + id, scope, { ok: done ? (on ? 'تم ربط القاعدة بالبوت.' : 'تم فك الربط.') : 'ما قدرنا نغيّر الربط.' }));
});

router.post('/:id/delete', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const done = knowledge.deleteBase(db, Number(req.params.id), scope.businessId);
  res.redirect(pages.link('/knowledge', scope, { ok: done ? 'تم حذف القاعدة.' : 'ما لقينا القاعدة.' }));
});

module.exports = router;
