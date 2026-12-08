'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// When the window the patient named is full.
//
// "بكرة الصبح" answered with an afternoon list and no explanation reads as if
// the bot did not hear the word "الصبح". The morning being full is a fact the
// patient can act on, so the bot says it in their own word and shows the nearest
// times in the same day.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const booking = require('../src/lib/booking');
const whatsapp = require('../src/lib/whatsapp');
const { nowParts, addDays } = require('../src/lib/time');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة الفترة', 'part', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960004', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '23:59');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '23:59');
  return { db, biz, doctor: doc };
}

function walk(db, biz, phone, lines) {
  const session = whatsapp.sessionForPhone(db, biz, phone, 'منى');
  const turns = [];
  for (const text of lines) {
    const result = bot.handleMessage(db, session.id, text);
    turns.push((result.replies || []).join('\n'));
  }
  return { turns, all: turns.join('\n'), session };
}

// Every morning slot of that day taken by other patients.
function fillMorning(db, biz, doctor, date) {
  const service = db.prepare('SELECT id FROM services WHERE business_id = ? LIMIT 1').get(biz);
  let taken = 0;
  for (const time of ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']) {
    const result = booking.createBooking(db, {
      businessId: biz, doctorId: doctor, serviceId: service.id,
      patientName: 'مريض', patientPhone: '966500000001', date, time, source: 'test',
    });
    if (result.ok) taken += 1;
  }
  return taken;
}

const tomorrow = () => addDays(nowParts('Asia/Riyadh').date, 1);

test('الصبح مليان: يقولها ويجيب أقرب مواعيد نفس اليوم', () => {
  const { db, biz, doctor } = clinic();
  const date = tomorrow();
  assert.strictEqual(fillMorning(db, biz, doctor, date), 6, 'الصبح كله محجوز');
  const { turns } = walk(db, biz, '966551111111', ['أبغى أحجز موعد تنظيف', 'بكرة الصبح']);
  const last = turns[turns.length - 1];
  assert.match(last, /الصباح مليان/);
  assert.match(last, /أقرب مواعيد نفس اليوم/);
  assert.ok(!/9:00 ص|9:30 ص|10:00 ص|10:30 ص|11:00 ص|11:30 ص/.test(last), 'ما يعرضش مواعيد الصبح وهي مليانة');
  assert.match(last, /12:00 م/);
});

test('الرقم اللي يختاره من القائمة البديلة يحجز الوقت الصح', () => {
  const { db, biz, doctor } = clinic();
  const date = tomorrow();
  assert.strictEqual(fillMorning(db, biz, doctor, date), 6);
  const { turns } = walk(db, biz, '966552222222', ['أبغى أحجز موعد تنظيف', 'بكرة الصبح', '1', 'منى', '01000000000', 'نعم']);
  const done = turns.find((t) => /^تم الحجز بنجاح/.test(t));
  assert.ok(done, 'الحجز تم');
  assert.match(done, /الموعد: .*12:00 م/);
});

test('لو الصبح فيه مواعيد، يفضل يعرض مواعيد الصباح زي ما هو', () => {
  const { db, biz } = clinic();
  const { turns } = walk(db, biz, '966553333333', ['أبغى أحجز موعد تنظيف', 'بكرة الصبح']);
  const last = turns[turns.length - 1];
  assert.match(last, /مواعيد الصباح/);
  assert.match(last, /9:00 ص/);
  assert.ok(!/مليان/.test(last));
});

test('لو كتب «الصبح» وهو واقف على قائمة المواعيد، والصباح مليان، يقولها ويجيب الباقي', () => {
  const { db, biz, doctor } = clinic();
  const date = tomorrow();
  assert.strictEqual(fillMorning(db, biz, doctor, date), 6);
  const { turns } = walk(db, biz, '966554444444', ['أبغى أحجز موعد تنظيف', 'بكرة', 'الصبح']);
  const last = turns[turns.length - 1];
  assert.match(last, /الصباح مليان/);
  assert.match(last, /أقرب مواعيد نفس اليوم/);
  assert.match(last, /12:00 م/);
});
