'use strict';
// /api-keys — the clinic's own keys for the public API, and the three lines a
// developer needs to make the first call. A key is shown once, here, and never
// again: the database keeps only its hash.
//
// The screen is written once, in the language the person is reading: every
// sentence carries its English twin beside it.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, flash } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const keys = require('../lib/apikeys');
const webhooks = require('../lib/webhooks');
const { nowParts } = require('../lib/time');
const i18n = require('../lib/i18n');

const router = express.Router();

function view(req) {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  if (!scope) return { redirect: '/inbox/login' };
  if (!scope.businessId) return { redirect: '/admin' };
  return { db, scope };
}

router.get('/', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  const { db, scope } = v;
  const lang = i18n.langOf(req);
  const L = (ar, en) => (lang === 'en' ? en : ar);
  // A stamp reads in the page's language; a name reads as the clinic wrote it.
  const stamp = (value, withTime) => {
    const text = String(value || '');
    if (!text) return '';
    if (lang !== 'en') return withTime ? text.slice(0, 16) : text.slice(0, 10);
    const day = i18n.dateEn(text.slice(0, 10), false);
    return withTime ? day + ' · ' + i18n.timeEn(text.slice(11, 16)) : day;
  };

  const rows = keys.list(db, scope.businessId);
  const hooks = webhooks.list(db, scope.businessId);
  const fresh = String(req.query.key || '');
  const freshSecret = String(req.query.hook || '');
  const biz = db.prepare('SELECT name, serial FROM businesses WHERE id = ?').get(scope.businessId);

  const table = rows.length ? `<table class="tbl"><thead><tr><th>${e(L('الاسم', 'Name'))}</th><th>${e(L('المفتاح', 'Key'))}</th><th>${e(L('أُنشئ', 'Created'))}</th><th>${e(L('آخر استخدام', 'Last used'))}</th><th>${e(L('الحالة', 'Status'))}</th><th></th></tr></thead><tbody>${rows.map((k) => `<tr>
      <td>${e(k.name)}</td>
      <td><span class="code" dir="ltr">${e(k.prefix)}…</span></td>
      <td>${e(stamp(k.created_at, false))}</td>
      <td>${e(k.last_used_at ? stamp(k.last_used_at, true) : L('ما استُخدم', 'Never used'))}</td>
      <td>${k.revoked_at ? `<span class="chip dgr"><span class="d"></span>${e(L('ملغي', 'Revoked'))}</span>` : `<span class="chip ok"><span class="d"></span>${e(L('شغّال', 'Active'))}</span>`}</td>
      <td>${k.revoked_at ? '' : `<form method="post" action="/api-keys/${k.id}/revoke" onsubmit="return confirm('${e(L('إلغاء المفتاح؟ أي برنامج بيستخدمه هيقف فوراً.', 'Revoke this key? Any program using it stops at once.'))}')"><button class="btn btn-sm btn-ghost" type="submit">${e(L('إلغاء', 'Revoke'))}</button></form>`}</td>
    </tr>`).join('')}</tbody></table>` : `<div class="empty"><b>${e(L('ما فيه مفاتيح بعد', 'No keys yet'))}</b><p>${e(L('أنشئ مفتاحاً ليقرأ برنامجك خدمات العيادة وحجوزاتها.', 'Create a key so your program can read this clinic\'s services and bookings.'))}</p></div>`;

  const freshCard = fresh ? `<section class="card">
      <div class="card-h"><h3>${e(L('المفتاح الجديد', 'The new key'))}</h3><span class="chip warn">${e(L('يظهر مرة واحدة', 'Shown once'))}</span></div>
      <div class="card-b">
        <p>${e(L('انسخه دلوقتي وحطه في برنامجك. لو ضاع، الغيه واعمل واحد جديد.', 'Copy it now and put it in your program. If it is lost, revoke it and make a new one.'))}</p>
        <div class="keyline"><code dir="ltr">${e(fresh)}</code></div>
      </div>
      <div class="card-f">${e(L('ما بنخزنه: بعد ما تقفل الصفحة دي، المفتاح ما ينفعش يظهر تاني.', 'We do not keep it: once you leave this page, the key cannot be shown again.'))}</div>
    </section>` : '';

  const hookTable = hooks.length ? `<table class="tbl"><thead><tr><th>${e(L('الرابط', 'URL'))}</th><th>${e(L('الأحداث', 'Events'))}</th><th>${e(L('آخر محاولة', 'Last attempt'))}</th><th></th></tr></thead><tbody>${hooks.map((h) => `<tr>
      <td><span class="code" dir="ltr">${e(h.url)}</span></td>
      <td>${e(String(h.events || '').split(',').join(' · '))}</td>
      <td>${h.last_at ? e(stamp(h.last_at, true)) + ' · ' + e(String(h.last_status || (h.active ? '—' : L('موقوف', 'Paused')))) : e(h.active ? L('ما اتنفذش', 'Not called yet') : L('موقوف', 'Paused'))}</td>
      <td><form method="post" action="/api-keys/hooks/${h.id}/delete" onsubmit="return confirm('${e(L('حذف الويب هوك؟', 'Delete this webhook?'))}')"><button class="btn btn-sm btn-ghost" type="submit">${e(L('حذف', 'Delete'))}</button></form></td>
    </tr>`).join('')}</tbody></table>` : `<div class="empty"><b>${e(L('ما فيه ويب هوكس', 'No webhooks yet'))}</b><p>${e(L('أضف رابطاً ليوصلك كل حجز جديد أو إلغاء فور حدوثه.', 'Add a URL and every new booking or cancellation reaches you as it happens.'))}</p></div>`;

  const hookSecret = freshSecret ? `<div class="keyline"><code dir="ltr">${e(freshSecret)}</code></div>
      <p class="muted">${e(L('ده السر اللي بيتحسب بيه التوقيع. انسخه دلوقتي، وما بيتعرضش تاني.', 'This is the secret the signature is computed with. Copy it now; it is not shown again.'))}</p>` : '';

  const hooksCard = `<section class="card">
    <div class="card-h"><h3>${e(L('الويب هوكس', 'Webhooks'))}</h3><span class="sub">${e(L(String(hooks.filter((h) => h.active).length) + ' شغّال', String(hooks.filter((h) => h.active).length) + ' active'))}</span></div>
    <div class="fill-body">${hookTable}</div>
    ${hookSecret ? `<div class="card-b">${hookSecret}</div>` : ''}
    <div class="card-b">
      <form method="post" action="/api-keys/hooks" class="form-grid">
        <label>${e(L('الرابط', 'URL'))}<input class="in" name="url" dir="ltr" required placeholder="https://example.com/hooks/bookings"></label>
        <label class="check"><input type="checkbox" name="events" value="booking.created" checked><span>${e(L('حجز جديد', 'New booking'))}</span></label>
        <label class="check"><input type="checkbox" name="events" value="booking.cancelled" checked><span>${e(L('إلغاء', 'Cancellation'))}</span></label>
        <div class="btn-row"><button class="btn" type="submit">${e(L('أضف ويب هوك', 'Add webhook'))}</button></div>
      </form>
    </div>
    <div class="card-f">${L('كل طلب بيوصلك كـ POST فيه JSON، ومعه <span dir="ltr">X-BotStudio-Signature</span> و<span dir="ltr">X-BotStudio-Timestamp</span>. التوقيع = HMAC-SHA256 بالسر على <span dir="ltr">timestamp.body</span>، فتقدر تتأكد إن الطلب مننا وإنه مش مكرر.',
      'Each request reaches you as a POST with JSON, carrying <span dir="ltr">X-BotStudio-Signature</span> and <span dir="ltr">X-BotStudio-Timestamp</span>. The signature is HMAC-SHA256 of <span dir="ltr">timestamp.body</span> with the secret, so you can tell the request is ours and that it is not a replay.')}</div>
  </section>`;

  const base = `${req.protocol}://${req.get('host')}`;
  const docs = `<section class="card">
    <div class="card-h"><h3>${e(L('الاستخدام', 'Usage'))}</h3><span class="sub">${e(L('ثلاثة أسطر تكفي', 'Three lines are enough'))}</span></div>
    <div class="card-b">
      <p>${L('كل طلب بيتبعت بـ<code>Authorization: Bearer &lt;المفتاح&gt;</code>، والبيانات اللي بترجع هي بيانات العيادة دي بس.',
        'Every request carries <code>Authorization: Bearer &lt;key&gt;</code>, and the data that comes back belongs to this clinic only.')}</p>
      <div class="codeblock-wrap"><pre class="codeblock" dir="ltr">curl -H "Authorization: Bearer bsk_..." ${e(base)}/api/v1/ping
curl -H "Authorization: Bearer bsk_..." "${e(base)}/api/v1/bookings?from=${e(nowParts(biz.timezone || 'Asia/Riyadh').date)}"
curl -X POST -H "Authorization: Bearer bsk_..." -H "Content-Type: application/json" \\
  -d '{"doctor_id":1,"service_id":1,"date":"2026-12-20","time":"10:00","patient_name":"محمد","patient_phone":"0551234567"}' \\
  ${e(base)}/api/v1/bookings</pre></div>
      <div class="kvl"><span>GET /api/v1/ping</span><b>${e(L('العيادة والتاريخ والوقت والعملة', 'The clinic, the date, the time and the currency'))}</b></div>
      <div class="kvl"><span>GET /api/v1/services</span><b>${e(L('الخدمات وأسعارها ومدتها', 'Services with their prices and lengths'))}</b></div>
      <div class="kvl"><span>GET /api/v1/doctors</span><b>${e(L('الأطباء', 'Doctors'))}</b></div>
      <div class="kvl"><span>GET /api/v1/bookings</span><b>${e(L('الحجوزات بين تاريخين (حد 500)', 'Bookings between two dates (limit 500)'))}</b></div>
      <div class="kvl"><span>POST /api/v1/bookings</span><b>${e(L('حجز جديد (409 لو الوقت محجوز)', 'A new booking (409 if the slot is taken)'))}</b></div>
    </div>
  </section>`;

  res.send(shell({
    title: L('المفتاح البرمجي', 'API key'),
    subtitle: `${biz.name} · ${L('API عام وويب هوكس', 'Public API and webhooks')}`,
    active: 'apikeys',
    lang,
    nav: scope.isAdmin ? ownerNav('apikeys') : staff.staffNav(scope, 'apikeys'),
    userName: scope.isAdmin ? 'مالك المنصة' : (scope.name || ''),
    roleLabel: pages.railRole(scope),
    owner: Boolean(scope.isAdmin),
    body: `${flash(req)}${freshCard}
      <section class="card">
        <div class="card-h"><h3>${e(L('المفاتيح', 'Keys'))}</h3><span class="sub">${e(L(String(rows.filter((k) => !k.revoked_at).length) + ' شغّالة', String(rows.filter((k) => !k.revoked_at).length) + ' active'))}</span></div>
        <div class="fill-body">${table}</div>
        <div class="card-b">
          <form method="post" action="/api-keys" class="form-grid">
            <label>${e(L('اسم المفتاح', 'Key name'))}<input class="in" name="name" maxlength="60" placeholder="${e(L('تكامل المواعيد', 'Calendar integration'))}"></label>
            <div class="btn-row"><button class="btn" type="submit">${e(L('أنشئ مفتاح', 'Create key'))}</button></div>
          </form>
        </div>
      </section>
      ${hooksCard}
      ${docs}`,
  }));
});

router.post('/', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  const out = keys.make(v.db, v.scope.businessId, req.body.name);
  res.redirect('/api-keys?key=' + encodeURIComponent(out.key));
});

router.post('/:id/revoke', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  const lang = i18n.langOf(req);
  keys.revoke(v.db, v.scope.businessId, req.params.id);
  const note = lang === 'en' ? 'The key is revoked.' : 'تم إلغاء المفتاح.';
  res.redirect('/api-keys?ok=' + encodeURIComponent(note));
});

router.post('/hooks', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  const lang = i18n.langOf(req);
  const events = [].concat(req.body.events || []);
  const out = webhooks.add(v.db, v.scope.businessId, { url: req.body.url, events });
  if (!out.ok) {
    const note = lang === 'en' ? 'The URL has to start with https:// or http://' : 'الرابط لازم يبدأ بـ https:// أو http://';
    return res.redirect('/api-keys?err=' + encodeURIComponent(note));
  }
  return res.redirect('/api-keys?hook=' + encodeURIComponent(out.secret));
});

router.post('/hooks/:id/delete', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  const lang = i18n.langOf(req);
  webhooks.remove(v.db, v.scope.businessId, req.params.id);
  const note = lang === 'en' ? 'The webhook is deleted.' : 'تم حذف الويب هوك.';
  res.redirect('/api-keys?ok=' + encodeURIComponent(note));
});

module.exports = router;
