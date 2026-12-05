'use strict';
// Phase 5A: reports — every number from the database, with a real date filter.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const reports = require('../src/lib/reports');

function clinic(db, name, slug, serial) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  return { id, doctor, service };
}

function utc(offsetMinutes) {
  return new Date(Date.now() + (offsetMinutes || 0) * 60000).toISOString().slice(0, 19).replace('T', ' ');
}

function session(db, businessId, id, when, channel, status) {
  db.prepare('INSERT INTO chat_sessions (id, business_id, customer_phone, channel, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, businessId, '0555' + Math.floor(Math.random() * 1000000), channel || 'chat', status || 'open', when || utc(0));
}

function msg(db, sessionId, role, when, body) {
  db.prepare('INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, ?, ?, ?)')
    .run(sessionId, role, body || 'نص', when || utc(0));
}

function booking(db, c, startAt, status, serviceId) {
  db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(c.id, c.doctor, serviceId || c.service, 'مريض', '0555' + Math.floor(Math.random() * 1000000), startAt, startAt, status || 'confirmed', startAt);
}

function range() {
  const from = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  return { from, to };
}

test('totals match direct database counts for the same window', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920001');
  const r = range();
  const today = new Date().toISOString().slice(0, 10);

  session(db, c.id, 's1', utc(-60), 'chat', 'done');
  session(db, c.id, 's2', utc(-120), 'whatsapp', 'done');
  session(db, c.id, 's3', utc(-180), 'chat', 'open');
  session(db, c.id, 'old', '2020-01-01 10:00', 'chat', 'done');

  msg(db, 's1', 'user', utc(-60));
  msg(db, 's1', 'bot', utc(-58));
  msg(db, 's1', 'user', utc(-50));
  msg(db, 's2', 'user', utc(-120));
  msg(db, 's2', 'bot', utc(-110));
  msg(db, 's3', 'user', utc(-180));

  db.prepare("INSERT INTO handoffs (business_id, session_id, question, status) VALUES (?, 's2', 'سؤال', 'open')").run(c.id);

  booking(db, c, today + ' 10:00', 'confirmed');
  booking(db, c, today + ' 11:00', 'confirmed');
  booking(db, c, today + ' 12:00', 'canceled');
  booking(db, c, today + ' 13:00', 'no_show');

  const report = reports.collect(db, c.id, r.from, r.to);
  const dbSessions = db.prepare("SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND created_at >= ?").get(c.id, r.from + ' 00:00').c;
  assert.equal(report.conversations, 3);
  assert.equal(report.conversations, dbSessions);
  assert.equal(report.neededHuman, 1);
  assert.equal(report.botClosed, 1);
  assert.equal(report.bookings.confirmed, 2);
  assert.equal(report.bookings.canceled, 1);
  assert.equal(report.bookings.noShow, 1);
  assert.equal(report.bookings.created, 4);
  assert.equal(report.messages.inbound, 4);
  assert.equal(report.messages.outbound, 2);
});

test('the daily series adds up to the total conversations', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920002');
  const r = range();
  session(db, c.id, 'a', utc(-30));
  session(db, c.id, 'b', utc(-90));
  const report = reports.collect(db, c.id, r.from, r.to);
  const sum = report.days.reduce((total, day) => total + day.conversations, 0);
  assert.equal(sum, report.conversations);
  assert.equal(report.days.length, reports.eachDay(r.from, r.to).length);
});

test('average first reply time is measured from the first customer message', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920003');
  const r = range();
  session(db, c.id, 'x', utc(-60));
  msg(db, 'x', 'user', utc(-60));
  msg(db, 'x', 'bot', utc(-56));
  const report = reports.collect(db, c.id, r.from, r.to);
  assert.equal(report.avgFirstReplyMinutes, 4);
});

test('top services and busiest hours come from real rows', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920004');
  const r = range();
  const other = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(c.id, 'تبييض', 900, 60).lastInsertRowid;
  const today = new Date().toISOString().slice(0, 10);
  booking(db, c, today + ' 09:00', 'confirmed');
  booking(db, c, today + ' 09:30', 'confirmed');
  booking(db, c, today + ' 10:00', 'confirmed', other);
  session(db, c.id, 'h1', utc(-30));
  msg(db, 'h1', 'user', utc(-30));
  const report = reports.collect(db, c.id, r.from, r.to);
  assert.equal(report.topServices[0].name, 'تنظيف الأسنان');
  assert.equal(report.topServices[0].count, 2);
  assert.equal(report.topServices[0].revenue, 400);
  assert.equal(report.hours.reduce((a, b) => a + b, 0), 1);
  assert.equal(report.channels[0].channel, 'chat');
});

test('the CSV export carries the summary, the days and the services', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920005');
  const r = range();
  session(db, c.id, 'z', utc(-10));
  msg(db, 'z', 'user', utc(-10));
  const csv = reports.csv(reports.collect(db, c.id, r.from, r.to));
  assert.match(csv, /المحادثات, 1/);
  assert.match(csv, /اليوم, المحادثات/);
  assert.match(csv, /الساعة, رسائل واردة/);
  assert.match(csv, /الخدمة, عدد الحجوزات/);
});

test('the owner view lists clinics busiest first', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920006');
  const b = clinic(db, 'عيادة الياسمين', 'yasmin', 'BS-920007');
  const r = range();
  session(db, a.id, 'a1', utc(-10));
  session(db, b.id, 'b1', utc(-10));
  session(db, b.id, 'b2', utc(-20));
  session(db, b.id, 'b3', utc(-30));
  const rows = reports.allClinics(db, r.from, r.to);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].business.id, b.id);
  assert.equal(rows[0].conversations, 3);
  assert.equal(rows[1].conversations, 1);
});

test('a thin window is flagged instead of pretending to show a trend', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-920008');
  const r = range();
  session(db, c.id, 'only', utc(-5));
  const report = reports.collect(db, c.id, r.from, r.to);
  assert.equal(report.thin, true);
  assert.equal(report.conversations, 1);
});
