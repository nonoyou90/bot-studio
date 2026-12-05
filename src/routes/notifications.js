'use strict';
// /notifications — where a clinic decides what it hears about, on which channel,
// and when. The rules that actually block a send live in src/lib/notifications.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, table, flash, band, cols, panel, stamp } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const notifications = require('../lib/notifications');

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
  const unread = notifications.unread(db, bid);
  const today = notifications.local(new Date(), notifications.timezoneOf(db, bid)).day;
  const todayCount = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE business_id = ? AND day = ?').get(bid, today).c;
  const logRows = db.prepare('SELECT * FROM notification_log WHERE business_id = ? ORDER BY id DESC LIMIT 20').all(bid);

  const eventsCard = card({
    title: 'الأحداث والقنوات',
    desc: 'لكل حدث تختار يوصل فين. اللي مو مفعّل ما ينرسل أصلًا، حتى لو كان الحدث صار.',
    body: `<form method="post" action="${e(pages.link('/notifications/save', scope))}">
      <div class="notif-prefs">${table(['الحدث', 'داخل المنصة', 'واتساب', 'إيميل'], prefRows(prefs), 'ما فيه أحداث.')}</div>
      <div class="form-grid" style="margin-top:14px">
        ${field('ساعات الهدوء من', input('quiet_from', st.quiet_from || '', { type: 'time' }), 'خلالها ما ينرسل واتساب ولا إيميل')}
        ${field('إلى', input('quiet_to', st.quiet_to || '', { type: 'time' }))}
        ${field('ملخص يومي الساعة', `<select class="input" name="digest_hour">
          <option value="">بدون ملخص يومي</option>
          ${Array.from({ length: 24 }).map((_, h) => {
            const key = String(h).padStart(2, '0');
            return `<option value="${key}"${st.digest_hour === key ? ' selected' : ''}>${key}:00</option>`;
          }).join('')}
        </select>`, 'لما تختار ساعة، الرسائل الفردية تتحول لملخص واحد في اليوم')}
      </div>
      <div class="btn-row" style="margin-top:12px"><button class="btn" type="submit">حفظ الإعدادات</button></div>
    </form>`,
  });

  const channelsCard = card({
    title: 'وجهة الإرسال',
    desc: 'ما نرسل واتساب ولا إيميل إلا بعد ما توافق، وكل إرسال ينحفظ في السجل.',
    body: `<form method="post" action="${e(pages.link('/notifications/save', scope))}">
      ${field('جوال الإشعارات', input('notify_phone', st.notify_phone || '', { placeholder: '05xxxxxxxx' }), 'رقم صاحب العيادة أو المدير')}
      ${field('إيميل الإشعارات', input('notify_email', st.notify_email || '', { type: 'email', placeholder: 'owner@clinic.com' }))}
      <div class="stack" style="margin:10px 0">
        ${box('whatsapp_optin', st.whatsapp_optin, 'أوافق على إشعارات واتساب على هذا الرقم')}
        ${box('email_optin', st.email_optin, 'أوافق على إشعارات الإيميل')}
      </div>
      ${field('أقصى عدد رسائل خارجية في اليوم', input('daily_cap', String(st.daily_cap), { type: 'number', min: 1, max: 200 }), 'حماية من الضجيج')}
      <div class="btn-row" style="margin-top:10px"><button class="btn btn-sm" type="submit">حفظ</button></div>
    </form>`,
  });

  const logPanel = panel({
    key: 'log',
    title: 'سجل الإرسال',
    summary: logRows.length ? logRows.length + ' حركة · آخرها ' + stamp(logRows[0].created_at) : 'ما فيه إرسال بعد',
    body: table(['الوقت', 'القناة', 'الحالة', 'السبب', 'إلى'], logRows.map((row) => {
      const status = STATUS_LABEL[row.status] || [row.status, 'muted'];
      return `<tr>
        <td class="mono">${e(stamp(row.created_at))}</td>
        <td>${e(row.channel === 'digest' ? 'ملخص' : (CHANNEL_LABEL[row.channel] || row.channel))}</td>
        <td>${badge(status[0], status[1])}</td>
        <td class="muted">${e(row.reason || '')}</td>
        <td class="mono">${e(row.detail || '')}</td>
      </tr>`;
    }), 'ما فيه إرسال بعد. جرّب «إشعار تجريبي».'),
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
    ])}
    ${cols(
      `${eventsCard}`,
      `${channelsCard}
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
  if (String(req.body.all) === '1') notifications.markAllRead(db, scope.businessId, by);
  else if (req.body.id) notifications.markRead(db, scope.businessId, Number(req.body.id), by);
  const count = notifications.unread(db, scope.businessId);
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

module.exports = router;
