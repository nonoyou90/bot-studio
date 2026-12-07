'use strict';
// The one email question in the chat, and the booking that must survive it.
//
// The patient came from WhatsApp. The question is asked once, only when the clinic
// can actually send, and any answer that is not an address is a skip: the booking
// continues exactly as it did before email existed.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const { nowParts } = require('../src/lib/time');
const bot = require('../src/lib/bot');
const mail = require('../src/lib/mail');
const mailEvents = require('../src/lib/mail/events');
const integrations = require('../src/lib/integrations');

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة العتيبي', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '12:00');
  // The clinic is open right now, whatever hour the suite runs at. A booking
  // the bot takes after hours is a hold by design, and these tests are about
  // the flow that ends in a confirmed appointment.
  const live = nowParts('Asia/Riyadh');
  const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  hours.run(doctor, live.weekday, hhmm(Math.max(0, live.minutes - 30)), hhmm(Math.min(23 * 60 + 59, live.minutes + 180)));

  const sessionId = bot.createSession(db, biz);
  return { db, biz, svc, doctor, sessionId };
}

function say(db, sessionId, text) {
  const res = bot.handleMessage(db, sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return res.replies.join('\n');
}

function toPhone(db, sessionId) {
  say(db, sessionId, 'أبغى موعد');
  say(db, sessionId, 'تنظيف');
  say(db, sessionId, 'بكرة');
  say(db, sessionId, '1');
  say(db, sessionId, 'محمد سامي');
  return say(db, sessionId, '0551234567');
}

function sender(db, biz) {
  return integrations.save(db, biz, 'email', 'smtp', {
    status: 'connected',
    account: 'desk@clinic.test',
    secret: { host: 'smtp.clinic.test', port: 587, from_name: 'عيادة الابتسامة', from_address: 'clinic@clinic.test' },
  });
}

function capture() {
  const calls = [];
  mail.setTransport(async (args) => {
    calls.push(args);
    return { ok: true, response: '250 ok' };
  });
  return calls;
}

test('without a sender the chat never asks for an email', () => {
  const { db, sessionId } = fixture();
  const reply = toPhone(db, sessionId);
  assert.match(reply, /أحجز لك/);
  assert.equal(/بريدك/.test(reply), false);
});

test('a patient who skips the question still books', async () => {
  const { db, biz, sessionId } = fixture();
  sender(db, biz);
  const calls = capture();
  const asked = toPhone(db, sessionId);
  assert.match(asked, /بريدك/);
  assert.match(asked, /تخطى/);

  const reviewed = say(db, sessionId, 'تخطى');
  assert.match(reviewed, /أحجز لك/);
  assert.equal(/البريد:/.test(reviewed), false);
  const done = say(db, sessionId, 'نعم');
  assert.match(done, /تم الحجز بنجاح/);
  await mailEvents.settled();

  const row = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.ok(row);
  assert.equal(row.patient_email, null);
  assert.equal(calls.filter((c) => c.message.to[0] === 'desk@clinic.test').length, 1, 'the desk still hears about it');
  assert.equal(calls.filter((c) => c.message.to[0] !== 'desk@clinic.test').length, 0);
});

test('an address the patient gives is used, and shown back before confirming', async () => {
  const { db, biz, sessionId } = fixture();
  sender(db, biz);
  const calls = capture();
  toPhone(db, sessionId);
  const reviewed = say(db, sessionId, 'Mohamed@Example.test');
  assert.match(reviewed, /البريد: mohamed@example\.test/);
  assert.match(reviewed, /أحجز لك/);
  say(db, sessionId, 'نعم');
  await mailEvents.settled();

  const row = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.equal(row.patient_email, 'mohamed@example.test');
  const toPatient = calls.filter((c) => c.message.to[0] === 'mohamed@example.test');
  assert.equal(toPatient.length, 1);
  assert.match(toPatient[0].message.subject, /تأكيد/);
});

test('a wrong-looking answer is a skip, not a loop', async () => {
  const { db, biz, sessionId } = fixture();
  sender(db, biz);
  capture();
  toPhone(db, sessionId);
  const reviewed = say(db, sessionId, 'لا والله');
  assert.match(reviewed, /أحجز لك/);
  const done = say(db, sessionId, 'نعم');
  assert.match(done, /تم الحجز بنجاح/);
  await mailEvents.settled();
  assert.equal(db.prepare('SELECT patient_email FROM bookings WHERE business_id = ?').get(biz).patient_email, null);
});
