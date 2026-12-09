'use strict';
// /campaigns — segments from real data, a message with placeholders, a preview
// on a fake patient, and honest results. Opt-out and one-message-per-patient-
// per-day are enforced in the sender, and quiet hours are respected.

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
const DEFAULT_MESSAGE = 'هلا {{name}}، عندنا مواعيد فاضية هذا الأسبوع في {{clinic}}. تحب نحجز لك؟';

// Every label on this screen is written here in both languages. The page is not
// run through the dictionary: the message a campaign sends is Arabic the clinic
// edits, and a dictionary that swaps «هذا الأسبوع» inside it turns the message a
// patient receives into two languages.
function T(lang, ar, en) { return lang === 'en' ? en : ar; }

// The clinic's own words: a campaign name, a tag, the message text. They are
// never translated, and in English they are isolated so the browser does not
// reorder them inside an English sentence.
function D(lang, text) {
  const value = String(text == null ? '' : text);
  return lang === 'en' ? i18n.isolateArabic(value) : value;
}

function when(lang, value, timezone) {
  return lang === 'en' ? i18n.whenEn(value, timezone) : whenAr(value, timezone);
}

function patients(lang, count) {
  return T(lang, i18n.arNoun(count, 'patient'), count === 1 ? 'patient' : 'patients');
}

const SKIP_LABEL = {
  opted_out: ['ملغى اشتراكه', 'Opted out'],
  daily_cap: ['وصلته رسالة اليوم', 'Already messaged today'],
  outside_window: ['آخر رسالة واردة أقدم من 24 ساعة', 'Last inbound message is older than 24 hours'],
  no_consent: ['ما فيه موافقة على الرسائل التسويقية', 'No consent on record for marketing messages'],
};

// The reasons the product itself writes when it adds or removes someone. A
// reason the clinic typed is theirs and is shown as typed.
const OPT_OUT_REASON = {
  'إضافة يدوية': 'Added by hand',
  'طلب إلغاء من واتساب': 'Asked to opt out on WhatsApp',
};

function skipLabel(lang, code) {
  const pair = SKIP_LABEL[code];
  return pair ? T(lang, pair[0], pair[1]) : code;
}

function statusLabel(lang, status) {
  if (status === 'sent') return [T(lang, 'أُرسلت', 'Sent'), 'ok'];
  if (status === 'scheduled') return [T(lang, 'مجدولة', 'Scheduled'), 'warn'];
  return [T(lang, 'مسودة', 'Draft'), 'muted'];
}

function segmentText(filters, lang) {
  const parts = [];
  if (filters.tag) parts.push(T(lang, 'وسم: ', 'Tag: ') + D(lang, filters.tag));
  if (filters.noVisitDays) parts.push(T(lang, 'ما زار من ', 'No visit in ') + filters.noVisitDays + T(lang, ' يوم', ' days'));
  if (filters.serviceId) parts.push(T(lang, 'خدمة محددة', 'One service'));
  if (filters.noShow) parts.push(T(lang, 'عنده إلغاء سابق', 'Cancelled before'));
  if (filters.upcomingDays) parts.push(T(lang, 'عنده موعد قادم خلال ', 'Has an appointment within ') + filters.upcomingDays + T(lang, ' يوم', ' days'));
  return parts.length ? parts.join(' · ') : T(lang, 'كل المرضى', 'All patients');
}

function filtersFromQuery(q) {
  return {
    tag: String(q.tag || '').trim() || null,
    noVisitDays: Number(q.noVisitDays) > 0 ? Number(q.noVisitDays) : null,
    serviceId: Number(q.serviceId) > 0 ? Number(q.serviceId) : null,
    noShow: String(q.noShow || '') === '1',
    upcomingDays: Number(q.upcomingDays) > 0 ? Number(q.upcomingDays) : null,
  };
}

function builder(db, scope, biz, q, lang) {
  const services = db.prepare('SELECT id, name FROM services WHERE business_id = ? ORDER BY id').all(scope.businessId);
  const filters = filtersFromQuery(q);
  const preview = campaigns.segment(db, scope.businessId, filters);
  const message = String(q.message || DEFAULT_MESSAGE);
  const rendered = campaigns.render(message, { name: FAKE.name, clinic: biz.name });
  const tags = db.prepare("SELECT DISTINCT tags FROM customers WHERE business_id = ? AND tags IS NOT NULL AND tags <> ''")
    .all(scope.businessId).map((row) => String(row.tags).split(',')[0].trim()).filter(Boolean);
  const tagList = Array.from(new Set(tags));
  const tagHelp = tagList.length
    ? T(lang, 'أوسمة موجودة: ', 'Existing tags: ') + tagList.map((tag) => D(lang, tag)).join(T(lang, '، ', ', '))
    : T(lang, 'ما فيه أوسمة بعد', 'No tags yet');
  const optedOut = preview.rows.filter((row) => row.optedOut).length;

  return card({
    title: T(lang, 'حملة جديدة', 'New campaign'),
    desc: T(lang, 'العدد يطلع من بيانات المرضى الحقيقية، ويحترم إلغاء الاشتراك وحد رسالة وحدة في اليوم.',
      'The count comes from the real patient records, and respects opt-outs and one message per patient per day.'),
    body: `<form method="get" action="/campaigns">
      <input type="hidden" name="preview" value="1">
      ${scope.isAdmin ? `<input type="hidden" name="clinic" value="${e(scope.businessId)}">` : ''}
      <div class="form-grid">
        ${field(T(lang, 'اسم الحملة', 'Campaign name'), input('name', q.name || '', { placeholder: T(lang, 'تذكير بأسنان الأطفال', 'Children dental reminder') }))}
      </div>
      <details class="panel" data-panel="segment" style="margin:10px 0"${(filters.tag || filters.noVisitDays || filters.serviceId || filters.noShow || filters.upcomingDays) ? ' open' : ''}>
        <summary><span class="panel-title">${T(lang, 'الشريحة', 'Segment')}</span>
          <span class="panel-sum"><strong class="mono">${e(String(preview.count))}</strong> ${T(lang, 'مريض في الشريحة الحالية', 'patients in this segment')}</span></summary>
        <div class="panel-body">
          <div class="form-grid">
            ${field(T(lang, 'الوسم', 'Tag'), input('tag', q.tag || '', { placeholder: T(lang, 'مثال: أطفال', 'Example: children') }), tagHelp)}
            ${field(T(lang, 'ما زار من (أيام)', 'No visit in (days)'), input('noVisitDays', q.noVisitDays || '', { type: 'number', min: 1, max: 730 }), T(lang, 'مثال: 90', 'Example: 90'))}
            ${field(T(lang, 'الخدمة', 'Service'), `<select class="input" name="serviceId"><option value="">${T(lang, 'كل الخدمات', 'All services')}</option>
              ${services.map((s) => `<option value="${s.id}"${Number(q.serviceId) === s.id ? ' selected' : ''}>${e(D(lang, s.name))}</option>`).join('')}
            </select>`)}
            ${field(T(lang, 'عنده موعد قادم خلال (أيام)', 'Has an appointment within (days)'), input('upcomingDays', q.upcomingDays || '', { type: 'number', min: 1, max: 365 }), T(lang, 'العدد ينزل أول ما يلغي مريض موعده.', 'The count drops the moment a patient cancels.'))}
            ${field(T(lang, 'عنده إلغاء سابق', 'Cancelled before'), `<label class="check"><input type="checkbox" name="noShow" value="1"${filters.noShow ? ' checked' : ''}><span>${T(lang, 'نعم، اللي عندهم إلغاء أو عدم حضور', 'Yes, those who cancelled or did not show')}</span></label>`)}
          </div>
        </div>
      </details>
      ${field(T(lang, 'نص الرسالة', 'Message text'), textarea('message', message, { rows: 3 }), T(lang, 'المتغيرات: {{name}} {{clinic}}', 'Variables: {{name}} {{clinic}}'))}
      <div class="campaign-preview">
        <div class="muted">${T(lang, 'معاينة على مريض تجريبي', 'Preview on a sample patient')} (${D(lang, FAKE.name)} · ${e(FAKE.phone)})</div>
        <div class="bubble bubble-bot">${e(D(lang, rendered))}</div>
      </div>
      <div class="row-actions">
        <button class="btn btn-sm btn-ghost" type="submit">${T(lang, 'احسب العدد', 'Count them')}</button>
        <button class="btn btn-sm" type="submit" formmethod="post" formaction="${e(pages.link('/campaigns/create', scope))}">${T(lang, 'إنشاء الحملة', 'Create campaign')}</button>
      </div>
      <p class="muted">${T(lang, 'العدد الحالي للشريحة:', 'Current segment count:')} <strong class="mono">${e(String(preview.count))}</strong> ${T(lang, 'من المرضى', 'patients')}
        ${optedOut ? T(lang, '، منهم ' + optedOut + ' طالب إلغاء اشتراك وما راح يوصلهم شي',
          ', of them ' + optedOut + ' asked to opt out and will get nothing') : ''}</p>
    </form>`,
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const tz = biz ? biz.timezone : null;

  const campaignList = campaigns.list(db, scope.businessId);
  const rows = campaignList.map((row) => {
    let filters = {};
    try {
      filters = JSON.parse(row.segment || '{}');
    } catch (err) {
      filters = {};
    }
    const count = campaigns.segment(db, scope.businessId, filters).count;
    const status = statusLabel(lang, row.status);
    return `<tr>
      <td>${e(D(lang, row.name))}</td>
      <td>${e(segmentText(filters, lang))}</td>
      <td class="mono">${e(String(count))}</td>
      <td>${badge(status[0], status[1])}${row.scheduled_at ? `<div class="muted mono">${e(stamp(row.scheduled_at))}</div>` : ''}</td>
      <td class="mono">${e(row.sent_at ? stamp(row.sent_at) : '')}</td>
      <td><a class="btn btn-sm btn-ghost" href="${e(pages.link('/campaigns/' + row.id, scope))}">${T(lang, 'افتح', 'Open')}</a></td>
    </tr>`;
  });

  const campaignMini = campaignList.slice(0, 5).map((row) => {
    const status = statusLabel(lang, row.status);
    const label = badge(status[0], status[1]);
    let seg = {};
    try { seg = JSON.parse(row.segment || '{}'); } catch (err) { seg = {}; }
    const count = campaigns.segment(db, scope.businessId, seg).count;
    return `<a class="mini-row" href="${e(pages.link('/campaigns/' + row.id, scope))}">
      <span class="mini-main"><strong>${e(D(lang, row.name))}</strong><span class="muted">${e(segmentText(seg, lang))} · ${e(String(count))} ${e(patients(lang, count))}</span></span>
      ${label}
    </a>`;
  }).join('');

  const outs = campaigns.optOuts(db, scope.businessId).map((row) => {
    const reason = String(row.reason || '');
    const shown = lang === 'en' && OPT_OUT_REASON[reason] ? OPT_OUT_REASON[reason] : D(lang, reason);
    return `<tr>
    <td class="mono">${e(row.phone.length === 9 ? '0' + row.phone : row.phone)}</td>
    <td>${e(shown)}</td>
    <td class="mono">${e(when(lang, row.created_at, tz))}</td>
    <td><form method="post" action="${e(pages.link('/campaigns/optin', scope))}">
      <input type="hidden" name="phone" value="${e(row.phone)}">
      <button class="btn btn-sm btn-ghost" type="submit">${T(lang, 'رجّعه', 'Put back')}</button></form></td>
  </tr>`;
  });

  res.send(shell({
    lang,
    title: T(lang, 'الحملات', 'Campaigns'),
    subtitle: biz ? biz.name : '',
    active: 'campaigns',
    nav: pages.nav(scope, 'campaigns'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/campaigns', lang)}
    ${band([
      { label: T(lang, 'الحملات', 'Campaigns'), value: String(campaignList.length) },
      { label: T(lang, 'مسودات', 'Drafts'), value: String(campaignList.filter((c) => c.status !== 'sent' && c.status !== 'scheduled').length) },
      { label: T(lang, 'مجدولة', 'Scheduled'), value: String(campaignList.filter((c) => c.status === 'scheduled').length) },
      { label: T(lang, 'أُرسلت', 'Sent'), value: String(campaignList.filter((c) => c.status === 'sent').length) },
    ])}
    <div class="flash flash-warn">${T(lang,
      'البث الجماعي على واتساب يحتاج قوالب معتمدة من ميتا (Message Templates) قبل ما يقبلها واتساب.',
      'Broadcasting on WhatsApp needs templates approved by Meta (Message Templates) before WhatsApp accepts them.')}
      ${T(lang,
      'الحملة تمر على نفس طبقة القنوات: لو القناة متصلة تنرسل على واتساب، وإلا تنكتب في محادثة المريض داخل النظام كسجل.',
      'A campaign goes through the same channel layer: if the channel is connected it goes out on WhatsApp, otherwise it is written into the patient conversation inside the system as a record.')}</div>
    ${cols(
      `${builder(db, scope, biz, req.query, lang)}`,
      `${card({
        title: T(lang, 'الحملات', 'Campaigns'),
        desc: T(lang, 'آخر 5 حملات', 'The last 5 campaigns'),
        body: campaignMini || `<div class="empty">${T(lang, 'ما فيه حملات بعد.', 'No campaigns yet.')}</div>`,
      })}
      ${panel({
        key: 'optout',
        title: T(lang, 'قائمة إلغاء الاشتراك', 'Opt-out list'),
        summary: outs.length
          ? T(lang, outs.length + ' جوال ما تنرسل لهم أي حملة', outs.length + (outs.length === 1 ? ' number gets' : ' numbers get') + ' no campaign')
          : T(lang, 'ما فيه أحد طلب إلغاء', 'Nobody asked to opt out'),
        body: `${table(
          [T(lang, 'الجوال', 'Mobile'), T(lang, 'السبب', 'Reason'), T(lang, 'التاريخ', 'Date'), ''],
          outs,
          T(lang, 'ما فيه أحد طلب إلغاء.', 'Nobody asked to opt out.')
        )}
        <form method="post" action="${e(pages.link('/campaigns/optout', scope))}" class="inline-form" style="margin-top:12px">
          <input class="input input-sm" type="text" name="phone" placeholder="05xxxxxxxx" required>
          <button class="btn btn-sm btn-ghost" type="submit">${T(lang, 'أضف للإلغاء يدويًا', 'Add to the opt-out list by hand')}</button>
        </form>`,
      })}`
    )}`,
  }));
});

router.post('/create', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const campaign = campaigns.create(db, scope.businessId, {
    name: req.body.name,
    message: req.body.message,
    tag: req.body.tag,
    noVisitDays: req.body.noVisitDays,
    serviceId: req.body.serviceId,
    noShow: req.body.noShow,
    upcomingDays: req.body.upcomingDays,
    scheduled_at: req.body.scheduled_at,
  }, scope.name);
  const back = pages.link('/campaigns', scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!campaign) {
    return res.redirect(back + sep + 'err=' + encodeURIComponent(
      T(lang, 'اسم الحملة ونص الرسالة مطلوبين.', 'A campaign name and the message text are required.')));
  }
  res.redirect(pages.link('/campaigns/' + campaign.id, scope, {
    ok: T(lang, 'انحفظت الحملة. راجع العدد والنتائج، وبعدها أرسل.', 'The campaign is saved. Check the count and the results, then send it.'),
  }));
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const lang = i18n.langOf(req);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const tz = biz ? biz.timezone : null;
  const out = campaigns.results(db, scope.businessId, Number(req.params.id));
  if (!out) return res.status(404).send(T(lang, 'الحملة غير موجودة.', 'That campaign does not exist.'));
  const c = out.campaign;
  const seg = campaigns.segment(db, scope.businessId, c.filters);
  const rendered = campaigns.render(c.message, { name: FAKE.name, clinic: biz.name });

  const logRows = out.rows.map((row) => `<tr>
    <td>${e(D(lang, row.name || ''))}</td>
    <td class="mono">${e(row.phone)}</td>
    <td>${row.status === 'sent' ? badge(T(lang, 'أُرسلت', 'Sent'), 'ok')
      : row.status === 'failed' ? badge(T(lang, 'فشلت', 'Failed'), 'danger') : badge(T(lang, 'تخطّينا', 'Skipped'), 'muted')}
      ${row.error ? `<div class="muted">${e(D(lang, skipLabel(lang, row.error)))}</div>` : ''}</td>
    <td>${row.replied ? badge(T(lang, 'رد', 'Replied'), 'ok') : `<span class="muted">${T(lang, '—', '—')}</span>`}</td>
    <td class="mono">${e(when(lang, row.created_at, tz))}</td>
  </tr>`);

  res.send(shell({
    lang,
    title: c.name,
    subtitle: biz ? biz.name : '',
    active: 'campaigns',
    nav: pages.nav(scope, 'campaigns'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/campaigns', scope))}">${T(lang, 'كل الحملات', 'All campaigns')}</a>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/campaigns', lang)}
    <div class="stats">
      ${stat(T(lang, 'الشريحة', 'Segment'), String(seg.count), segmentText(c.filters, lang))}
      ${stat(T(lang, 'أُرسلت', 'Sent'), String(out.counts.sent))}
      ${stat(T(lang, 'وصلت', 'Delivered'), String(out.counts.sent),
        T(lang, 'مكتوبة في محادثة المريض', 'written into the patient conversation')
        + (out.counts.failed ? T(lang, ' — فشل ' + out.counts.failed, ' — ' + out.counts.failed + ' failed') : ''))}
      ${stat(T(lang, 'ردّوا', 'Replied'), String(out.counts.replied))}
      ${stat(T(lang, 'تخطّيناهم (إلغاء)', 'Skipped (opt-out)'), String(out.counts.optedOut))}
    </div>
    ${card({
      title: T(lang, 'الرسالة', 'The message'),
      desc: T(lang, 'المعاينة على مريض تجريبي: ', 'Preview on a sample patient: ') + D(lang, FAKE.name),
      body: `<div class="campaign-preview"><div class="bubble bubble-bot">${e(D(lang, rendered))}</div></div>
        <p class="muted">${T(lang, 'القالب: ', 'Template: ')}${e(D(lang, c.message))}</p>`,
      actions: `<form method="post" action="${e(pages.link('/campaigns/' + c.id + '/send', scope))}">
        <button class="btn btn-sm" type="submit">${c.sent_at
          ? T(lang, 'أرسل مرة ثانية للمتبقين', 'Send again to the rest')
          : T(lang, 'أرسل الآن', 'Send now')}</button></form>`,
    })}
    ${card({
      title: T(lang, 'سجل المستلمين', 'Recipient log'),
      desc: T(lang, 'لكل مريض: أُرسلت، أو تخطّينا (إلغاء اشتراك / حد اليوم)، أو فشلت، وهل رد بعدها.',
        'For each patient: sent, skipped (opt-out or the daily limit), or failed, and whether they replied after it.'),
      body: table([T(lang, 'الاسم', 'Name'), T(lang, 'الجوال', 'Mobile'), T(lang, 'الحالة', 'State'), T(lang, 'رد؟', 'Replied?'), T(lang, 'الوقت', 'When')],
        logRows, T(lang, 'ما أرسلنا شي بعد. اضغط "أرسل الآن".', 'Nothing sent yet. Press "Send now".')),
    })}
    <div class="flash flash-warn">${T(lang,
      'الإرسال الحقيقي على واتساب يحتاج قالب معتمد من ميتا. لحد ما يوصل الاعتماد، الحملة تنكتب في محادثة المريض داخل النظام،',
      'A real WhatsApp send needs a template approved by Meta. Until the approval arrives, the campaign is written into the patient conversation inside the system,')}
      ${T(lang,
      'وتنرسل على واتساب فقط إذا كانت قناة العيادة متصلة وكان القالب مقبول.',
      'and goes out on WhatsApp only if the clinic channel is connected and the template is accepted.')}</div>`,
  }));
});

router.post('/:id/send', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  const id = Number(req.params.id);
  const out = await campaigns.send(db, scope.businessId, id, {});
  const back = pages.link('/campaigns/' + id, scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!out.ok) {
    return res.redirect(back + sep + 'err=' + encodeURIComponent(out.message || T(lang, 'ما قدرنا نرسل.', 'We could not send it.')));
  }
  res.redirect(back + sep + 'ok=' + encodeURIComponent(T(lang,
    'تم: أُرسلت ' + out.sent + '، تخطّينا ' + out.skipped + '، فشلت ' + out.failed + '.',
    'Done: ' + out.sent + ' sent, ' + out.skipped + ' skipped, ' + out.failed + ' failed.')));
});

router.post('/optout', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  campaigns.optOut(db, scope.businessId, String(req.body.phone || ''), 'إضافة يدوية');
  const back = pages.link('/campaigns', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(
    T(lang, 'أضفناه لقائمة الإلغاء.', 'Added to the opt-out list.')));
});

router.post('/optin', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const lang = i18n.langOf(req);
  campaigns.optIn(db, scope.businessId, String(req.body.phone || ''));
  const back = pages.link('/campaigns', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(
    T(lang, 'شلناه من قائمة الإلغاء.', 'Removed from the opt-out list.')));
});

module.exports = router;
