'use strict';
// /notifications — where a clinic decides what it hears about, on which channel,
// and when. The rules that actually block a send live in src/lib/notifications.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, table, flash, band, cols, panel, stamp, whenAr, timeAr } = require('../views/layout');
const i18n = require('../lib/i18n');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const notifications = require('../lib/notifications');
const push = require('../lib/push');
const verify = require('../lib/verify');
const providers = require('../lib/providers');

const router = express.Router();
router.use(staff.requireStaff);

const CHANNEL_LABEL = { inapp: 'داخل المنصة', whatsapp: 'واتساب', email: 'إيميل', sms: 'رسائل SMS' };
const STATUS_LABEL = {
  sent: ['أُرسل', 'ok'], blocked: ['محجوب', 'muted'], failed: ['فشل', 'danger'],
  sending: ['قيد الإرسال', 'warn'], skipped: ['ما انرسل', 'warn'],
};
const REASON_LABEL = {
  unverified_target: 'الرقم مو مؤكد',
  provider_not_configured: 'المزوّد مو مضبوط',
  no_recipient: 'ما فيه وجهة',
};

// The clinic's own words: a staff member's name, the line a booking wrote, the
// digest text. They are never translated, and in English they are isolated so
// the sentence around them does not reorder them. A stored notification is the
// record of what happened, so it goes through here and not the dictionary: the
// dictionary has «د» for the minute unit, and «د. ريم العتيبي» came out as
// "m. ريم العتيبي" on the English screen.
function D(lang, text) {
  const value = String(text == null ? '' : text);
  return lang === 'en' ? i18n.isolateArabic(value) : value;
}

function box(name, checked, label, disabled, reason) {
  if (disabled) {
    // A channel with no provider cannot be switched on: the box is dead and the
    // old value rides along untouched.
    return `<label class="check check-off" title="${e(reason || '')}"><input type="checkbox"${checked ? ' checked' : ''} disabled>` +
      `<input type="hidden" name="${e(name)}" value="${checked ? '1' : ''}"><span>${e(label)}</span></label>`;
  }
  return `<label class="check"><input type="checkbox" name="${e(name)}" value="1"${checked ? ' checked' : ''}><span>${e(label)}</span></label>`;
}

function prefRows(prefs, truth) {
  const off = (channel) => (truth && truth[channel] && truth[channel].live === false);
  const why = (channel) => (off(channel) ? (truth[channel].missing || 'مو مفعّل') : '');
  return notifications.KINDS.map((kind) => {
    const p = prefs[kind.key];
    return `<tr>
      <td><strong>${e(kind.label)}</strong><div class="muted">${e(kind.hint)}</div></td>
      <td>${box('inapp_' + kind.key, p.inapp, 'داخل المنصة')}</td>
      <td>${box('push_' + kind.key, p.push, 'الموبايل')}</td>
      <td>${box('whatsapp_' + kind.key, p.whatsapp, 'واتساب', off('whatsapp'), why('whatsapp'))}</td>
      <td>${box('email_' + kind.key, p.email, 'إيميل', off('email'), why('email'))}</td>
    </tr>`;
  });
}

router.get('/', (req, res) => {
  const lang = i18n.langOf(req);
  const when = (iso, tz) => (lang === 'en' ? i18n.whenEn(iso, tz) : whenAr(iso, tz));
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const bid = scope.businessId;
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(bid);

  const st = notifications.settings(db, bid);
  const prefs = notifications.prefs(db, bid);
  const viewer = staff.viewerOf(scope);
  const unread = notifications.unread(db, bid, viewer);
  const escalations = notifications.escalations(db, bid, 6);
  const today = notifications.local(new Date(), notifications.timezoneOf(db, bid)).day;
  const todayCount = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE business_id = ? AND day = ?').get(bid, today).c;
  const logRows = db.prepare('SELECT * FROM notification_log WHERE business_id = ? ORDER BY id DESC LIMIT 20').all(bid);

  // What can actually leave this clinic right now, and whose number proved
  // itself. Both panels read from the same source the sender does.
  verify.ensureDefaults(db, bid);
  const truth = providers.state(db, bid);
  const vsum = verify.summary(db, bid);
  const liveCount = ['push', 'email', 'sms', 'whatsapp'].filter((key) => truth[key].live).length;
  const L = (href) => pages.link(href, scope);

  const eventsCard = card({
    title: 'الأحداث والقنوات',
    desc: 'لكل حدث تختار يوصل فين. اللي مو مفعّل ما ينرسل أصلًا، حتى لو كان الحدث صار.',
    body: `<form method="post" action="${e(pages.link('/notifications/save', scope))}">
      <div class="notif-prefs">${table(['الحدث', 'داخل المنصة', 'الموبايل', 'واتساب', 'إيميل'], prefRows(prefs, truth), 'ما فيه أحداث.')}</div>
      <div class="form-grid" style="margin-top:14px">
        ${field('ساعات الهدوء من', timeAr('quiet_from', st.quiet_from || '', lang), 'ما ينرسل خلالها شي')}
        ${field('إلى', timeAr('quiet_to', st.quiet_to || '', lang))}
        ${field('ملخص يومي الساعة', `<select class="input" name="digest_hour">
          <option value="">بدون ملخص يومي</option>
          ${Array.from({ length: 24 }).map((_, h) => {
            const key = String(h).padStart(2, '0');
            return `<option value="${key}"${st.digest_hour === key ? ' selected' : ''}>${key}:00</option>`;
          }).join('')}
        </select>`, 'بدل رسالة لكل حدث')}
        ${field('تصعيد بعد (دقائق)', input('escalate_minutes', String(st.escalate_minutes || 5), { type: 'number', min: 1, max: 120 }), 'بعدها يطلع للمالك')}
        ${field('رابط المنصة', input('base_url', st.base_url || '', { placeholder: 'https://clinic.example.com' }), 'يستخدم في لينك الواتساب')}
      </div>
      <div class="btn-row" style="margin-top:12px"><button class="btn" type="submit">حفظ الإعدادات</button></div>
    </form>`,
  });

  const channelsCard = card({
    title: 'وجهة الإرسال',
    desc: 'الرقم أو الإيميل ما يستقبل شي قبل ما يتأكد بكود. تأكيد الأرقام تحت.',
    body: `<form method="post" action="${e(pages.link('/notifications/save', scope))}">
      <div class="form-grid compact">
        ${field('جوال الإشعارات', `<input class="input input-ltr" dir="ltr" name="notify_phone" value="${e(st.notify_phone || '')}" placeholder="05xxxxxxxx">`, 'رقم صاحب العيادة')}
        ${field('إيميل الإشعارات', `<input class="input input-ltr" dir="ltr" type="email" name="notify_email" value="${e(st.notify_email || '')}" placeholder="owner@clinic.com">`)}
      </div>
      <div class="checks-row">
        ${box('whatsapp_optin', st.whatsapp_optin, 'أوافق على واتساب')}
        ${box('email_optin', st.email_optin, 'أوافق على الإيميل')}
      </div>
      <div class="cap-row">
        ${field('أقصى رسائل خارجية في اليوم', input('daily_cap', String(st.daily_cap), { type: 'number', min: 1, max: 200 }), 'حماية من الضجيج')}
        <button class="btn btn-sm" type="submit">حفظ</button>
      </div>
    </form>`,
  });

  const teamRows = db.prepare('SELECT id, name, phone, role FROM staff_contacts WHERE business_id = ? ORDER BY id').all(bid);
  const teamChannels = ['whatsapp', 'email'].concat(truth.sms.live ? ['sms'] : []);
  const ROLE_LABEL = { owner: 'مالك', doctor: 'دكتور', staff: 'استقبال' };
  const addrFields = (staffId, channel, row) => `<input type="hidden" name="staff_id" value="${staffId}">
      <input type="hidden" name="channel" value="${e(channel)}">
      <input class="input input-sm input-ltr" name="address" dir="ltr" value="${e(row ? row.address : '')}" placeholder="${channel === 'email' ? 'owner@clinic.com' : '05xxxxxxxx'}" aria-label="العنوان">
      <button class="btn btn-sm btn-ghost" type="submit">${row ? 'حفظ' : 'إضافة'}</button>`;
  const addrForm = (staffId, channel, row) => {
    const form = (inner) => `<form method="post" action="${e(L('/notifications/verify/address'))}" class="addr-form">${inner}</form>`;
    if (!row) return form(addrFields(staffId, channel, row));
    return `<div class="addr-line"><span class="mono addr" dir="ltr">${e(row.address).replace('@', '@<wbr>')}</span>
      <details class="addr-edit"><summary>تغيير</summary>${form(addrFields(staffId, channel, row))}</details>
    </div>`;
  };
  const actionCell = (row) => {
    if (!row) return '<span class="muted tiny">احفظ العنوان أول</span>';
    if (row.state === 'verified') {
      return `<form method="post" action="${e(L('/notifications/verify/revoke'))}"><input type="hidden" name="target_id" value="${row.id}"><button class="btn btn-sm btn-ghost" type="submit">إلغاء التأكيد</button></form>`;
    }
    const send = row.state === 'pending'
      ? `<form method="post" action="${e(L('/notifications/verify/send'))}"><input type="hidden" name="target_id" value="${row.id}"><button class="linkish" type="submit">أرسل كود جديد</button></form>`
      : `<form method="post" action="${e(L('/notifications/verify/send'))}"><input type="hidden" name="target_id" value="${row.id}"><button class="btn btn-sm" type="submit">أرسل كود</button></form>`;
    if (row.state !== 'pending') return send;
    const dev = verify.lastDevCode(bid, row.id);
    return `<div class="verify-row">
      <form method="post" action="${e(L('/notifications/verify/check'))}" class="code-form">
        <input type="hidden" name="target_id" value="${row.id}">
        <input class="input input-code mono" name="code" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" aria-label="كود التحقق">
        <button class="btn btn-sm" type="submit">تأكيد</button>
      </form>${send}
      ${dev ? `<div class="dev-note"><span class="dev-tag">بيانات تطوير فقط</span>الكود <strong class="mono">${e(dev)}</strong></div>` : ''}
    </div>`;
  };
  const teamTable = table(['العضو', 'العنوان', 'الحالة', 'التحقق'], teamRows.flatMap((person) => teamChannels.map((channel, index) => {
    const row = verify.target(db, bid, person.id, channel);
    const state = row ? row.state : 'unverified';
    const stateBadge = state === 'verified' ? badge('مؤكد', 'ok')
      : (state === 'pending' ? badge('بانتظار الكود', 'warn') : badge('غير مؤكد', 'muted'));
    return `<tr>
      ${index === 0 ? `<td rowspan="${teamChannels.length}" class="nowrap"><strong>${e(D(lang, person.name))}</strong><div class="muted tiny">${e(ROLE_LABEL[person.role] || 'استقبال')}</div></td>` : ''}
      <td><div class="muted tiny">${e(verify.CHANNEL_LABEL[channel] || channel)}</div>${addrForm(person.id, channel, row)}</td>
      <td>${stateBadge}${row && row.verified_at ? `<div class="muted tiny">${e(stamp(row.verified_at).slice(0, 10))}</div>` : ''}</td>
      <td>${actionCell(row)}</td>
    </tr>`;
  })), 'ما فيه أعضاء فريق.');
  const teamPanel = panel({
    key: 'team',
    title: 'أرقام الفريق والتحقق',
    summary: vsum.verified + ' من ' + vsum.total + ' مؤكد · ' + teamRows.length + ' عضو',
    open: vsum.pending > 0,
    body: `<p class="muted tiny" style="margin:0 0 10px">ما ينرسل واتساب ولا إيميل على رقم إلا بعد ما يرجع منه الكود: 6 أرقام، صالح 10 دقائق، ومحاولات محدودة.</p>${teamTable}`,
  });

  const devices = push.devices(db, bid, viewer.staffId).length;

  const TRUTH_NAME = { push: 'إشعارات الموبايل', email: 'إيميل', sms: 'رسائل SMS', whatsapp: 'واتساب' };
  const TRUTH_USE = { push: 'تنبيه على جهاز الموظف', email: 'رسائل الإشعارات', sms: 'أكواد التحقق', whatsapp: 'أكواد التحقق والتنبيهات' };
  const truthRow = (key) => {
    const entry = truth[key];
    const state = entry.live ? badge('جاهز', 'ok') : badge(providers.reasonLabel(entry.reason), 'warn');
    const extra = entry.live
      ? (key === 'push' ? entry.devices + ' جهاز'
        : (key === 'whatsapp' ? (entry.templates && entry.templates.auth ? 'قالب الكود: ' + entry.templates.auth : 'ما فيه قالب كود مسجل')
          : 'مضبوط'))
      : (entry.missing || '');
    return `<div class="truth-row">
      <div><div class="truth-name">${e(TRUTH_NAME[key])}</div><div class="muted tiny">${e(TRUTH_USE[key])}</div></div>
      <div class="truth-state">${state}<div class="muted tiny">${e(extra)}</div></div>
    </div>`;
  };
  const templateForm = truth.whatsapp.live ? `<form method="post" action="${e(L('/notifications/templates'))}" class="tpl-form">
      ${field('قالب كود التحقق', input('wa_template_auth', st.wa_template_auth || '', { placeholder: 'otp_code' }))}
      ${field('قالب التنبيهات', input('wa_template_alert', st.wa_template_alert || '', { placeholder: 'staff_alert' }))}
      ${field('قالب التذكيرات', input('wa_template_reminder', st.wa_template_reminder || '', { placeholder: 'appointment_reminder' }))}
      ${field('قالب ملخص الافتتاح', input('wa_template_night', st.wa_template_night || '', { placeholder: 'opening_summary' }))}
      <p class="muted tiny" style="grid-column:1/-1;margin:0">ملخص الافتتاح متغيراته بالترتيب: العيادة، عدد المحادثات، الحجوزات بانتظار التأكيد، المرضى بانتظار موظف.</p>
      <p class="muted tiny" style="grid-column:1/-1;margin:0">التذكيرات تنرسل بقالب معتمد لما يمر 24 ساعة على آخر رسالة من المريض، لأن واتساب يرفض النص الحر بعدها. المتغيرات بالترتيب: الاسم، العيادة، الخدمة، التاريخ، الوقت، الرابط (اترك الفارغ فاضي).</p>
      <button class="btn btn-sm" type="submit">حفظ القوالب</button>
    </form>` : '';
  const truthCard = card({
    title: 'حالة القنوات',
    desc: 'الحالة من الإعدادات نفسها، مو من مفتاح في الشاشة. اللي مو مضبوط ما ينفع يتفعّل.',
    body: `<div class="truth-list">${['push', 'email', 'sms', 'whatsapp'].map(truthRow).join('')}</div>${templateForm}`,
  });
  // The opening summary: one message, three numbers, once a day. The card says
  // whether it can leave this clinic at all, because a summary that was never
  // configured must not look like a summary that was sent.
  const nightly = require('../lib/nightly');
  const dig = nightly.state(db, bid);
  const digFigs = nightly.preview(db, bid, notifications.timezoneOf(db, bid));
  const DIGEST_LABEL = {
    sent: ['انرسل', 'ok'],
    skipped_empty: ['ما صار شي، فما انرسل', 'muted'],
    no_target: ['ما فيه رقم مالك', 'warn'],
    no_template: ['ما فيه قالب ملخص', 'warn'],
    failed: ['فشل الإرسال', 'danger'],
  };
  const digLast = dig.last ? (DIGEST_LABEL[dig.last.status] || [dig.last.status, 'muted']) : null;
  const digestCard = card({
    title: 'ملخص الافتتاح',
    desc: 'رسالة وحدة للمالك عند أول موعد كل يوم: كم محادثة وصلت وأنت مسكّر، وكم حجز ينتظر تأكيد، وكم مريض ينتظر موظف. ما ينرسل شي لو ما صار شي، وما فيه تنبيه نص الليل.',
    body: `<div class="night-box">
      <div class="night-facts">
        <span>${dig.phone ? badge('رقم المالك ' + dig.phone, 'ok') : badge('ما فيه رقم مالك مسجل', 'warn')}</span>
        <span>${dig.template ? badge('القالب ' + dig.template, 'ok') : badge('ما فيه قالب ملخص', 'warn')}</span>
      </div>
      <p class="muted tiny">${dig.ready
        ? 'ينرسل على قالب معتمد عند أول موعد، لأن المالك غالباً ما راسل البوت خلال 24 ساعة.'
        : (dig.phone ? 'أضف قالب ملخص الافتتاح في القوالب فوق عشان ينرسل.' : 'أضف جوال الإشعارات فوق عشان ينرسل. الحين ما ينرسل شي.')}</p>
      ${digFigs
        ? `<div class="bubble bubble-bot night-bubble">${e(D(lang, nightly.templateText(biz, digFigs)))}</div>
           <p class="muted tiny">${digFigs.from === 'last' ? 'هذا اللي وصل في آخر ملخص.' : 'هذا شكل الرسالة بأرقام آخر ليلة.'}</p>`
        : '<p class="muted tiny">ما صار شي الليلة، فما ينرسل شي.</p>'}
      ${digLast ? `<div class="muted tiny">آخر محاولة: ${e(when(dig.last.created_at))} · ${e(digLast[0])}${dig.last.error ? ' · ' + e(dig.last.error) : ''}</div>` : ''}
    </div>`,
  });
  const pushCard = card({
    title: 'إشعارات الموبايل',
    desc: 'إشعار على جهاز الموظف يفتح المحادثة نفسها. الإذن ينطلب من هنا بس.',
    body: `<div class="push-box" data-push-box data-devices="${devices}">
      <div class="push-state" data-push-state>${devices ? devices + ' جهاز مسجل لهذه العيادة' : 'ما فيه جهاز مسجل بعد'}</div>
      <div class="push-actions">
        <button class="btn btn-sm" type="button" data-push-enable>تفعيل على هذا الجهاز</button>
        <button class="btn btn-sm btn-ghost" type="button" data-push-test>أرسل إشعار تجريبي</button>
      </div>
      <button class="push-off" type="button" data-push-off>إيقاف على هذا الجهاز</button>
      <p class="muted tiny" style="margin-top:8px">لو الجهاز ما دعمها أو الإذن مرفوض، يظهر التنبيه داخل التاب كبديل.</p>
    </div>`,
  });

  // Escalations sit at the top of the log: both answer "what left this clinic
  // and who did it reach".
  const escalationTable = escalations.length ? `<h3 class="panel-sub">التصعيدات</h3>
    ${table(['الوقت', 'إلى', 'السبب', 'الحالة'], escalations.map((row) => `<tr>
      <td class="mono">${e(when(row.at))}</td>
      <td>${e(D(lang, row.to_name || ''))}</td>
      <td class="muted">${e(row.reason === 'no_ack_' + (st.escalate_minutes || 5) + 'm' ? 'ما انقرأ خلال ' + (st.escalate_minutes || 5) + ' دقائق' : (row.reason || ''))}</td>
      <td>${badge(row.status === 'sent' ? 'وصل' : (row.status === 'sending' ? 'قيد الإرسال' : 'محجوب'), row.status === 'sent' ? 'ok' : 'muted')}</td>
    </tr>`), 'ما فيه تصعيد بعد.')}` : '';

  const logPanel = panel({
    key: 'log',
    title: 'سجل الإرسال والتصعيد',
    summary: logRows.length ? logRows.length + ' حركة · آخرها ' + stamp(logRows[0].created_at) : 'ما فيه إرسال بعد',
    body: `${escalationTable}<h3 class="panel-sub">آخر الإرسال</h3>${table(['الوقت', 'القناة', 'الحالة', 'السبب', 'إلى'], logRows.map((row) => {
      const status = STATUS_LABEL[row.status] || [row.status, 'muted'];
      return `<tr>
        <td class="mono">${e(when(row.created_at))}</td>
        <td>${e(row.channel === 'digest' ? 'ملخص' : (CHANNEL_LABEL[row.channel] || row.channel))}</td>
        <td>${badge(status[0], status[1])}</td>
        <td class="muted">${e(REASON_LABEL[row.reason] || row.reason || '')}</td>
        <td class="mono">${e(row.detail || '')}</td>
      </tr>`;
    }), 'ما فيه إرسال بعد. جرّب «إشعار تجريبي».')}`,
  });

  res.send(shell({
    title: lang === 'en' ? 'Notification settings' : 'إعدادات الإشعارات',
    subtitle: biz ? biz.name : '',
    active: 'notifications',
    nav: pages.nav(scope, 'notifications'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/notifications/inbox', scope))}">${lang === 'en' ? 'The notification centre' : 'مركز الإشعارات'}</a>
      <form method="post" action="${e(pages.link('/notifications/test', scope))}"><button class="btn btn-sm btn-ghost" type="submit">${lang === 'en' ? 'A test notification' : 'إشعار تجريبي'}</button></form>`,
    lang,
    body: i18n.html(lang, `${flash(req)}
    ${pages.switcher(scope, '/notifications')}
    <div class="head-facts">
      ${unread ? `<span>غير مقروء <b>${e(String(unread))}</b></span>` : ''}
      ${todayCount ? `<span>إشعارات اليوم <b>${e(String(todayCount))}</b></span>` : ''}
      <span>قنوات جاهزة <b>${e(liveCount + ' من 4')}</b></span>
      <span>أرقام مؤكدة <b>${e(vsum.verified + ' من ' + vsum.total)}</b></span>
      ${devices ? `<span>أجهزة الإشعار <b>${e(String(devices))}</b></span>` : ''}
    </div>
    ${cols(
      `${eventsCard}
      ${teamPanel}`,
      `${channelsCard}
      ${truthCard}
      ${digestCard}
      ${pushCard}
      ${logPanel}`
    )}`),
  }));
});

/* ---------------------------- the centre -------------------------------- */
// Every alert in one place, with a tab for each kind. In the "all" tab the
// booking and patient alerts come first, so the nightly work is never buried
// under a technical failure somebody is already looking at.
const KIND_ICON = {
  booking: '\u2713', cancellation: '\u00d7', waitlist: '\u25f7', handoff: '!',
  unanswered: '?', limit: '\u25b2', automation: '\u25f7', send_failure: '!',
  system: '!', backup_failure: '!',
};

router.get('/inbox', (req, res) => {
  const lang = i18n.langOf(req);
  const when = (iso, tz) => (lang === 'en' ? i18n.whenEn(iso, tz) : whenAr(iso, tz));
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const bid = scope.businessId;
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(bid);
  const viewer = staff.viewerOf(scope);
  const out = notifications.feed(db, bid, { tab: req.query.tab, viewer, limit: 100 });
  const tz = notifications.timezoneOf(db, bid);
  const labels = new Map(notifications.KINDS.map((kind) => [kind.key, kind.label]));
  const here = '/notifications/inbox?tab=' + out.tab;

  const tabs = notifications.TABS.map((tab) => {
    const count = out.counts[tab.key] || { c: 0, u: 0 };
    return `<a class="inbox-tab${tab.key === out.tab ? ' is-active' : ''}" href="${e(pages.link('/notifications/inbox', scope, { tab: tab.key }))}">${e(i18n.html(lang, tab.label))}${count.c ? ` <span class="count">${e(String(count.c))}</span>` : ''}</a>`;
  }).join('');

  // The chip names the category. When the alert's own title already says the
  // same words, a second copy is noise, so it is dropped: "A new confirmed
  // booking" does not need "A confirmed booking" beside it, and the Arabic
  // pair is the same rule read the other way.
  const titleOf = (row) => String((lang === 'en' && row.title_en) || row.title || '');
  const bodyOf = (row) => String((lang === 'en' && row.body_en) || row.body || '');
  const words = (text) => new Set(String(text || '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/)
    .filter((word) => word && !['a', 'an', 'the', 'of', 'in', 'on', 'to', 'من', 'في', 'على'].includes(word)));
  const covered = (label, title) => {
    const said = words(title);
    const needed = [...words(label)];
    return needed.length > 0 && needed.every((word) => said.has(word));
  };
  const chipOf = (row) => {
    const title = titleOf(row);
    const label = labels.get(row.kind) || 'إشعار';
    const shown = i18n.t(lang, label);
    if (!label || covered(shown, title)) return '';
    return `<span class="chip neu">${e(shown)}</span>`;
  };
  const rowHtml = (row) => `<div class="notif-row">
      <span class="notif-ico">${e(KIND_ICON[row.kind] || '\u2022')}</span>
      <div class="notif-main">
        <div><b>${e(D(lang, titleOf(row)))}</b>${row.read_at ? '' : ' <span class="notif-flag" aria-label="غير مقروء"></span>'}
          ${chipOf(row)}</div>
        ${row.body ? `<div class="muted">${e(D(lang, bodyOf(row)))}</div>` : ''}
        <div class="notif-meta">${e(when(row.created_at, tz))}${row.assignee_name ? ' · ' + e(D(lang, row.assignee_name)) : ''}${row.muted ? ' · مكتوم' : ''}</div>
      </div>
      <div class="row-acts">
        ${row.href ? `<a class="btn btn-sm btn-ghost" href="${e(row.href)}">افتح</a>` : ''}
        ${row.read_at ? '' : `<form method="post" action="${e(pages.link('/notifications/read', scope))}">
          <input type="hidden" name="id" value="${e(String(row.id))}">
          <input type="hidden" name="back" value="${e(here)}">
          <button class="btn btn-sm btn-ghost" type="submit">تم</button></form>`}
      </div>
    </div>`;

  const total = out.counts[out.tab] || { c: 0, u: 0 };
  const body = `<section class="card">
    <div class="card-h"><h3>${e((notifications.TABS.find((t) => t.key === out.tab) || {}).label || 'الكل')}</h3>
      <span class="sub">${e(String(out.rows.length))}${lang === 'en' ? ' of ' : ' من '}${e(String(total.c))}${total.u ? ' · ' + e(String(total.u)) + (lang === 'en' ? ' unread' : ' غير مقروء') : ''}</span></div>
    <div class="card-b">
      ${out.rows.length ? out.rows.map(rowHtml).join('')
        : `<div class="notif-empty">ما فيه إشعارات في هذا التبويب.</div>`}
    </div>
    ${total.u ? `<div class="card-f"><form method="post" action="${e(pages.link('/notifications/read', scope))}">
      <input type="hidden" name="all" value="1"><input type="hidden" name="back" value="${e(here)}">
      <button class="btn btn-sm btn-ghost" type="submit">تحديد الكل كمقروء</button></form></div>` : ''}
  </section>`;

  res.send(shell({
    title: lang === 'en' ? 'The notification centre' : 'مركز الإشعارات',
    subtitle: biz ? biz.name : '',
    active: 'notifications',
    nav: pages.nav(scope, 'notifications'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    actions: `<a class="btn btn-sm btn-ghost" href="${e(pages.link('/notifications', scope))}">${lang === 'en' ? 'Notification settings' : 'إعدادات الإشعارات'}</a>`,
    lang,
    body: i18n.html(lang, `${flash(req)}${pages.switcher(scope, '/notifications')}
      <div class="inbox-tabs" style="width:max-content;max-width:100%">${tabs}</div>
      ${body}`),
  }));
});

router.post('/save', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  notifications.savePrefs(db, scope.businessId, req.body);
  notifications.saveSettings(db, scope.businessId, req.body);
  // The two address fields on this form are the owner's own targets. A new
  // number is a new claim: it goes back to unverified until a code comes from it.
  const owner = notifications.ownerOf(db, scope.businessId);
  if (owner) {
    if (req.body.notify_phone) verify.setAddress(db, scope.businessId, owner.id, 'whatsapp', req.body.notify_phone);
    if (req.body.notify_email) verify.setAddress(db, scope.businessId, owner.id, 'email', req.body.notify_email);
  }
  res.redirect(pages.link('/notifications', scope, { ok: 'انحفظت إعدادات الإشعارات.' }));
});

// The two Meta template names, kept apart from the rest of the settings so a
// small form cannot blank the big one.
router.post('/templates', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  notifications.saveTemplates(db, scope.businessId, req.body);
  res.redirect(pages.link('/notifications', scope, { ok: 'انحفظت أسماء القوالب.' }));
});

/* ---------------- proving an address ---------------- */

router.post('/verify/address', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const staffId = Number(req.body.staff_id);
  const channel = String(req.body.channel || '');
  if (!['whatsapp', 'sms', 'email'].includes(channel)) {
    return res.redirect(pages.link('/notifications', scope, { err: 'قناة غير معروفة.' }));
  }
  const clean = verify.clean(channel, req.body.address);
  if (String(req.body.address || '').trim() && !clean) {
    return res.redirect(pages.link('/notifications', scope, {
      err: channel === 'email' ? 'الإيميل مو صحيح.' : 'الرقم مو صحيح، اكتبه مع رمز الدولة.',
    }));
  }
  verify.setAddress(db, scope.businessId, staffId, channel, clean);
  const note = clean ? 'انحفظ. أرسل كود عشان يتأكد قبل ما يوصله شي.' : 'انحذف العنوان.';
  res.redirect(pages.link('/notifications', scope, { ok: note }));
});

router.post('/verify/send', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  let out;
  try {
    out = await verify.send(db, scope.businessId, Number(req.body.target_id));
  } catch (err) {
    out = { ok: false, error: String(err.message || 'send_failed') };
  }
  if (!out.ok) {
    const note = out.error === 'cooldown' ? 'انتظر ' + (out.wait || 60) + ' ثانية قبل كود جديد.' : verify.label(out.error);
    return res.redirect(pages.link('/notifications', scope, { err: note }));
  }
  const note = out.delivered
    ? 'انرسل كود على ' + verify.mask(out.target.address) + '. صالح 10 دقائق.'
    : 'ما فيه مزوّد يرسل الكود (' + providers.reasonLabel(out.reason) + ')، فالكود ظاهر تحت بعلامة بيانات تطوير فقط.';
  res.redirect(pages.link('/notifications', scope, { ok: note }));
});

router.post('/verify/check', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = verify.check(db, scope.businessId, Number(req.body.target_id), req.body.code);
  if (!out.ok) {
    const note = out.error === 'wrong' ? 'الكود غلط. باقي ' + out.left + ' محاولة.' : verify.label(out.error);
    return res.redirect(pages.link('/notifications', scope, { err: note }));
  }
  res.redirect(pages.link('/notifications', scope, { ok: 'تم التأكيد. الرقم صار يستقبل إشعارات.' }));
});

router.post('/verify/revoke', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = verify.revoke(db, scope.businessId, Number(req.body.target_id));
  res.redirect(pages.link('/notifications', scope, out.ok ? { ok: 'انلغى التأكيد، والرقم رجع غير مؤكد.' } : { err: 'ما لقينا الرقم.' }));
});

router.post('/read', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.status(401).json({ error: 'no_clinic' });
  const by = scope.staffName || scope.name || '';
  const viewer = staff.viewerOf(scope);
  if (String(req.body.all) === '1') notifications.markAllRead(db, scope.businessId, by, viewer);
  else if (req.body.id) notifications.markRead(db, scope.businessId, Number(req.body.id), by);
  const count = notifications.unread(db, scope.businessId, viewer);
  if (String(req.get('accept') || '').includes('json') || req.xhr) return res.json({ ok: true, count });
  const back = String(req.body.back || '');
  res.redirect(back.startsWith('/notifications') ? back : pages.link('/notifications', scope));
});

router.post('/test', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = notifications.emit(db, scope.businessId, {
    kind: 'handoff',
    title: 'إشعار تجريبي',
    titleEn: 'A test notification',
    body: 'هذا إشعار تجريبي عشان تتأكد إن القنوات شغالة.',
    bodyEn: 'This is a test notification, to check that the channels are working.',
    href: '/notifications',
  }, { dedupeKey: 'test:' + Date.now() });
  const sent = (out.sent || []).filter((row) => row && row.status === 'sent').length;
  const held = (out.sent || []).filter((row) => row && (row.status === 'blocked' || row.status === 'skipped')).length;
  const note = sent
    ? 'انرسل إشعار تجريبي على ' + sent + ' قناة.'
    : (held ? 'انحفظ الإشعار داخل المنصة، و' + held + ' قناة ما انرسل عليها — شوف السبب في سجل الإرسال.' : 'انحفظ الإشعار داخل المنصة.');
  res.redirect(pages.link('/notifications', scope, { ok: note }));
});

// Mute a conversation: from a notification row or from the conversation page.
router.post('/mute', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.status(401).json({ error: 'no_clinic' });
  const viewer = staff.viewerOf(scope);
  // conversation ids are text in this app
  const sessionId = String(req.body.session_id || '').trim();
  if (!sessionId) return res.status(400).json({ error: 'no_session' });
  const kind = String(req.body.until || 'hour');
  const who = String(req.body.scope || '') === 'clinic' ? null : viewer.staffId;
  const out = notifications.mute(db, scope.businessId, sessionId, who, kind, scope.staffName || scope.name, new Date());
  const back = String(req.body.back || '/notifications');
  const note = kind === 'off' ? 'رجع الكتم عن المحادثة.' : (kind === 'tomorrow' ? 'المحادثة مكتومة لبكرة.' : 'المحادثة مكتومة لمدة ساعة.');
  if (String(req.get('accept') || '').includes('json') || req.xhr) {
    return res.json(Object.assign({ ok: true, note, session_id: sessionId, scope: who == null ? 'clinic' : 'staff' }, out));
  }
  res.redirect(back.startsWith('/') ? back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(note) : '/notifications');
});

// Take the conversation, so its notifications come to this person.
router.post('/assign', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const viewer = staff.viewerOf(scope);
  const sessionId = String(req.body.session_id || '').trim();
  const back = String(req.body.back || '/inbox');
  if (!viewer.staffId) {
    return res.redirect(back + (back.includes('?') ? '&' : '?') + 'err=' + encodeURIComponent('سجّل دخول برقمك الشخصي عشان ينسب لك المحادثة.'));
  }
  notifications.assign(db, scope.businessId, sessionId, viewer.staffId);
  const note = 'المحادثة صارت لك، وإشعاراتها بتروح لك.';
  if (String(req.get('accept') || '').includes('json') || req.xhr) return res.json({ ok: true, note });
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(note));
});

// Prove the device channel end to end: one push to this person's devices.
router.post('/push-test', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.status(401).json({ error: 'no_clinic' });
  const viewer = staff.viewerOf(scope);
  const st = notifications.settings(db, scope.businessId);
  const out = await push.send(db, scope.businessId, viewer.staffId, {
    title: 'إشعار تجريبي من منصة العيادة',
    body: 'لو وصلتك هذه، إشعارات الموبايل شغالة على جهازك.',
    url: notifications.linkFor(st, { href: '/notifications' }) || '/notifications',
    tag: 'push-test',
    kind: 'test',
  });
  const note = out.ok
    ? 'انرسل إشعار تجريبي على ' + out.sent + ' جهاز.'
    : (out.reason === 'no_devices' ? 'ما فيه جهاز مسجل. فعّل الإشعارات على هذا الجهاز أول.' : 'ما قدرنا نرسل: ' + String(out.results && out.results[0] && out.results[0].error || out.reason || 'خطأ').slice(0, 80));
  res.json({ ok: Boolean(out.ok), note, sent: out.sent || 0, failed: out.failed || 0 });
});

module.exports = router;
