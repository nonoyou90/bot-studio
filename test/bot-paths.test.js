'use strict';
// What the walk of the other conversational paths found. Each test is a sentence
// a patient actually writes, and the harm it used to cause.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const booking = require('../src/lib/booking');
const { addDays, nowParts, AR_WEEKDAYS } = require('../src/lib/time');

const PHONE = '966551119999';

function fixture(opts) {
  const o = opts || {};
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة المسارات', 'paths', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-930001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف وتلميع', 350, 30).lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تبييض الأسنان', 900, 60);
  const doc = db.prepare('INSERT INTO doctors (business_id, name, active) VALUES (?, ?, 1)')
    .run(biz, 'د. ريم العتيبي').lastInsertRowid;
  // A second doctor, so the doctor step is actually asked.
  db.prepare('INSERT INTO doctors (business_id, name, active) VALUES (?, ?, 1)').run(biz, 'د. سارة القحطاني');
  const h = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) h.run(doc, wd, '09:00', '17:00');
  for (let wd = 0; wd < 7; wd += 1) {
    db.prepare("INSERT OR REPLACE INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, '09:00', '17:00')").run(biz, wd);
  }
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(biz, 'أم عبدالله', '966501234567');
  const sessionId = bot.createSession(db, biz);
  db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(PHONE, sessionId);
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doc, serviceId: svc, patientName: 'منى', patientPhone: PHONE,
    date: addDays(nowParts('Asia/Riyadh').date, o.daysAhead || 3), time: '11:00',
  });
  return { db, biz, sessionId, bookingId: made.booking.id };
}

function say(f, text) {
  const res = bot.handleMessage(f.db, f.sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return res.replies.join('\n');
}

function status(f) {
  return f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(f.bookingId).status;
}

test('«ما أبغى ألغي موعدي» ما تلغي الموعد', () => {
  const f = fixture();
  const reply = say(f, 'ما أبغى ألغي موعدي');
  assert.match(reply, /ما ألغيت موعدك/);
  assert.strictEqual(status(f), 'confirmed', 'الموعد انلغى وهو ما طلب يلغيه');
});

test('«لا تلغون موعدي» ما تلغي الموعد وما تبدأ حجز جديد', () => {
  const f = fixture();
  const reply = say(f, 'لا تلغون موعدي');
  assert.match(reply, /ما ألغيت موعدك/);
  assert.strictEqual(status(f), 'confirmed');
  assert.ok(!/أي خدمة تبغى/.test(reply), 'بدأ حجز جديد: ' + reply);
});

test('الطلب الصريح يسأل أول، ويلغي بعد «نعم» بس', () => {
  const a = fixture();
  const ask = say(a, 'أبغى ألغي موعدي');
  assert.match(ask, /تبغى تلغي موعدك/);
  assert.strictEqual(status(a), 'confirmed', 'انلغى قبل ما يأكد');
  assert.match(say(a, 'نعم'), /تم إلغاء موعدك/);
  assert.strictEqual(status(a), 'cancelled');
  // «لا» يحفظ الموعد
  const b = fixture();
  say(b, 'أبغى ألغي موعدي');
  assert.match(say(b, 'لا'), /ما ألغيت شي/);
  assert.strictEqual(status(b), 'confirmed');
  // و«ما أقدر أجي» يوصل لنفس السؤال، مش لإلغاء صامت
  const c = fixture();
  assert.match(say(c, 'ما أقدر أجي اليوم'), /تبغى تلغي موعدك/);
  assert.strictEqual(status(c), 'confirmed');
  say(c, 'نعم');
  assert.strictEqual(status(c), 'cancelled');
});

test('الرد التاني في خطوة الطبيب يوجّه للقائمة اللي فوق، ما يعيدها', () => {
  const f = fixture();
  say(f, 'أبغى أحجز تنظيف');
  const retry = say(f, 'مدري');
  assert.match(retry, /اللي فوق/);
  assert.ok(!/1\) د\./.test(retry), 'القائمة انبعتت تاني: ' + retry);
});

test('«الخميس متى تفتحون؟» تجاوب على الخميس، مش الأسبوع كله', () => {
  const f = fixture();
  const reply = say(f, 'الخميس متى تفتحون؟');
  assert.ok(reply.includes(AR_WEEKDAYS[4]), 'اليوم المطلوب: ' + reply);
  assert.ok(!reply.includes(AR_WEEKDAYS[0] + ':'), 'ردّت بجدول الأسبوع كله: ' + reply);
});

test('خدمة ما عندنا: ينقال اسمها بدل ما يبدأ حجز بدونها', () => {
  const f = fixture();
  const reply = say(f, 'أبغى أحجز تقويم أسنان بكرة');
  assert.match(reply, /ما عندنا/);
  assert.match(reply, /تنظيف وتلميع/);
  assert.ok(!/مع أي طبيب/.test(reply), 'كمّل حجز لخدمة ما طلبها: ' + reply);
});

test('وقت العيادة مقفولة فيه ينقال، مع أقرب وقت تفتح فيه', () => {
  const f = fixture();
  const reply = say(f, 'أبغى أحجز تنظيف بكرة الساعة 3 الفجر');
  assert.match(reply, /ما نفتح 3:00 ص/, 'ما قال إن العيادة مقفولة: ' + reply);
  assert.match(reply, /9:00 ص/, 'ما قال أقرب وقت تفتح فيه: ' + reply);
});

test('التأجيل يعرض أيام تختار منها، مش يسأل عن يوم في الفراغ', () => {
  const f = fixture();
  const reply = say(f, 'أبغى أغير موعدي');
  assert.match(reply, /1\) /, 'ما فيه قائمة أيام: ' + reply);
  const pick = say(f, '1');
  assert.match(pick, /المواعيد المتاحة|اختر رقم الموعد/, 'الرقم ما اختار يوم: ' + pick);
});

test('الشكوى تقول جهة وحدة، مرة وحدة', () => {
  const f = fixture();
  const reply = say(f, 'خدمتكم سيئة وما رديتوا علي');
  assert.ok(!/وصلت للإدارة/.test(reply), 'قالت جهتين: ' + reply);
  assert.match(reply, /فريق الاستقبال/);
});

test('«لا ترسلون لي عروض» يسحب التسويق بس، وما يوقف رسائل الموعد', () => {
  const f = fixture();
  const consent = require('../src/lib/consent');
  consent.grant(f.db, { businessId: f.biz, phone: PHONE, scope: 'marketing', source: 'staff', channel: 'console' });
  assert.equal(consent.allows(f.db, f.biz, PHONE, consent.SCOPE.marketing), true);
  assert.match(say(f, 'لا ترسلون لي عروض'), /ما بنرسل لك رسائل تسويقية/);
  assert.equal(consent.allows(f.db, f.biz, PHONE, consent.SCOPE.marketing), false, 'التسويق ما اتسحب');
  assert.equal(consent.allows(f.db, f.biz, PHONE, consent.SCOPE.service), true, 'رسائل الموعد اتوقفت مع التسويق');
  // والموعد نفسه ما يتأثر: الحجز لسه مؤكد
  assert.strictEqual(status(f), 'confirmed');
});
