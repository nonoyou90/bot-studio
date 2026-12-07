'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const { createBooking } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const svc2 = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تبييض الأسنان', 900, 60).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة العتيبي', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  // The clinic is open right now, whatever hour the suite runs at. A booking
  // the bot takes after hours is a hold by design, and these tests are about
  // the flow that ends in a confirmed appointment.
  const live = nowParts('Asia/Riyadh');
  const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  hours.run(doctor, live.weekday, hhmm(Math.max(0, live.minutes - 30)), hhmm(Math.min(23 * 60 + 59, live.minutes + 180)));

  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(biz, 'أم عبدالله', '966501234567');
  const sessionId = bot.createSession(db, biz);
  return { db, biz, svc, svc2, doctor, sessionId };
}

function say(db, sessionId, text) {
  const res = bot.handleMessage(db, sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return res.replies.join('\n');
}

test('البوت يجاوب السعر من الخدمات المخزنة', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'كم سعر تنظيف الأسنان؟');
  assert.match(reply, /200/);
  assert.match(reply, /تنظيف الأسنان/);
});

test('سؤال سعر بدون اسم خدمة يرجّع قائمة الأسعار', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'كم الأسعار عندكم؟');
  assert.match(reply, /200/);
  assert.match(reply, /900/);
});

test('البوت يرد على سؤال الدوام', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'أوقات الدوام؟');
  assert.match(reply, /9:00/);
});

test('رحلة الحجز كاملة تنتهي بحجز محفوظ في قاعدة البيانات', () => {
  const { db, biz, sessionId } = fixture();
  let reply = say(db, sessionId, 'السلام عليكم');
  assert.match(reply, /حياك الله/);

  reply = say(db, sessionId, 'أبغى موعد');
  assert.match(reply, /أي خدمة/);

  reply = say(db, sessionId, 'تنظيف');
  assert.match(reply, /أي يوم/);

  reply = say(db, sessionId, 'بكرة');
  assert.match(reply, /المواعيد المتاحة/);

  reply = say(db, sessionId, '1');
  assert.match(reply, /باسم مين/);

  reply = say(db, sessionId, 'محمد سامي');
  assert.match(reply, /جوالك/);

  reply = say(db, sessionId, '0551234567');
  assert.match(reply, /أحجز لك/);

  reply = say(db, sessionId, 'نعم');
  assert.match(reply, /تم الحجز بنجاح/);

  const row = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.ok(row, 'الحجز لازم يكون محفوظ');
  assert.strictEqual(row.patient_name, 'محمد سامي');
  assert.strictEqual(row.patient_phone, '0551234567');
  assert.strictEqual(row.start_at, `${tomorrow} 09:00`);
  assert.strictEqual(row.end_at, `${tomorrow} 09:30`);
});

test('الوقت اللي انحجز أثناء المحادثة يترفض والبوت يعرض بديل', () => {
  const { db, biz, svc, doctor, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد');
  say(db, sessionId, 'تنظيف');
  const list = say(db, sessionId, 'بكرة');
  assert.match(list, /1\) 9:00 ص/);

  // someone else books that exact slot first
  const taken = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'عميل ثاني', patientPhone: '0509999999', date: tomorrow, time: '09:00',
  });
  assert.strictEqual(taken.ok, true);

  const reply = say(db, sessionId, '1');
  assert.match(reply, /انحجز قبلك/);
  assert.match(reply, /9:30/);

  const reply2 = say(db, sessionId, '1');
  assert.match(reply2, /باسم مين/);
});

test('طلب موظف يعمل تحويل ويسجّل الطلب', () => {
  const { db, biz, sessionId } = fixture();
  const reply = say(db, sessionId, 'أبغى أتكلم مع موظف');
  assert.match(reply, /فريق الاستقبال/);
  assert.match(reply, /أم عبدالله/);
  const handoff = db.prepare('SELECT * FROM handoffs WHERE business_id = ?').get(biz);
  assert.ok(handoff);
  assert.match(handoff.question, /موظف/);
});

test('البوت الموقوف ما يرد', () => {
  const { db, biz, sessionId } = fixture();
  db.prepare('UPDATE businesses SET bot_enabled = 0 WHERE id = ?').run(biz);
  const res = bot.handleMessage(db, sessionId, 'كم سعر التنظيف؟');
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'bot_disabled');
});

test('رسالتين غير مفهومة تحوّل لموظف', () => {
  const { db, biz, sessionId } = fixture();
  say(db, sessionId, 'عندكم واي فاي؟');
  const reply = say(db, sessionId, 'وش رايك في الجو اليوم؟');
  assert.match(reply, /فريق الاستقبال/);
  assert.ok(db.prepare('SELECT * FROM handoffs WHERE business_id = ?').get(biz));
});

test('الغاء الحجز الجاري يرجّع البوت للبداية', () => {
  const { db, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد');
  const reply = say(db, sessionId, 'إلغاء');
  assert.match(reply, /ألغيت الحجز الجاري/);
});
