'use strict';
// /api-keys — the clinic's own keys for the public API, and the three lines a
// developer needs to make the first call. A key is shown once, here, and never
// again: the database keeps only its hash.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, flash } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const keys = require('../lib/apikeys');
const webhooks = require('../lib/webhooks');
const { nowParts } = require('../lib/time');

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
  const rows = keys.list(db, scope.businessId);
  const hooks = webhooks.list(db, scope.businessId);
  const fresh = String(req.query.key || '');
  const freshSecret = String(req.query.hook || '');
  const biz = db.prepare('SELECT name, serial FROM businesses WHERE id = ?').get(scope.businessId);

  const table = rows.length ? `<table class="tbl"><thead><tr><th>الاسم</th><th>المفتاح</th><th>أُنشئ</th><th>آخر استخدام</th><th>الحالة</th><th></th></tr></thead><tbody>${rows.map((k) => `<tr>
      <td>${e(k.name)}</td>
      <td><span class="code" dir="ltr">${e(k.prefix)}…</span></td>
      <td>${e(String(k.created_at || '').slice(0, 10))}</td>
      <td>${e(k.last_used_at ? String(k.last_used_at).slice(0, 16) : 'ما استُخدم')}</td>
      <td>${k.revoked_at ? '<span class="chip dgr"><span class="d"></span>ملغي</span>' : '<span class="chip ok"><span class="d"></span>شغّال</span>'}</td>
      <td>${k.revoked_at ? '' : `<form method="post" action="/api-keys/${k.id}/revoke" onsubmit="return confirm('إلغاء المفتاح؟ أي برنامج بيستخدمه هيقف فوراً.')"><button class="btn btn-sm btn-ghost" type="submit">إلغاء</button></form>`}</td>
    </tr>`).join('')}</tbody></table>` : '<div class="empty"><b>ما فيه مفاتيح بعد</b><p>أنشئ مفتاحاً ليقرأ برنامجك خدمات العيادة وحجوزاتها.</p></div>';

  const freshCard = fresh ? `<section class="card">
      <div class="card-h"><h3>المفتاح الجديد</h3><span class="chip warn">يظهر مرة واحدة</span></div>
      <div class="card-b">
        <p>انسخه دلوقتي وحطه في برنامجك. لو ضاع، الغيه واعمل واحد جديد.</p>
        <div class="keyline"><code dir="ltr">${e(fresh)}</code></div>
      </div>
      <div class="card-f">ما بنخزنه: بعد ما تقفل الصفحة دي، المفتاح ما ينفعش يظهر تاني.</div>
    </section>` : '';


  const hookTable = hooks.length ? `<table class="tbl"><thead><tr><th>الرابط</th><th>الأحداث</th><th>آخر محاولة</th><th></th></tr></thead><tbody>${hooks.map((h) => `<tr>
      <td><span class="code" dir="ltr">${e(h.url)}</span></td>
      <td>${e(String(h.events || '').split(',').join(' · '))}</td>
      <td>${h.last_at ? e(String(h.last_at).slice(0, 16)) + ' · ' + e(String(h.last_status || (h.active ? '—' : 'موقوف'))) : (h.active ? 'ما اتنفذش' : 'موقوف')}</td>
      <td><form method="post" action="/api-keys/hooks/${h.id}/delete" onsubmit="return confirm('حذف الويب هوك؟')"><button class="btn btn-sm btn-ghost" type="submit">حذف</button></form></td>
    </tr>`).join('')}</tbody></table>` : '<div class="empty"><b>ما فيه ويب هوكس</b><p>أضف رابطاً ليوصلك كل حجز جديد أو إلغاء فور حدوثه.</p></div>';

  const hookSecret = freshSecret ? `<div class="keyline"><code dir="ltr">${e(freshSecret)}</code></div>
      <p class="muted">ده السر اللي بيتحسب بيه التوقيع. انسخه دلوقتي، وما بيتعرضش تاني.</p>` : '';

  const hooksCard = `<section class="card">
    <div class="card-h"><h3>الويب هوكس</h3><span class="sub">${e(String(hooks.filter((h) => h.active).length))} شغّال</span></div>
    <div class="fill-body">${hookTable}</div>
    ${hookSecret ? `<div class="card-b">${hookSecret}</div>` : ''}
    <div class="card-b">
      <form method="post" action="/api-keys/hooks" class="form-grid">
        <label>الرابط<input class="in" name="url" dir="ltr" required placeholder="https://example.com/hooks/bookings"></label>
        <label class="check"><input type="checkbox" name="events" value="booking.created" checked><span>حجز جديد</span></label>
        <label class="check"><input type="checkbox" name="events" value="booking.cancelled" checked><span>إلغاء</span></label>
        <div class="btn-row"><button class="btn" type="submit">أضف ويب هوك</button></div>
      </form>
    </div>
    <div class="card-f">كل طلب بيوصلك كـ POST فيه JSON، ومعه <span dir="ltr">X-BotStudio-Signature</span> و<span dir="ltr">X-BotStudio-Timestamp</span>. التوقيع = HMAC-SHA256 بالسر على <span dir="ltr">timestamp.body</span>، فتقدر تتأكد إن الطلب مننا وإنه مش مكرر.</div>
  </section>`;

  const base = `${req.protocol}://${req.get('host')}`;
  const docs = `<section class="card">
    <div class="card-h"><h3>الاستخدام</h3><span class="sub">ثلاثة أسطر تكفي</span></div>
    <div class="card-b">
      <p>كل طلب بيتبعت بـ<code>Authorization: Bearer &lt;المفتاح&gt;</code>، والبيانات اللي بترجع هي بيانات العيادة دي بس.</p>
      <pre class="codeblock" dir="ltr">curl -H "Authorization: Bearer bsk_..." ${e(base)}/api/v1/ping
curl -H "Authorization: Bearer bsk_..." "${e(base)}/api/v1/bookings?from=${e(nowParts(biz.timezone || 'Asia/Riyadh').date)}"
curl -X POST -H "Authorization: Bearer bsk_..." -H "Content-Type: application/json" \\
  -d '{"doctor_id":1,"service_id":1,"date":"2026-12-20","time":"10:00","patient_name":"محمد","patient_phone":"0551234567"}' \\
  ${e(base)}/api/v1/bookings</pre>
      <div class="kvl"><span>GET /api/v1/ping</span><b>العيادة والتاريخ والوقت والعملة</b></div>
      <div class="kvl"><span>GET /api/v1/services</span><b>الخدمات وأسعارها ومدتها</b></div>
      <div class="kvl"><span>GET /api/v1/doctors</span><b>الأطباء</b></div>
      <div class="kvl"><span>GET /api/v1/bookings</span><b>الحجوزات بين تاريخين (حد ٥٠٠)</b></div>
      <div class="kvl"><span>POST /api/v1/bookings</span><b>حجز جديد (409 لو الوقت محجوز)</b></div>
    </div>
  </section>`;

  res.send(shell({
    title: 'المفتاح البرمجي',
    subtitle: `${biz.name} · API عام وويب هوكس`,
    active: 'apikeys',
    lang: require('../lib/i18n').langOf(req),
    nav: scope.isAdmin ? ownerNav('apikeys') : staff.staffNav(scope, 'apikeys'),
    userName: scope.isAdmin ? 'مالك المنصة' : (scope.name || ''),
    roleLabel: pages.railRole(scope),
    owner: Boolean(scope.isAdmin),
    body: `${flash(req)}${freshCard}
      <section class="card">
        <div class="card-h"><h3>المفاتيح</h3><span class="sub">${e(String(rows.filter((k) => !k.revoked_at).length))} شغّالة</span></div>
        <div class="fill-body">${table}</div>
        <div class="card-b">
          <form method="post" action="/api-keys" class="form-grid">
            <label>اسم المفتاح<input class="in" name="name" maxlength="60" placeholder="تكامل المواعيد"></label>
            <div class="btn-row"><button class="btn" type="submit">أنشئ مفتاح</button></div>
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
  keys.revoke(v.db, v.scope.businessId, req.params.id);
  res.redirect('/api-keys?ok=' + encodeURIComponent('تم إلغاء المفتاح.'));
});

router.post('/hooks', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  const events = [].concat(req.body.events || []);
  const out = webhooks.add(v.db, v.scope.businessId, { url: req.body.url, events });
  if (!out.ok) return res.redirect('/api-keys?err=' + encodeURIComponent('الرابط لازم يبدأ بـ https:// أو http://'));
  return res.redirect('/api-keys?hook=' + encodeURIComponent(out.secret));
});

router.post('/hooks/:id/delete', (req, res) => {
  const v = view(req);
  if (v.redirect) return res.redirect(v.redirect);
  webhooks.remove(v.db, v.scope.businessId, req.params.id);
  res.redirect('/api-keys?ok=' + encodeURIComponent('تم حذف الويب هوك.'));
});

module.exports = router;
