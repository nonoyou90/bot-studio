'use strict';
// A day with nothing free, on the rules bot.
//
// The bot used to answer "ما فيه مواعيد" and ask for another day. It now puts
// the patient on the waitlist, remembering the day they asked for, and the
// freed slot has to reach that same patient when it comes back.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const booking = require('../src/lib/booking');
const waitlist = require('../src/lib/waitlist');
const { nowParts, addDays, AR_WEEKDAYS, weekdayOf } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);
const PATIENT = '966500000111';

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الانتظار', 'wait', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-900001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة العتيبي', 'تقويم').lastInsertRowid;
  // One half-hour a day, so one booking fills the day and the next patient
  // finds nothing. That is the case this test is about.
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '09:30');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(biz, 'أم عبدالله', '966501234567');

  const sessionId = bot.createSession(db, biz);
  // The channel hands the phone over before the first message.
  db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(PATIENT, sessionId);
  return { db, biz, svc, doctor, sessionId };
}

function say(db, sessionId, text) {
  const res = bot.handleMessage(db, sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return res.replies.join('\n');
}

function fillTheDay(db, biz, doctor, svc) {
  const taken = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'عميل ثاني', patientPhone: '0509999999', date: tomorrow, time: '09:00',
  });
  assert.strictEqual(taken.ok, true, 'the only slot of the day could be taken');
  return taken;
}

test('يوم مكتمل: البوت يعرض قائمة الانتظار بدل ما يطلب يوم ثاني', () => {
  const { db, biz, svc, doctor, sessionId } = fixture();
  fillTheDay(db, biz, doctor, svc);

  say(db, sessionId, 'أبغى موعد');
  say(db, sessionId, 'تنظيف');
  const reply = say(db, sessionId, 'بكرة');

  assert.match(reply, /ما فيه مواعيد فاضية/);
  assert.match(reply, /قائمة الانتظار/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM waitlist').get().c, 0, 'nothing added before the patient agrees');
});

test('الموافقة تضيف المريض باليوم اللي طلبه، ويوصله الموعد اللي يفضى', () => {
  const { db, biz, svc, doctor, sessionId } = fixture();
  const taken = fillTheDay(db, biz, doctor, svc);

  say(db, sessionId, 'أبغى موعد');
  say(db, sessionId, 'تنظيف');
  say(db, sessionId, 'بكرة');
  const asked = say(db, sessionId, 'نعم');
  assert.match(asked, /اسمك/, 'the waitlist shows a name to the staff, so the bot asks for it');

  const done = say(db, sessionId, 'محمد سامي');
  assert.match(done, /أضفتك لقائمة الانتظار/);

  const row = db.prepare('SELECT * FROM waitlist').get();
  assert.ok(row, 'the entry exists');
  assert.strictEqual(row.patient_phone, PATIENT);
  assert.strictEqual(row.patient_name, 'محمد سامي');
  assert.strictEqual(row.service_id, svc);
  assert.strictEqual(row.preferred_days, AR_WEEKDAYS[weekdayOf(tomorrow)], 'the day they asked for is kept');
  assert.strictEqual(row.source, 'chat');

  // The slot comes back: this patient is the one offered it.
  const out = booking.cancelBooking(db, taken.booking.id, biz, { noWaitlist: true });
  assert.strictEqual(out.ok, true);
  const freed = waitlist.recoverSlot(db, biz, out.booking);
  assert.strictEqual(freed.ok, true);
  assert.strictEqual(freed.offers.length, 1);
  assert.strictEqual(freed.offers[0].patient_phone, PATIENT);
});

test('الرفض يرجّع المريض لاختيار اليوم بدون ما يضيفه', () => {
  const { db, biz, svc, doctor, sessionId } = fixture();
  fillTheDay(db, biz, doctor, svc);

  say(db, sessionId, 'أبغى موعد');
  say(db, sessionId, 'تنظيف');
  say(db, sessionId, 'بكرة');
  const reply = say(db, sessionId, 'لا');

  assert.match(reply, /اكتب اليوم/);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM waitlist').get().c, 0);
});

test('يوم مكتمل بعد ما البوت عرف اسم المريض: الإضافة على طول', () => {
  const { db, biz, svc, doctor, sessionId } = fixture();
  fillTheDay(db, biz, doctor, svc);

  say(db, sessionId, 'أبغى موعد');
  say(db, sessionId, 'تنظيف');
  say(db, sessionId, 'اسمي محمد سامي');
  say(db, sessionId, 'بكرة');
  const reply = say(db, sessionId, 'نعم');

  assert.match(reply, /أضفتك لقائمة الانتظار/);
  assert.strictEqual(db.prepare('SELECT patient_name FROM waitlist').get().patient_name, 'محمد سامي');
});
