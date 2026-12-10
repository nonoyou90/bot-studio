'use strict';
// The reminder ends with two words it invites: «أكد» and «أبي أغيّره», and it
// says what each one gets her. A reminder that puts the words in the patient's
// mouth and then hands her to reception has answered nothing: she replied, and
// nobody heard it.
const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');
const booking = require('../src/lib/booking');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة التذكير', 'rem', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-970002', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '21:00');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '21:00');
  return { db, biz, doc, svc };
}

function seeded(status) {
  const { db, biz, doc, svc } = clinic();
  const phone = '966551234567';
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const id = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'منى', ?, ?, ?, ?, 'chat')`
  ).run(biz, doc, svc, phone, day + ' 10:00', day + ' 10:30', status || 'confirmed').lastInsertRowid;
  return { db, biz, phone, bookingId: id };
}

function walk(db, biz, phone, lines) {
  const session = whatsapp.sessionForPhone(db, biz, phone, 'منى');
  const turns = [];
  for (const text of lines) turns.push(bot.handleMessage(db, session.id, text).replies || []);
  return { turns, session };
}

test('«أكد» يسجّل التأكيد على الحجز، ويسمّي الموعد، وما يحوّل للاستقبال', () => {
  const { db, biz, phone, bookingId } = seeded();
  const said = walk(db, biz, phone, ['أكد']).turns[0].join(' ');
  assert.match(said, /وصلنا تأكيدك/, 'ما سجّل التأكيد: ' + said);
  assert.match(said, /تنظيف الأسنان/, 'الرد ما يسمّي الخدمة');
  assert.ok(!/الاستقبال|حوّلت|موظف/.test(said), 'حوّل للاستقبال: ' + said);
  const kinds = booking.eventsFor(db, biz, bookingId, 5).map((e) => e.kind);
  assert.ok(kinds.includes('confirmed'), 'ما انكتب الحدث: ' + JSON.stringify(kinds));
  assert.strictEqual(db.prepare('SELECT status FROM bookings WHERE id = ?').get(bookingId).status, 'confirmed');
});

test('«أكد» على موعد معلّق: يبلغ الاستقبال، وما يقول للمريض إنه مؤكد', () => {
  const { db, biz, phone, bookingId } = seeded(booking.HELD);
  const said = walk(db, biz, phone, ['أكد']).turns[0].join(' ');
  assert.match(said, /وصلنا تأكيدك/, said);
  assert.match(said, /معلّق/, 'ما قال إنه معلّق: ' + said);
  assert.ok(!/بانتظارك/.test(said), 'قال بانتظارك على موعد معلّق: ' + said);
  assert.strictEqual(db.prepare('SELECT status FROM bookings WHERE id = ?').get(bookingId).status, booking.HELD);
  const note = db.prepare("SELECT title FROM notifications WHERE business_id = ? AND title LIKE '%معلّق%'").get(biz);
  assert.ok(note, 'الاستقبال ما وصله شي');
});

test('«أبي أغيّره» يدخل مسار التأجيل ويعرض أيام', () => {
  const { db, biz, phone } = seeded();
  const said = walk(db, biz, phone, ['أبي أغيّره']).turns[0].join('\n');
  assert.match(said, /موعدك الحالي/, 'ما عرض الموعد الحالي: ' + said);
  assert.match(said, /أي يوم يناسبك/, 'ما عرض أيام بديلة: ' + said);
  assert.ok(!/الاستقبال/.test(said), 'حوّل للاستقبال: ' + said);
});

test('«حاضر» من مريض ما عنده موعد ما تصير تأكيد', () => {
  const { db, biz } = clinic();
  const said = walk(db, biz, '966559999999', ['حاضر']).turns[0].join(' ');
  assert.ok(!/وصلنا تأكيدك/.test(said), 'سجّل تأكيد على لا شي: ' + said);
});
