'use strict';
// The reminder ends with an offer: confirm, or ask to move. Those two replies
// have to do something, or the message is a dead end. These tests call the two
// tools the assistant reaches for when the patient answers.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const tools = require('../src/lib/tools');

function clinic(db) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, quiet_start, quiet_end)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة', '00:00', '00:00')`
  ).run().lastInsertRowid;
  const doctor = db.prepare("INSERT INTO doctors (business_id, name, specialty) VALUES (?, 'د. نورة', 'تقويم')")
    .run(id).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  const service = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف الأسنان', 200, 30)")
    .run(id).lastInsertRowid;
  return { id, doctor, service };
}

function tomorrow() {
  return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
}

function book(db, biz, start) {
  const end = start.slice(0, 11) + String(Number(start.slice(11, 13)) + 1).padStart(2, '0') + ':00';
  return db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'هند', '966500000777', ?, ?, 'confirmed', 'chat')`
  ).run(biz.id, biz.doctor, biz.service, start, end).lastInsertRowid;
}

test('رد المريض «أكد» يسجّل التأكيد على سجل الحجز', () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const id = book(db, biz, tomorrow() + ' 10:00');
  const state = { customer_phone: '966500000777', customer_name: 'هند', booking: {} };

  const out = tools.runTool(db, { id: biz.id, timezone: 'Asia/Riyadh' }, state, 'confirm_appointment', {
    patient_phone: '966500000777',
  });
  assert.equal(out.ok, true, out.message);
  assert.equal(out.already_confirmed, true);
  assert.equal(out.time_label.length > 0, true);

  const line = db.prepare("SELECT * FROM booking_events WHERE booking_id = ? AND kind = 'confirmed'").get(id);
  assert.ok(line, 'the confirmation is on the timeline');
  assert.match(line.detail, /أكّد الحضور/);
});

test('رد المريض «أبي أغيّره» ينقل الموعد، والوقت القديم يبقى في السجل', () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const day = tomorrow();
  const id = book(db, biz, day + ' 10:00');
  const state = { customer_phone: '966500000777', customer_name: 'هند', booking: {} };

  const out = tools.runTool(db, { id: biz.id, timezone: 'Asia/Riyadh' }, state, 'reschedule_appointment', {
    patient_phone: '966500000777', date: day, time: '12:00',
  });
  assert.equal(out.ok, true, out.message);
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.equal(row.start_at, day + ' 12:00');
  const line = db.prepare("SELECT * FROM booking_events WHERE booking_id = ? AND kind = 'rescheduled'").get(id);
  assert.ok(line, 'the move is on the timeline');
  assert.match(line.detail, /10:00/);
});

test('وقت مو محجوز: ما ينقل شي، ويقول للمريض يعرض وقت ثاني', () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const day = tomorrow();
  book(db, biz, day + ' 10:00');
  const state = { customer_phone: '966500000777', customer_name: 'هند', booking: {} };
  const out = tools.runTool(db, { id: biz.id, timezone: 'Asia/Riyadh' }, state, 'reschedule_appointment', {
    patient_phone: '966500000777', date: day, time: '03:00',
  });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'slot_unavailable');
  assert.match(out.message, /متاح/);
});
