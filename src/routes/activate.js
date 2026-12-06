'use strict';
// /activate — the clinic's side of the serial. It is public on purpose: the
// clinic has no account yet. One valid, unused serial plus the clinic's own
// WhatsApp number creates the account, and the clinic is signed in to it.
//
// What the redemption writes: the business (named, serialed, timezone, phone),
// its subscription on the serial's plan, its owner contact, its closed WhatsApp
// channel, and a full week of opening hours. The serial row is marked redeemed
// with the same transaction, so it can never create a second account.

const express = require('express');
const { getDb } = require('../store');
const { e, authShell, field, input, select, flash } = require('../views/layout');
const security = require('../lib/security');
const plans = require('../lib/plans');
const { digits } = require('../lib/crm');
const { addDays, nowParts } = require('../lib/time');

const router = express.Router();

const CITIES = ['الرياض', 'جدة', 'الدمام', 'الخبر', 'مكة', 'المدينة', 'أبها', 'تبوك', 'بريدة', 'الطائف'];
const VERTICALS = [
  { value: 'clinic', label: 'عيادة أسنان' },
  { value: 'derma', label: 'جلدية' },
  { value: 'beauty', label: 'تجميل' },
  { value: 'physio', label: 'علاج طبيعي' },
  { value: 'general', label: 'عيادة عامة' },
];

function slugFor(db, name, serial) {
  const base = String(serial || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const fromName = String(name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  const candidate = fromName && !db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(fromName) ? fromName : base;
  let slug = candidate || base;
  let n = 2;
  while (db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(slug)) slug = candidate + '-' + n++;
  return slug;
}

function page(body, title, subtitle) {
  return authShell({ title, subtitle, body });
}

router.get('/', (req, res) => {
  const db = getDb();
  const serial = String(req.query.serial || '').trim().toUpperCase();
  const row = serial ? db.prepare('SELECT * FROM serials WHERE serial = ?').get(serial) : null;
  const usable = row && row.status === 'unused';

  res.send(page(`${flash(req)}
    <form class="auth-form" method="post" action="/activate">
      <label class="field"><span class="field-label">كود التفعيل</span>
        <input class="input input-code" name="serial" value="${e(serial)}" placeholder="BS-123456" required autocomplete="off" dir="ltr"></label>
      ${serial && !usable ? `<div class="banner ${row ? 'warn' : 'err'}" style="margin-bottom:10px"><span>!</span><div>${row ? 'هذا السيريال مستخدم أو ملغى. تواصل مع فريق بوت ستوديو.' : 'ما فيه سيريال بهذا الرقم.'}</div></div>` : ''}
      <label class="field"><span class="field-label">اسم العيادة</span>
        <input class="input" name="name" value="${e(req.query.name || '')}" placeholder="عيادة سمايل لطب الأسنان" required></label>
      <label class="field"><span class="field-label">رقم واتساب العيادة</span>
        <input class="input input-ltr" name="phone" placeholder="+966 55 612 3480" required inputmode="tel" dir="ltr">
        <span class="field-hint">هذا الرقم هو مفتاح دخول العيادة بعد التفعيل، فيجب أن يكون رقمها الفعلي.</span></label>
      <label class="field"><span class="field-label">البريد الإلكتروني</span>
        <input class="input input-ltr" name="email" type="email" placeholder="rima@smile-clinic.sa" required dir="ltr"></label>
      <div class="form-grid">
        <label class="field"><span class="field-label">المدينة</span>
          <select class="input" name="city">${CITIES.map((city) => `<option value="${e(city)}">${e(city)}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">التخصص</span>
          <select class="input" name="vertical">${VERTICALS.map((v) => `<option value="${e(v.value)}">${e(v.label)}</option>`).join('')}</select></label>
      </div>
      <button class="btn btn-primary" type="submit" style="width:100%;margin-top:6px">تفعيل الحساب</button>
      <div class="hint-box" style="margin-top:12px">الكود يُستخدم مرة واحدة ويرتبط برقم واتساب العيادة. بعد التفعيل تدخل بالرقم التسلسلي وهذا الرقم.</div>
    </form>`, 'فعّل حساب عيادتك', 'أدخل كود التفعيل الذي أرسله لك فريق بوت ستوديو، ثم رقم واتساب العيادة.'));
});

const redeemLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 20 });

router.post('/', redeemLimit, (req, res) => {
  const db = getDb();
  const serial = String(req.body.serial || '').trim().toUpperCase();
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const email = String(req.body.email || '').trim();
  const city = String(req.body.city || '').trim() || null;
  const vertical = VERTICALS.some((v) => v.value === req.body.vertical) ? req.body.vertical : 'clinic';

  const fail = (message) => res.redirect('/activate?serial=' + encodeURIComponent(serial) + '&err=' + encodeURIComponent(message));

  const row = db.prepare('SELECT * FROM serials WHERE serial = ?').get(serial);
  if (!row) return fail('ما فيه سيريال بهذا الرقم. تحقق من الكود.');
  if (row.status === 'redeemed') return fail('هذا السيريال مستخدم بالفعل. تواصل معنا لاستعادة الوصول.');
  if (row.status !== 'unused') return fail('هذا السيريال ملغى. تواصل معنا.');
  if (!name) return fail('اسم العيادة مطلوب.');
  const phoneDigits = digits(phone);
  if (phoneDigits.length < 9) return fail('رقم واتساب العيادة غير صالح.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('البريد الإلكتروني غير صالح.');

  const today = nowParts('Asia/Riyadh').date;
  const plan = plans.PLAN_MAP[row.plan_key] || plans.PLANS[0];

  const create = db.transaction(() => {
    // Re-read inside the transaction: two requests racing on one serial must
    // not both create an account.
    const fresh = db.prepare('SELECT * FROM serials WHERE serial = ?').get(serial);
    if (!fresh || fresh.status !== 'unused') throw new Error('used');

    const slug = slugFor(db, name, serial);
    const info = db.prepare(
      `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting, vertical)
       VALUES (?, ?, ?, NULL, ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة', ?, ?)`
    ).run(name, slug, city, phone, phone, serial, 'أهلاً بك في ' + name + '، كيف نقدر نخدمك؟', vertical);
    const businessId = info.lastInsertRowid;

    db.prepare("INSERT INTO subscriptions (business_id, plan_key, status, trial_ends_at) VALUES (?, ?, 'trial', ?)")
      .run(businessId, plan.key, addDays(today, plans.TRIAL_DAYS || 14));
    db.prepare("INSERT INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', 'off')").run(businessId);
    const contact = db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, 'owner')")
      .run(businessId, name, phone);
    for (let weekday = 0; weekday < 7; weekday++) {
      db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)')
        .run(businessId, weekday, weekday === 5 ? 0 : 1, '09:00', weekday === 4 ? '18:00' : '21:00');
    }
    db.prepare("UPDATE serials SET status = 'redeemed', business_id = ?, contact_name = ?, contact_phone = ?, contact_email = ?, city = ?, redeemed_at = datetime('now') WHERE serial = ?")
      .run(businessId, name, phone, email, city, serial);
    db.prepare("INSERT INTO channel_events (business_id, kind, detail) VALUES (?, 'activate', ?)")
      .run(businessId, 'redeemed serial ' + serial);

    return { businessId, staffId: contact.lastInsertRowid };
  });

  let result;
  try {
    result = create();
  } catch (err) {
    return fail(err.message === 'used' ? 'هذا السيريال استُخدم للتو. تواصل معنا.' : 'تعذّر إنشاء الحساب: ' + err.message);
  }

  req.session.staffBusinessId = result.businessId;
  req.session.staffName = name;
  req.session.staffId = result.staffId;
  req.session.staffOwner = true;
  res.redirect('/dashboard?ok=' + encodeURIComponent('تم تفعيل حساب ' + name + '. الخطوة التالية: اربط واتساب وراجع الساعات والخدمات.'));
});

module.exports = router;
