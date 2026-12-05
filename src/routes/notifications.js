'use strict';
// /notifications — where a clinic decides what it hears about, on which channel,
// and when. The rules that actually block a send live in src/lib/notifications.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, table, flash, band, cols, panel, stamp } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const notifications = require('../lib/notifications');
const push = require('../lib/push');

const router = express.Router();
router.use(staff.requireStaff);

const CHANNEL_LABEL = { inapp: 'داخل المنصة', whatsapp: 'واتساب', email: 'إيميل' };
const STATUS_LABEL = { sent: ['أُرسل', 'ok'], blocked: ['محجوب', 'muted'], failed: ['فشل', 'danger'], sending: ['قيد الإرسال', 'warn'] };

function box(name, checked, label) {
  return `<label class="check"><input type="checkbox" name="${e(name)}" value="1"${checked ? ' checked' : ''}><span>${e(label)}</span></label>`;
}

function prefRows(prefs) {
  return notifications.KINDS.map((kind) => {
    const p = prefs[kind.key];
    return `<tr>
      <td><strong>${e(kind.label)}</strong><div class="muted">${e(kind.hint)}</div></td>
      <td>${box('inapp_' + kind.key, p.inapp, 'داخل المنصة')}</td>
      <td>${box('push_' + kind.key, p.push, 'الموبايل')}</td>
      <td>${box('whatsapp_' + kind.key, p.whatsapp, 'واتساب')}</td>
      <td>${box('email_' + kind.key, p.email, 'إيميل')}</td>
    </tr>`;
  });
}

router.get('/', (req, res) => {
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

  const eventsCard = card({
    title: 'الأحداث والقنوات',
    desc: 'لكل حدث تختار يوصل فين. اللي مو مفعّل ما ينرسل أصلًا، حتى لو كان الحدث صار.',
    body: `<form method="post" action="${e(pages.link('/notifications/save', scope))}">
      <div class="notif-prefs">${table(['الحدث', 'داخل المنصة', 'الموبايل', 'واتساب', 'إيميل'], prefRows(prefs), 'ما فيه أحداث.')}</div>
      <div class="form-grid" style="margin-top:14px">
        ${field('ساعات الهدوء من', input('quiet_from', st.quiet_from || '', { type: 'time' }), 'ما ينرسل خلالها شي')}
        ${field('إلى', input('quiet_to', st.quiet_to || '', { type: 'time' }))}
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
    desc: 'ما نرسل واتساب ولا إيميل إلا بعد ما توافق، وكل إرسال ينحفظ في السجل.',
    body: `<form method="post" action="${e(pages.link('/notifications/save', scope))}">
      <div class="form-grid compact">
        ${field('جوال الإشعارات', input('notify_phone', st.notify_phone || '', { placeholder: '05xxxxxxxx' }), 'رقم صاحب العيادة')}
        ${field('إيميل الإشعارات', input('notify_email', st.notify_email || '', { type: 'email', placeholder: 'owner@clinic.com' }))}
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

  const devices = push.devices(db, bid, viewer.staffId).length;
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
      <td class="mono">${e(stamp(row.at))}</td>
      <td>${e(row.to_name || '')}</td>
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
        <td class="mono">${e(stamp(row.created_at))}</td>
        <td>${e(row.channel === 'digest' ? 'ملخص' : (CHANNEL_LABEL[row.channel] || row.channel))}</td>
        <td>${badge(status[0], status[1])}</td>
        <td class="muted">${e(row.reason || '')}</td>
        <td class="mono">${e(row.detail || '')}</td>
      </tr>`;
    }), 'ما فيه إرسال بعد. جرّب «إشعار تجريبي».')}`,
  });

  res.send(shell({
    title: 'الإشعارات',
    subtitle: biz ? biz.name : '',
    active: 'notifications',
    nav: pages.nav(scope, 'notifications'),
    userName: scope.name,
    actions: `<form method="post" action="${e(pages.link('/notifications/test', scope))}"><button class="btn btn-sm btn-ghost" type="submit">إشعار تجريبي</button></form>`,
    body: `${flash(req)}
    ${pages.switcher(scope, '/notifications')}
    ${band([
      { label: 'غير مقروء', value: String(unread) },
      { label: 'إشعارات اليوم', value: String(todayCount) },
      { label: 'واتساب', value: st.whatsapp_optin && st.notify_phone ? 'مفعّل' : 'موقف' },
      { label: 'إيميل', value: st.email_optin && st.notify_email ? 'مفعّل' : 'موقف' },
      { label: 'أجهزة الإشعار', value: String(devices) },
    ])}
    ${cols(
      `${eventsCard}`,
      `${channelsCard}
      ${pushCard}
      ${logPanel}`
    )}`,
  }));
});

router.post('/save', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  notifications.savePrefs(db, scope.businessId, req.body);
  notifications.saveSettings(db, scope.businessId, req.body);
  res.redirect(pages.link('/notifications', scope, { ok: 'انحفظت إعدادات الإشعارات.' }));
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
  res.redirect(pages.link('/notifications', scope));
});

router.post('/test', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = notifications.emit(db, scope.businessId, {
    kind: 'handoff',
    title: 'إشعار تجريبي',
    body: 'هذا إشعار تجريبي عشان تتأكد إن القنوات شغالة.',
    href: '/notifications',
  }, { dedupeKey: 'test:' + Date.now() });
  const sent = (out.sent || []).filter((row) => row && row.status === 'sent').length;
  const blocked = (out.sent || []).filter((row) => row && row.status === 'blocked').length;
  const note = sent
    ? 'انرسل إشعار تجريبي على ' + sent + ' قناة.'
    : (blocked ? 'انحفظ الإشعار داخل المنصة، و' + blocked + ' قناة محجوبة — شوف السبب في سجل الإرسال.' : 'انحفظ الإشعار داخل المنصة.');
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
