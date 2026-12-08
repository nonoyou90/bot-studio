'use strict';
// /campaigns — segments from real data, an Arabic message with placeholders, a
// preview on a fake patient, and honest results. Opt-out and one-message-per-
// patient-per-day are enforced in the sender, and quiet hours are respected.

const express = require('express');
const i18n = require('../lib/i18n');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, textarea, table, flash, stamp, whenAr, band, cols, panel, topTable } = require('../views/layout');
const staff = require('../lib/staff');
const campaigns = require('../lib/campaigns');
const pages = require('../lib/botpages');

const router = express.Router();
router.use(staff.requireStaff);

const FAKE = { name: 'سارة العتيبي', phone: '0555555555' };

const SKIP_LABEL = {
  opted_out: 'ملغى اشتراكه',
  daily_cap: 'وصلته رسالة اليوم',
};

function segmentText(filters) {
  const parts = [];
  if (filters.tag) parts.push('وسم: ' + filters.tag);
  if (filters.noVisitDays) parts.push('ما زار من ' + filters.noVisitDays + ' يوم');
  if (filters.serviceId) parts.push('خدمة محددة');
  if (filters.noShow) parts.push('عنده إلغاء سابق');
  return parts.length ? parts.join(' · ') : 'كل المرضى';
}

function filtersFromQuery(q) {
  return {
    tag: String(q.tag || '').trim() || null,
    noVisitDays: Number(q.noVisitDays) > 0 ? Number(q.noVisitDays) : null,
    serviceId: Number(q.serviceId) > 0 ? Number(q.serviceId) : null,
    noShow: String(q.noShow || '') === '1',
  };
}

function builder(db, scope, biz, q) {
  const services = db.prepare('SELECT id, name FROM services WHERE business_id = ? ORDER BY id').all(scope.businessId);
  const filters = filtersFromQuery(q);
  const preview = campaigns.segment(db, scope.businessId, filters);
  const message = String(q.message || 'هلا {{name}}، عندنا مواعيد فاضية هذا الأسبوع في {{clinic}}. تحب نحجز لك؟');
  const rendered = campaigns.render(message, { name: FAKE.name, clinic: biz.name });
  const tags = db.prepare("SELECT DISTINCT tags FROM customers WHERE business_id = ? AND tags IS NOT NULL AND tags <> ''")
    .all(scope.businessId).map((row) => String(row.tags).split(',')[0].trim()).filter(Boolean);
  const tagList = Array.from(new Set(tags));

  return card({
    title: 'حملة جديدة',
    desc: 'العدد يطلع من بيانات المرضى الحقيقية، ويحترم إلغاء الاشتراك وحد رسالة وحدة في اليوم.',
    body: `<form method="get" action="/campaigns">
      <input type="hidden" name="preview" value="1">
      ${scope.isAdmin ? `<input type="hidden" name="clinic" value="${e(scope.businessId)}">` : ''}
      <div class="form-grid">
        ${field('اسم الحملة', input('name', q.name || '', { placeholder: 'تذكير بأسنان الأطفال' }))}
      </div>
      <details class="panel" data-panel="segment" style="margin:10px 0">
        <summary><span class="panel-title">الشريحة</span>
          <span class="panel-sum"><strong class="mono">${e(String(preview.count))}</strong> مريض في الشريحة الحالية</span></summary>
        <div class="panel-body">
          <div class="form-grid">
            ${field('الوسم', input('tag', q.tag || '', { placeholder: 'مثال: أطفال' }), tagList.length ? 'أوسمة موجودة: ' + tagList.join('، ') : 'ما فيه أوسمة بعد')}
            ${field('ما زار من (أيام)', input('noVisitDays', q.noVisitDays || '', { type: 'number', min: 1, max: 730 }), 'مثال: 90')}
            ${field('الخدمة', `<select class="input" name="serviceId"><option value="">كل الخدمات</option>
              ${services.map((s) => `<option value="${s.id}"${Number(q.serviceId) === s.id ? ' selected' : ''}>${e(s.name)}</option>`).join('')}
            </select>`)}
            ${field('عنده إلغاء سابق', `<label class="check"><input type="checkbox" name="noShow" value="1"${filters.noShow ? ' checked' : ''}><span>نعم، اللي عندهم إلغاء أو عدم حضور</span></label>`)}
          </div>
        </div>
      </details>
      ${field('نص الرسالة', textarea('message', message, { rows: 3 }), 'المتغيرات: {{name}} {{clinic}}')}
      <div class="campaign-preview">
        <div class="muted">معاينة على مريض تجريبي (${e(FAKE.name)} · ${e(FAKE.phone)})</div>
        <div class="bubble bubble-bot">${e(rendered)}</div>
      </div>
      <div class="row-actions">
        <button class="btn btn-sm btn-ghost" type="submit">احسب العدد</button>
        <button class="btn btn-sm" type="submit" formmethod="post" formaction="${e(pages.link('/campaigns/create', scope))}">إنشاء الحملة</button>
      </div>
      <p class="muted">العدد الحالي للشريحة: <strong class="mono">${e(String(preview.count))}</strong> من المرضى
        ${preview.rows.filter((r) => r.optedOut).length ? `، منهم ${e(String(preview.rows.filter((r) => r.optedOut).length))} طالب إلغاء اشتراك وما راح يوصلهم شي` : ''}</p>
    </form>`,
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);

  const campaignList = campaigns.list(db, scope.businessId);
  const rows = campaignList.map((row) => {
    let filters = {};
    try {
      filters = JSON.parse(row.segment || '{}');
    } catch (err) {
      filters = {};
    }
    const count = campaigns.segment(db, scope.businessId, filters).count;
    const status = row.status === 'sent' ? ['أُرسلت', 'ok'] : row.status === 'scheduled' ? ['مجدولة', 'warn'] : ['مسودة', 'muted'];
    return `<tr>
      <td>${e(row.name)}</td>
      <td>${e(segmentText(filters))}</td>
      <td class="mono">${e(String(count))}</td>
      <td>${badge(status[0], status[1])}${row.scheduled_at ? `<div class="muted mono">${e(stamp(row.scheduled_at))}</div>` : ''}</td>
      <td class="mono">${e(row.sent_at ? stamp(row.sent_at) : '')}</td>
      <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/campaigns/' + row.id, scope))}">افتح</a></td>
    </tr>`;
  });

  const campaignMini = campaignList.slice(0, 5).map((row) => {
    const label = row.status === 'sent' ? badge('أُرسلت', 'ok')
      : row.status === 'scheduled' ? badge('مجدولة', 'warn') : badge('مسودة', 'muted');
    let seg = {};
    try { seg = JSON.parse(row.segment || '{}'); } catch (err) { seg = {}; }
    const count = campaigns.segment(db, scope.businessId, seg).count;
    return `<a class="mini-row" href="${e(pages.link('/campaigns/' + row.id, scope))}">
      <span class="mini-main"><strong>${e(row.name)}</strong><span class="muted">${e(segmentText(seg))} · ${e(String(count))} ${e(i18n.arNoun(count, 'patient'))}</span></span>
      ${label}
    </a>`;
  }).join('');

  const outs = campaigns.optOuts(db, scope.businessId).map((row) => `<tr>
    <td class="mono">${e(row.phone.length === 9 ? '0' + row.phone : row.phone)}</td>
    <td>${e(row.reason || '')}</td>
    <td class="mono">${e(whenAr(row.created_at))}</td>
    <td><form method="post" action="${e(pages.link('/campaigns/optin', scope))}">
      <input type="hidden" name="phone" value="${e(row.phone)}">
      <button class="btn btn-sm btn-ghost" type="submit">رجّعه</button></form></td>
  </tr>`);

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'الحملات',
    subtitle: biz ? biz.name : '',
    active: 'campaigns',
    nav: pages.nav(scope, 'campaigns'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/campaigns')}
    ${band([
      { label: 'الحملات', value: String(campaignList.length) },
      { label: 'مسودات', value: String(campaignList.filter((c) => c.status !== 'sent' && c.status !== 'scheduled').length) },
      { label: 'مجدولة', value: String(campaignList.filter((c) => c.status === 'scheduled').length) },
      { label: 'أُرسلت', value: String(campaignList.filter((c) => c.status === 'sent').length) },
    ])}
    <div class="flash flash-warn">البث الجماعي على واتساب يحتاج قوالب معتمدة من ميتا (Message Templates) قبل ما تقبلها الشركة.
      الحملة تمر على نفس طبقة القنوات: لو القناة متصلة تنرسل على واتساب، وإلا تنكتب في محادثة المريض داخل النظام كسجل.</div>
    ${cols(
      `${builder(db, scope, biz, req.query)}`,
      `${card({
        title: 'الحملات',
        desc: 'آخر 5 حملات',
        body: campaignMini || '<div class="empty">ما فيه حملات بعد.</div>',
      })}
      ${panel({
        key: 'optout',
        title: 'قائمة إلغاء الاشتراك',
        summary: outs.length ? outs.length + ' جوال ما تنرسل لهم أي حملة' : 'ما فيه أحد طلب إلغاء',
        body: `${table(['الجوال', 'السبب', 'التاريخ', ''], outs, 'ما فيه أحد طلب إلغاء.')}
        <form method="post" action="${e(pages.link('/campaigns/optout', scope))}" class="inline-form" style="margin-top:12px">
          <input class="input input-sm" type="text" name="phone" placeholder="05xxxxxxxx" required>
          <button class="btn btn-sm btn-ghost" type="submit">أضف للإلغاء يدويًا</button>
        </form>`,
      })}`
    )}`,
  }));
});

router.post('/create', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const campaign = campaigns.create(db, scope.businessId, {
    name: req.body.name,
    message: req.body.message,
    tag: req.body.tag,
    noVisitDays: req.body.noVisitDays,
    serviceId: req.body.serviceId,
    noShow: req.body.noShow,
    scheduled_at: req.body.scheduled_at,
  }, scope.name);
  const back = pages.link('/campaigns', scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!campaign) return res.redirect(back + sep + 'err=' + encodeURIComponent('اسم الحملة ونص الرسالة مطلوبين.'));
  res.redirect(pages.link('/campaigns/' + campaign.id, scope, { ok: 'انحفظت الحملة. راجع العدد والنتائج، وبعدها أرسل.' }));
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const out = campaigns.results(db, scope.businessId, Number(req.params.id));
  if (!out) return res.status(404).send('الحملة غير موجودة.');
  const c = out.campaign;
  const seg = campaigns.segment(db, scope.businessId, c.filters);
  const rendered = campaigns.render(c.message, { name: FAKE.name, clinic: biz.name });

  const logRows = out.rows.map((row) => `<tr>
    <td>${e(row.name || '')}</td>
    <td class="mono">${e(row.phone)}</td>
    <td>${row.status === 'sent' ? badge('أُرسلت', 'ok') : row.status === 'failed' ? badge('فشلت', 'danger') : badge('تخطّينا', 'muted')}
      ${row.error ? `<div class="muted">${e(SKIP_LABEL[row.error] || row.error)}</div>` : ''}</td>
    <td>${row.replied ? badge('رد', 'ok') : '<span class="muted">—</span>'}</td>
    <td class="mono">${e(whenAr(row.created_at))}</td>
  </tr>`);

  res.send(shell({
    lang: i18n.langOf(req),
    title: c.name,
    subtitle: biz ? biz.name : '',
    active: 'campaigns',
    nav: pages.nav(scope, 'campaigns'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/campaigns', scope))}">كل الحملات</a>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/campaigns')}
    <div class="stats">
      ${stat('الشريحة', String(seg.count), segmentText(c.filters))}
      ${stat('أُرسلت', String(out.counts.sent))}
      ${stat('وصلت', String(out.counts.sent), 'مكتوبة في محادثة المريض' + (out.counts.failed ? ' — فشل ' + out.counts.failed : ''))}
      ${stat('ردّوا', String(out.counts.replied))}
      ${stat('تخطّيناهم (إلغاء)', String(out.counts.optedOut))}
    </div>
    ${card({
      title: 'الرسالة',
      desc: 'المعاينة على مريض تجريبي: ' + FAKE.name,
      body: `<div class="campaign-preview"><div class="bubble bubble-bot">${e(rendered)}</div></div>
        <p class="muted">القالب: ${e(c.message)}</p>`,
      actions: `<form method="post" action="${e(pages.link('/campaigns/' + c.id + '/send', scope))}">
        <button class="btn btn-sm" type="submit">${c.sent_at ? 'أرسل مرة ثانية للمتبقين' : 'أرسل الآن'}</button></form>`,
    })}
    ${card({
      title: 'سجل المستلمين',
      desc: 'لكل مريض: أُرسلت، أو تخطّينا (إلغاء اشتراك / حد اليوم)، أو فشلت، وهل رد بعدها.',
      body: table(['الاسم', 'الجوال', 'الحالة', 'رد؟', 'الوقت'], logRows, 'ما أرسلنا شي بعد. اضغط "أرسل الآن".'),
    })}
    <div class="flash flash-warn">الإرسال الحقيقي على واتساب يحتاج قالب معتمد من ميتا. لحد ما يوصل الاعتماد، الحملة تنكتب في محادثة المريض داخل النظام،
      وتنرسل على واتساب فقط إذا كانت قناة العيادة متصلة وكان القالب مقبول.</div>`,
  }));
});

router.post('/:id/send', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const id = Number(req.params.id);
  const out = await campaigns.send(db, scope.businessId, id, {});
  const back = pages.link('/campaigns/' + id, scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!out.ok) return res.redirect(back + sep + 'err=' + encodeURIComponent(out.message || 'ما قدرنا نرسل.'));
  res.redirect(back + sep + 'ok=' + encodeURIComponent('تم: أُرسلت ' + out.sent + '، تخطّينا ' + out.skipped + '، فشلت ' + out.failed + '.'));
});

router.post('/optout', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  campaigns.optOut(db, scope.businessId, String(req.body.phone || ''), 'إضافة يدوية');
  const back = pages.link('/campaigns', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent('أضفناه لقائمة الإلغاء.'));
});

router.post('/optin', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  campaigns.optIn(db, scope.businessId, String(req.body.phone || ''));
  const back = pages.link('/campaigns', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent('شلناه من قائمة الإلغاء.'));
});

module.exports = router;
