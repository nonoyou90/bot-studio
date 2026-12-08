'use strict';
// Opening an account, from either side of the door.
//
// Two callers use this and nothing else may create a clinic: /activate (the
// clinic redeems a serial the owner handed it) and /signup (the clinic signs
// itself up from the website, with no serial and no card). Both end in the same
// shape: a business with its own serial, a trial subscription, a closed
// WhatsApp channel, the owner as a contact so the number can sign in, and a
// full week of opening hours.
//
// The serial is the login key. A self-signed clinic gets one minted for it, so
// it signs in the same way a redeemed clinic does, and the owner can still see
// and revoke it from /serials.

const crypto = require('crypto');
const plans = require('./plans');
const { digits } = require('./crm');
const { addDays, nowParts } = require('./time');

const CITIES = ['الرياض', 'جدة', 'الدمام', 'الخبر', 'مكة', 'المدينة', 'أبها', 'تبوك', 'بريدة', 'الطائف'];
const VERTICALS = [
  { value: 'clinic', label: 'عيادة أسنان' },
  { value: 'derma', label: 'جلدية' },
  { value: 'beauty', label: 'تجميل' },
  { value: 'physio', label: 'علاج طبيعي' },
  { value: 'general', label: 'عيادة عامة' },
];

// BS-XXXXXX, digits only after the prefix so it can be read over the phone.
function makeSerial(db) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = 'BS-' + String(crypto.randomInt(100000, 999999));
    if (!db.prepare('SELECT 1 FROM serials WHERE serial = ?').get(value)
      && !db.prepare('SELECT 1 FROM businesses WHERE serial = ?').get(value)) {
      return value;
    }
  }
  throw new Error('تعذّر توليد سيريال غير مستخدم.');
}

function slugFor(db, name, serial) {
  const base = String(serial || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const fromName = String(name || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  const candidate = fromName && !db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(fromName) ? fromName : base;
  let slug = candidate || base;
  let n = 2;
  while (db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(slug)) slug = candidate + '-' + n++;
  return slug;
}

// One number, one clinic: the number is how the clinic signs in and how the bot
// answers, so a second account on the same number would be a collision.
function clinicOnNumber(db, phone) {
  const want = digits(phone);
  if (!want) return null;
  const rows = db.prepare('SELECT id, name, phone, whatsapp FROM businesses').all();
  return rows.find((row) => digits(row.whatsapp || '') === want || digits(row.phone || '') === want) || null;
}

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function provision(db, opts) {
  const o = opts || {};
  const name = String(o.name || '').trim().slice(0, 120);
  const phone = String(o.phone || '').trim().slice(0, 20);
  const email = String(o.email || '').trim();
  const owner = String(o.owner || '').trim().slice(0, 80) || name;
  const city = String(o.city || '').trim() || null;
  const vertical = VERTICALS.some((v) => v.value === o.vertical) ? o.vertical : 'clinic';
  const serialIn = String(o.serial || '').trim().toUpperCase();
  const password = String(o.password || '');
  if (password) {
    const weak = require('./password').weak(password, { phone, serial: serialIn });
    if (weak) throw fail('password', weak);
  }
  const source = o.source === 'activate' ? 'activate' : 'signup';
  const today = nowParts('Asia/Riyadh').date;

  if (!name) throw fail('name', 'اسم العيادة مطلوب.');
  if (digits(phone).length < 9) throw fail('phone', 'رقم واتساب العيادة غير صالح.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw fail('email', 'البريد الإلكتروني غير صالح.');
  if (clinicOnNumber(db, phone)) throw fail('phone_taken', 'هذا الرقم مسجل لعيادة موجودة.');

  const create = db.transaction(() => {
    let serial = serialIn;
    let planKey = 'starter';
    if (serial) {
      // Re-read inside the transaction: two requests racing on one serial must
      // not both create an account.
      const fresh = db.prepare('SELECT * FROM serials WHERE serial = ?').get(serial);
      if (!fresh) throw fail('missing', 'ما فيه سيريال بهذا الرقم.');
      if (fresh.status === 'redeemed') throw fail('used', 'هذا السيريال مستخدم بالفعل.');
      if (fresh.status !== 'unused') throw fail('revoked', 'هذا السيريال ملغى.');
      planKey = fresh.plan_key || 'starter';
    } else {
      serial = makeSerial(db);
      db.prepare("INSERT INTO serials (serial, plan_key, note, status, created_by) VALUES (?, 'starter', ?, 'unused', 'self-signup')")
        .run(serial, 'تسجيل ذاتي من الموقع');
    }

    const plan = plans.PLAN_MAP[planKey] || plans.PLANS[0];
    const slug = slugFor(db, name, serial);
    const info = db.prepare(
      `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting, vertical, password_required)
       VALUES (?, ?, ?, NULL, ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة', ?, ?, ?)`
    ).run(name, slug, city, phone, phone, serial, 'أهلاً بك في ' + name + '، كيف نقدر نخدمك؟', vertical, password ? 1 : 0);
    const businessId = info.lastInsertRowid;

    const trialEndsAt = addDays(today, plans.TRIAL_DAYS || 14);
    db.prepare("INSERT INTO subscriptions (business_id, plan_key, status, trial_ends_at) VALUES (?, ?, 'trial', ?)")
      .run(businessId, plan.key, trialEndsAt);
    db.prepare("INSERT INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', 'off')").run(businessId);
    const contact = db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role, password_hash, password_set_at) VALUES (?, ?, ?, 'owner', ?, ?)")
      .run(businessId, owner, phone, password ? require('./password').hash(password) : null, password ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null);
    for (let weekday = 0; weekday < 7; weekday++) {
      db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)')
        .run(businessId, weekday, weekday === 5 ? 0 : 1, '09:00', weekday === 4 ? '18:00' : '21:00');
    }
    db.prepare("UPDATE serials SET status = 'redeemed', business_id = ?, contact_name = ?, contact_phone = ?, contact_email = ?, city = ?, redeemed_at = datetime('now') WHERE serial = ?")
      .run(businessId, owner, phone, email, city, serial);
    db.prepare('INSERT INTO channel_events (business_id, kind, detail) VALUES (?, ?, ?)')
      .run(businessId, source === 'signup' ? 'signup' : 'activate', source === 'signup' ? 'self signup from the website' : 'redeemed serial ' + serial);

    return { businessId, staffId: contact.lastInsertRowid, name, serial, planKey: plan.key, trialEndsAt, source };
  });

  return create();
}

module.exports = { CITIES, VERTICALS, makeSerial, provision, clinicOnNumber };
