'use strict';
// /channels — where a clinic connects its real channels. WhatsApp is the live
// one: number id, WABA id, permanent token, verify token, app secret, a real
// connection check against the Graph API, and a local simulator so the whole
// path is testable without a Meta account.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, table, flash, stamp, band, cols, panel, topTable } = require('../views/layout');
const staff = require('../lib/staff');
const channels = require('../lib/channels');
const whatsapp = require('../lib/whatsapp');
const pages = require('../lib/botpages');

const router = express.Router();
router.use(staff.requireStaff);

function statusBadge(row) {
  if (row.kind === 'web') return badge('مربوطة', 'ok');
  if (!row.live) return badge('قريبًا', 'muted');
  if (row.connected) return badge('مربوطة', 'ok');
  if (row.hasToken && row.phone_number_id) return badge('محفوظة، ما اتأكدنا', 'gold');
  return badge('غير مربوطة', 'muted');
}

function whatsappCard(db, scope, row, req) {
  const webhookUrl = req.protocol + '://' + req.get('host') + '/webhook/whatsapp';
  const check = row.checked_at
    ? `<p class="muted">آخر فحص: <span class="mono">${e(stamp(row.checked_at))}</span>${
      row.display_name ? ' · ' + e(row.display_name) : ''
    }${row.display_phone ? ' · <span class="mono">' + e(row.display_phone) + '</span>' : ''}${
      row.quality ? ' · الجودة: ' + e(row.quality) : ''
    }</p>`
    : '<p class="muted">ما فحصنا الاتصال بعد.</p>';

  return card({
    title: 'واتساب أعمال (Cloud API)',
    desc: 'تحط بيانات التطبيق من Meta، وتضغط «افحص الاتصال» — الفحص يروح لـMeta فعليًا ويرجع بالنتيجة.',
    actions: statusBadge(row),
    body: `<form method="post" action="${e(pages.link('/channels/whatsapp', scope))}">
      <div class="form-grid">
        ${field('Phone number ID', input('phone_number_id', row.phone_number_id || '', { placeholder: '123456789012345' }))}
        ${field('WABA ID', input('waba_id', row.waba_id || '', { placeholder: '987654321098765' }))}
        ${field('Verify token (تختاره أنت)', input('verify_token', row.verify_token || '', { placeholder: 'bot-studio-verify' }))}
        ${field('التوكن الدائم', input('access_token', '', { type: 'password', placeholder: row.hasToken ? 'محفوظ — اتركه فاضي عشان يبقى' : 'EAAG...' }), 'ينحفظ مشفّر، وما ينعرض مرة ثانية.')}
        ${field('App secret (اختياري)', input('app_secret', '', { type: 'password', placeholder: row.hasSecret ? 'محفوظ — اتركه فاضي عشان يبقى' : 'لتحقق توقيع الويب هوك' }))}
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn" type="submit">حفظ الإعدادات</button>
      </div>
    </form>
    <div class="btn-row" style="margin-top:10px">
      <form method="post" action="${e(pages.link('/channels/whatsapp/check', scope))}">
        <button class="btn btn-sm" type="submit">افحص الاتصال</button>
      </form>
      <form method="post" action="${e(pages.link('/channels/whatsapp/simulate', scope))}">
        <button class="btn btn-sm btn-ghost" type="submit">جرّب رسالة واردة (محاكي محلي)</button>
      </form>
      ${row.hasToken ? `<form method="post" action="${e(pages.link('/channels/whatsapp/reset', scope))}">
        <button class="btn btn-sm btn-danger" type="submit">حذف البيانات</button></form>` : ''}
    </div>
    ${check}
    <details class="panel" data-panel="webhook" style="margin-top:10px">
      <summary><span class="panel-title">رابط الويب هوك</span><span class="panel-sum">انسخه من جوة</span></summary>
      <div class="panel-body">
        <div class="mono">${e(webhookUrl)}</div>
        <p class="muted">حطه في Meta → WhatsApp → Configuration، وفعّل حقل messages. التحقق يستخدم نفس Verify token اللي فوق.</p>
      </div>
    </details>`,
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const list = channels.list(db, scope.businessId);
  const wa = list.find((row) => row.kind === 'whatsapp');
  const events = channels.events(db, scope.businessId, 8);

  const linked = list.filter((row) => row.connected).length;

  const otherCards = list.filter((row) => row.kind !== 'whatsapp').map((row) => `<div class="bot-channel">
    <div><strong>${e(row.label)}</strong><div class="muted">${e(row.note)}</div></div>
    <div class="btn-row">${statusBadge(row)}</div>
  </div>`).join('');

  const eventList = events.map((row) => `<tr>
    <td class="mono">${e(stamp(row.created_at))}</td>
    <td>${e(row.kind)}</td>
    <td>${e(row.detail || '')}</td>
  </tr>`);

  res.send(shell({
    title: 'القنوات',
    subtitle: scope.business ? scope.business.name : '',
    active: 'channels',
    nav: pages.nav(scope, 'channels'),
    userName: scope.name,
    body: `${flash(req)}
    ${pages.switcher(scope, '/channels')}
    ${band([
      { label: 'واتساب', value: wa && wa.connected ? 'مربوطة' : (wa && wa.hasToken ? 'محفوظة' : 'غير مربوطة') },
      { label: 'قنوات مربوطة', value: String(linked) + ' من ' + String(list.length) },
      { label: 'آخر فحص', value: wa && wa.checked_at ? stamp(wa.checked_at) : '—' },
      { label: 'أحداث مسجلة', value: String(events.length) },
    ])}
    ${cols(
      `${whatsappCard(db, scope, wa, req)}`,
      `${card({
        title: 'بقية القنوات',
        desc: 'نفس السجل، ونفس البوت — الربط يجي في مرحلة جاية',
        body: otherCards,
      })}
      ${panel({
        key: 'events',
        title: 'آخر أحداث القناة',
        summary: events.length ? events.length + ' حدث · آخرها ' + stamp(events[0].created_at) : 'ما فيه أحداث بعد',
        body: table(['الوقت', 'القناة', 'الحدث'], eventList, 'ما فيه أحداث بعد. جرّب المحاكي أو افحص الاتصال.'),
      })}`
    )}`,
  }));
});

router.post('/whatsapp', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  channels.save(db, scope.businessId, 'whatsapp', req.body);
  channels.logEvent(db, scope.businessId, 'whatsapp', 'تم حفظ إعدادات القناة');
  res.redirect(pages.link('/channels', scope, { ok: 'تم حفظ الإعدادات (التوكن مشفّر).' }));
});

router.post('/whatsapp/check', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await whatsapp.check(row);
  if (result.ok) {
    channels.setCheck(db, scope.businessId, 'whatsapp', result);
    channels.logEvent(db, scope.businessId, 'whatsapp', 'فحص ناجح: ' + (result.name || '') + ' · ' + (result.quality || ''));
    return res.redirect(pages.link('/channels', scope, {
      ok: 'الاتصال شغال: ' + (result.name || 'بدون اسم') + (result.phone ? ' · ' + result.phone : '') + (result.quality ? ' · الجودة: ' + result.quality : ''),
    }));
  }
  channels.logEvent(db, scope.businessId, 'whatsapp', 'فحص فاشل: ' + (result.error || 'خطأ'));
  res.redirect(pages.link('/channels', scope, { err: 'فحص الاتصال فشل: ' + (result.error || 'خطأ غير معروف') }));
});

router.post('/whatsapp/simulate', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const phoneNumberId = (row && row.phone_number_id) || 'SIM-PHONE-ID';
  const from = '966500000123';
  const payload = whatsapp.simulatePayload(phoneNumberId, from, 'عميل تجريبي', 'السلام عليكم، أبغى أعرف أوقات الدوام');
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.SIM.OUT' }] }),
  });
  const result = await whatsapp.handleInbound(db, payload, { fetchImpl: fakeFetch });
  const first = result.handled[0] || {};
  channels.logEvent(db, scope.businessId, 'whatsapp', 'محاكي: رسالة واردة ورد البوت (' + (first.engine || 'rules') + ')');
  const ok = first.ok
    ? 'المحاكي نجح: البوت رد بـ' + (first.replies || []).length + ' رسالة، والمحادثة ظهرت في /inbox'
    : 'المحاكي ما قدر يكمّل: ' + (first.error || 'خطأ');
  res.redirect(pages.link('/channels', scope, first.ok ? { ok } : { err: ok }));
});

router.post('/whatsapp/reset', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  db.prepare("DELETE FROM channels WHERE business_id = ? AND kind = 'whatsapp'").run(scope.businessId);
  channels.logEvent(db, scope.businessId, 'whatsapp', 'تم حذف بيانات القناة');
  res.redirect(pages.link('/channels', scope, { ok: 'تم حذف بيانات واتساب.' }));
});

module.exports = router;
