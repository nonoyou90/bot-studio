'use strict';
// A booking taken while the clinic is shut is a hold, not a promise.
//
// Three things have to hold or the morning shift inherits a mess: the slot is
// kept so two overnight patients are never promised the same nine o'clock, the
// patient is told plainly that a person will confirm it, and the confirmation
// is a tap that records who made it and reaches the patient only when WhatsApp
// will actually carry it.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const bot = require('../src/lib/bot');
const { nowParts, addDays, toInstant } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

function pastWindow() {
  const now = nowParts(TZ);
  const end = Math.max(0, now.minutes - 60);
  const start = Math.max(0, end - 60);
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { start: hm(start), end: hm(end) };
}

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', '0112345678', '966501234567', ?, 'SAR', 'BS-770001', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const window = pastWindow();
  const now = nowParts(TZ);
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) {
    const isToday = wd === now.weekday;
    hours.run(doctor, wd, isToday ? window.start : '09:00', isToday ? window.end : '12:00');
  }
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(biz, 'أم عبدالله', '966501234567');
  db.prepare("INSERT INTO subscriptions (business_id, plan_key, status) VALUES (?, 'pro', 'active')").run(biz);
  return { db, biz, service, doctor };
}

test('the clinic is shut, so the bot takes a hold and says so', () => {
  const { db, biz } = fixture();
  assert.equal(booking.closedNow(db, biz), true);
  const sessionId = bot.createSession(db, biz);
  const say = (text) => bot.handleMessage(db, sessionId, text).replies.join('\n');
  say('أبغى موعد تنظيف');
  say('1');
  say('بكرة');
  say('1');
  say('اسمي سعد');
  say('0551234567');
  const done = say('نعم');
  assert.match(done, /تم حفظ طلبك/);
  assert.match(done, /يثبّت لك الموعد أول ما يفتح/);
  const row = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.equal(row.status, 'pending');
  assert.equal(row.confirmed_at, null);
});

test('a held slot cannot be taken by the next patient', () => {
  const { db, biz, service, doctor } = fixture();
  const first = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'أول مريض', patientPhone: '966500000001', date: tomorrow, time: '09:00', hold: true,
  });
  assert.equal(first.ok, true);
  assert.equal(first.held, true);
  const second = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'ثاني مريض', patientPhone: '966500000002', date: tomorrow, time: '09:00', hold: true,
  });
  assert.equal(second.ok, false);
  assert.equal(second.error, 'slot_unavailable');
  const slots = booking.getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30 });
  assert.ok(!slots.some((s) => s.time === '09:00'), 'the held slot was offered again');
});

test('confirming records who did it and when', async () => {
  const { db, biz, service, doctor } = fixture();
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'سعد', patientPhone: '966500000001', date: tomorrow, time: '10:00', hold: true,
  });
  const out = await booking.confirmBooking(db, {
    id: made.booking.id, businessId: biz, staffName: 'ريم',
    send: async () => ({ ok: false, error: 'outside_window' }),
  });
  assert.equal(out.ok, true);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(made.booking.id);
  assert.equal(row.status, 'confirmed');
  assert.equal(row.confirmed_by, 'ريم');
  assert.ok(row.confirmed_at, 'the time was not recorded');
});

test('inside the 24 hour window the patient gets the confirmation', async () => {
  const { db, biz, service, doctor } = fixture();
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'سعد', patientPhone: '966500000001', date: tomorrow, time: '11:00', hold: true,
  });
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_phone, created_at, updated_at) VALUES (?, ?, '{}', ?, datetime('now'), datetime('now'))")
    .run('cs_hold', biz, '966500000001');
  db.prepare("INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, 'user', 'أبغى موعد', datetime('now'))").run('cs_hold');

  let sentTo = null;
  const out = await booking.confirmBooking(db, {
    id: made.booking.id, businessId: biz, staffName: 'ريم',
    send: async (db2, bizId, phone, text) => { sentTo = { phone, text }; return { ok: true }; },
  });
  assert.equal(out.window.inside, true);
  assert.equal(out.sent.ok, true);
  assert.ok(sentTo && sentTo.text.includes('تم تأكيد موعدك'));
  const logged = db.prepare("SELECT body FROM chat_messages WHERE session_id = 'cs_hold' AND role = 'bot'").get();
  assert.ok(logged, 'the confirmation was not written into the conversation');
});

test('outside the window nothing is sent, and the shift is told why', async () => {
  const { db, biz, service, doctor } = fixture();
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'سعد', patientPhone: '966500000009', date: tomorrow, time: '11:30', hold: true,
  });
  const old = toInstant(addDays(today, -3) + ' 09:00', TZ).slice(0, 19).replace('T', ' ');
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_phone, created_at, updated_at) VALUES (?, ?, '{}', ?, ?, ?)")
    .run('cs_old', biz, '966500000009', old, old);
  db.prepare("INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, 'user', 'أبغى موعد', ?)").run('cs_old', old);

  let called = false;
  const out = await booking.confirmBooking(db, {
    id: made.booking.id, businessId: biz, staffName: 'ريم',
    send: async () => { called = true; return { ok: true }; },
  });
  assert.equal(out.sent.ok, false);
  assert.equal(out.sent.error, 'outside_window');
  assert.equal(called, false, 'a free-text message was sent outside the window');
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(made.booking.id).status, 'confirmed');
});

test('a hold is released only after the desk is warned and the patient is told', async () => {
  const { db, biz, service, doctor } = fixture();
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'سعد', patientPhone: '966500000001', date: tomorrow, time: '10:30', hold: true,
  });
  db.prepare("UPDATE bookings SET created_at = datetime('now', '-2 days') WHERE id = ?").run(made.booking.id);
  const told = [];
  const send = async (db2, bizId, phone, text) => { told.push({ phone, text }); return { ok: true }; };

  const out = await booking.holdSweep(db, biz, { send });
  assert.equal(out.warned.length, 1, 'the desk is warned first');
  assert.equal(out.notified.length, 1, 'the patient is told before the slot goes');
  assert.equal(out.released.length, 1, 'then the slot goes back');

  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(made.booking.id);
  assert.equal(row.status, 'released');
  assert.ok(row.released_reason, 'the reason is recorded');
  assert.ok(row.released_by, 'who did it is recorded');
  assert.ok(row.released_at, 'and when');

  // A clinic that wants them left alone says zero, and nothing is touched.
  db.prepare("UPDATE businesses SET hold_release_hours = 0 WHERE id = ?").run(biz);
  booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'سعد', patientPhone: '966500000002', date: tomorrow, time: '11:00', hold: true,
  });
  db.prepare("UPDATE bookings SET created_at = datetime('now', '-2 days') WHERE status = 'pending'").run();
  const quiet = await booking.holdSweep(db, biz, { send });
  assert.deepEqual(quiet.released, []);
  assert.deepEqual(quiet.warned, []);
});

test('a hold nobody could be told about stays where it is', async () => {
  const { db, biz, service, doctor } = fixture();
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'هند', patientPhone: '966500000003', date: tomorrow, time: '10:00', hold: true,
  });
  db.prepare("UPDATE bookings SET created_at = datetime('now', '-2 days') WHERE id = ?").run(made.booking.id);
  const out = await booking.holdSweep(db, biz, { send: async () => ({ ok: false, error: 'no_template' }) });
  assert.equal(out.released.length, 0, 'no release without telling the patient');
  assert.equal(out.kept.length, 1);
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(made.booking.id).status, 'pending');
  const note = db.prepare("SELECT title FROM notifications WHERE business_id = ? AND title LIKE '%ما قدرنا نبلّغ%'").get(biz);
  assert.ok(note, 'the desk is told the patient could not be reached');
});
