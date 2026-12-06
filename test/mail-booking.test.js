'use strict';
// What a booking does to email, proven through the booking itself.
//
// Every send is captured, so what these tests hold is the promise the brief asks
// for: the patient gets a copy and a reminder, the clinic hears about the booking,
// a booking without an address is still a complete booking, and a mail server
// that is down costs nothing but a red line on the booking.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const { createBooking, cancelBooking, rescheduleBooking } = require('../src/lib/booking');
const { nowParts, addDays, toInstant } = require('../src/lib/time');
const mail = require('../src/lib/mail');
const mailEvents = require('../src/lib/mail/events');
const integrations = require('../src/lib/integrations');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const inThreeDays = addDays(today, 3);
const NOW = { date: today, time: '07:00' };

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة اختبار', 'test', 'الرياض', '0111111111', '966500000000', 'Asia/Riyadh', 'SAR', 'BS-999999')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '12:00');
  return { db, biz, service, doctor };
}

function clinicSender(db, biz, meta) {
  return integrations.save(db, biz, 'email', 'smtp', {
    status: 'connected',
    account: 'desk@clinic.test',
    secret: { host: 'smtp.clinic.test', port: 587, from_name: 'عيادة اختبار', from_address: 'clinic@clinic.test' },
    meta: meta || {},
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

test('a booking emails the patient, tells the clinic, and queues the reminder', async () => {
  const { db, biz, service, doctor } = fixture();
  clinicSender(db, biz);
  const calls = capture();
  const res = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'محمد',
    patientPhone: '0551234567', patientEmail: 'Mohamed@Example.test',
    date: inThreeDays, time: '10:00', nowOverride: NOW,
  });
  assert.equal(res.ok, true);
  await mailEvents.settled();

  const toPatient = calls.filter((c) => c.message.to[0] === 'mohamed@example.test');
  const toClinic = calls.filter((c) => c.message.to[0] === 'desk@clinic.test');
  assert.equal(toPatient.length, 1, 'one copy to the patient');
  assert.equal(toClinic.length, 1, 'one note to the front desk');
  assert.match(toPatient[0].message.subject, /تأكيد/);
  assert.match(toClinic[0].message.subject, /حجز جديد/);
  assert.ok(toClinic[0].message.text.indexOf('0551234567') !== -1, 'the desk gets the phone number');

  const row = db.prepare('SELECT * FROM mail_queue').all();
  assert.equal(row.length, 1);
  assert.equal(row[0].kind, 'booking_reminder');
  const start = toInstant(`${inThreeDays} 10:00`, TZ);
  assert.equal(row[0].due_at, new Date(Date.parse(start) - 24 * 3600 * 1000).toISOString());
  assert.equal(db.prepare('SELECT email_state FROM bookings WHERE id = ?').get(res.booking.id).email_state, 'sent');
});

test('a booking with no email still books, and the clinic still hears about it', async () => {
  const { db, biz, service, doctor } = fixture();
  clinicSender(db, biz);
  const calls = capture();
  const res = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'سالم',
    patientPhone: '0550000009', date: inThreeDays, time: '11:00', nowOverride: NOW,
  });
  assert.equal(res.ok, true);
  await mailEvents.settled();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].message.to[0], 'desk@clinic.test');
  assert.equal(db.prepare('SELECT * FROM mail_queue').all().length, 0, 'no address, no reminder');
  assert.equal(db.prepare('SELECT patient_email FROM bookings WHERE id = ?').get(res.booking.id).patient_email, null);
});

test('the clinic notification can be switched off, and the patient copy still goes', async () => {
  const { db, biz, service, doctor } = fixture();
  clinicSender(db, biz, { notify: false });
  const calls = capture();
  createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'نورة',
    patientPhone: '0550000010', patientEmail: 'noura@example.test',
    date: inThreeDays, time: '09:30', nowOverride: NOW,
  });
  await mailEvents.settled();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].message.to[0], 'noura@example.test');
});

test('a mail failure never fails the booking, and it stays on the booking', async () => {
  const { db, biz, service, doctor } = fixture();
  clinicSender(db, biz);
  mail.setTransport(async () => ({ ok: false, error: '421 too many connections' }));
  const res = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'هند',
    patientPhone: '0550000011', patientEmail: 'hind@example.test',
    date: inThreeDays, time: '10:30', nowOverride: NOW,
  });
  assert.equal(res.ok, true, 'the appointment exists regardless');
  await mailEvents.settled();
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(res.booking.id);
  assert.equal(row.status, 'confirmed');
  assert.equal(row.email_state, 'failed');
  assert.match(row.email_error, /421/);
  const logged = db.prepare('SELECT * FROM mail_log ORDER BY id').all();
  assert.ok(logged.every((r) => r.state === 'failed'));
});

test('moving a booking moves its reminder, and cancelling drops it', async () => {
  const { db, biz, service, doctor } = fixture();
  clinicSender(db, biz);
  capture();
  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'ريم',
    patientPhone: '0550000012', patientEmail: 'reem@example.test',
    date: inThreeDays, time: '09:00', nowOverride: NOW,
  });
  await mailEvents.settled();
  const first = db.prepare('SELECT * FROM mail_queue').all();
  assert.equal(first.length, 1);
  assert.match(first[0].dedupe_key, / 09:00$/);

  const moved = rescheduleBooking(db, {
    businessId: biz, bookingId: made.booking.id, date: inThreeDays, time: '11:30',
  });
  assert.equal(moved.ok, true, moved.error);
  await mailEvents.settled();
  const afterMove = db.prepare('SELECT * FROM mail_queue').all();
  assert.equal(afterMove.length, 1, 'one reminder, not two');
  assert.match(afterMove[0].dedupe_key, / 11:30$/);

  const cancelled = cancelBooking(db, made.booking.id, biz);
  assert.equal(cancelled.ok, true);
  await mailEvents.settled();
  assert.equal(db.prepare('SELECT * FROM mail_queue').all().length, 0, 'a cancelled booking keeps no reminder');
  const cancellation = db.prepare("SELECT * FROM mail_log WHERE kind = 'booking_cancelled'").all();
  assert.equal(cancellation.length, 1);
  assert.equal(cancellation[0].recipient, 'reem@example.test');
});

test('a booking already inside the lead time gets no reminder, only the confirmation', async () => {
  const { db, biz, service, doctor } = fixture();
  // Two days of lead time for a booking tomorrow: the moment to remind has
  // already gone by, so there is nothing to queue rather than a late reminder.
  clinicSender(db, biz, { reminder_hours: 48 });
  capture();
  createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'ليان',
    patientPhone: '0550000013', patientEmail: 'layan@example.test',
    date: addDays(today, 1), time: '09:00', nowOverride: NOW,
  });
  await mailEvents.settled();
  assert.equal(db.prepare('SELECT * FROM mail_queue').all().length, 0);
});
