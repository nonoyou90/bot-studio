'use strict';
// TARGET SPEC for the English patient path. Not wired into package.json: it is
// red today by design, and it turns green only when the path is whole.
//
// Copy it to test/english-patient.test.js and add it to the suite on the run
// that lands the work. Its assertions are the definition of "whole":
//   1. an English patient gets booked (a booking row exists),
//   2. not one reply on the way carries an Arabic character,
//   3. the confirmation reads in English,
//   4. the reminder for that booking reads in English,
//   5. an Arabic patient's thread is unchanged (the existing suite is that test).

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

process.env.DB_PATH = path.join('/tmp', 'bot-studio-english-' + process.pid + '-' + Date.now() + '.db');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');

const ARABIC = /[\u0600-\u06FF]/;

function clinic() {
  const db = open(process.env.DB_PATH);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('Smile Clinic', 'en', 'Riyadh', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-990123', 'Sara', 'Hi')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'Dr. Noura').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'Cleaning', 200, 30).lastInsertRowid;
  for (let weekday = 0; weekday < 7; weekday += 1) {
    db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)').run(doc, weekday, '09:00', '21:00');
    db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)').run(biz, weekday, '09:00', '21:00');
  }
  return { db, biz, doc, svc };
}

test('an English patient books, in English, all the way to the confirmation', () => {
  const { db, biz } = clinic();
  const phone = '966551230001';
  const session = whatsapp.sessionForPhone(db, biz, phone, 'Hind');
  const said = [];
  for (const text of ['Hi, I want to book a cleaning tomorrow morning', '1', 'Hind', 'yes', 'yes']) {
    for (const line of bot.handleMessage(db, session.id, text).replies || []) said.push({ text, line });
  }
  const bookings = db.prepare('SELECT * FROM bookings WHERE business_id = ?').all(biz);
  assert.strictEqual(bookings.length, 1, 'no booking was made: ' + JSON.stringify(said.map((s) => s.line)));
  const arabic = said.filter((s) => ARABIC.test(s.line));
  assert.deepStrictEqual(arabic, [], 'Arabic leaked into an English thread');
  const confirm = said.map((s) => s.line).join(' ');
  assert.match(confirm, /booked|confirmed|appointment/i, 'the confirmation is not in English: ' + confirm);
});

test('the reminder for an English patient is in English', async () => {
  const { db, biz } = clinic();
  const automations = require('../src/lib/automations');
  const session = whatsapp.sessionForPhone(db, biz, '966551230002', 'Hind');
  for (const text of ['book a cleaning tomorrow', '1', 'Hind', 'yes', 'yes']) bot.handleMessage(db, session.id, text);
  const row = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.ok(row, 'no booking to remind about');
  // The reminder automation only looks at confirmed appointments, so the desk
  // confirms the held booking the way it does every morning.
  require('../src/lib/booking').confirmBooking(db, { businessId: biz, bookingId: row.id, staffName: 'أم عبدالله' });
  // Run the sweep a day before the appointment, the way the scheduler does.
  const at = new Date(row.start_at.replace(' ', 'T') + ':00+03:00').getTime() - 24 * 3600 * 1000;
  await automations.run(db, { now: at, businessId: biz });
  const thread = db.prepare('SELECT id FROM chat_sessions WHERE business_id = ? AND customer_phone = ?').get(biz, '966551230002');
  const said = db.prepare("SELECT body FROM chat_messages WHERE session_id = ? ORDER BY id").all(thread.id).map((r) => r.body);
  const arabic = said.filter((line) => ARABIC.test(line));
  assert.deepStrictEqual(arabic, [], 'the reminder is Arabic for an English patient: ' + JSON.stringify(arabic));
});

test('an English question is answered in English, not just the booking flow', () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966551230003', 'Hind');
  const asked = {
    price: 'how much is a cleaning?',
    hours: 'what time do you open?',
    where: 'where are you?',
    cancel: 'I want to cancel my appointment',
    change: 'I want to change my appointment',
  };
  const leaks = [];
  for (const [what, text] of Object.entries(asked)) {
    for (const line of bot.handleMessage(db, session.id, text).replies || []) {
      if (ARABIC.test(line)) leaks.push({ what, line });
    }
  }
  assert.deepStrictEqual(leaks, [], 'Arabic leaked into an English question');
});

test('an English patient can cancel the appointment she just made, in English', () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966551230004', 'Hind');
  const said = [];
  for (const text of ['book a cleaning tomorrow', '1', 'Hind', 'yes', 'yes', 'I want to cancel my appointment', 'yes']) {
    for (const line of bot.handleMessage(db, session.id, text).replies || []) said.push(line);
  }
  const row = db.prepare('SELECT status FROM bookings WHERE business_id = ?').get(biz);
  assert.strictEqual(row.status, 'cancelled', 'the cancel did not happen');
  const arabic = said.filter((line) => ARABIC.test(line));
  assert.deepStrictEqual(arabic, [], 'Arabic leaked into the cancel');
  assert.ok(said.some((line) => /cancelled/i.test(line)), 'the cancel was not confirmed in English');
});
