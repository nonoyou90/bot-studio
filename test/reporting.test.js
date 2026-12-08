'use strict';
// The numbers board. Each figure is counted here by hand from rows this file
// wrote, so a definition that drifts breaks a test instead of quietly changing
// what a clinic owner reads.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const reporting = require('../src/lib/reporting');

const TZ = 'Asia/Riyadh';
const FROM = '2026-12-01';
const TO = '2026-12-31';

function clinic(db) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الأرقام', 'num', 'الرياض', '0112345678', '966501234567', ?, 'SAR', 'BS-690001', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const doc = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. نورة')").run(id).lastInsertRowid;
  const other = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. سارة')").run(id).lastInsertRowid;
  const svcA = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف', 200, 30)")
    .run(id).lastInsertRowid;
  const svcB = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'حشو', 500, 60)")
    .run(id).lastInsertRowid;
  return { id, doc, other, svcA, svcB };
}

function book(db, biz, opts) {
  return db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'chat', ?)`
  ).run(
    biz.id, opts.doctor || biz.doc, opts.service || biz.svcA, 'مريض', opts.phone || '966500000001',
    opts.start, opts.end || opts.start.slice(0, 11) + '10:30', opts.status, opts.created || '2026-11-20 09:00:00'
  ).lastInsertRowid;
}

function seed() {
  const db = open(':memory:');
  const biz = clinic(db);
  // A patient the clinic already knew, and a new one whose first booking is in
  // the window.
  book(db, biz, { start: '2026-11-10 10:00', status: 'completed', phone: '966500000001', created: '2026-11-01 09:00:00' });
  // Three visits that happened, one of them a no-show.
  book(db, biz, { start: '2026-12-05 10:00', status: 'confirmed', phone: '966500000001', created: '2026-12-03 10:00:00' });
  book(db, biz, { start: '2026-12-06 11:00', status: 'completed', phone: '966500000002', created: '2026-12-04 10:00:00' });
  book(db, biz, { start: '2026-12-07 12:00', status: 'no_show', phone: '966500000003', created: '2026-12-07 09:00:00' });
  // One cancelled in the window, and one hold that was never confirmed.
  book(db, biz, { start: '2026-12-08 13:00', status: 'cancelled', phone: '966500000004', created: '2026-12-01 10:00:00' });
  book(db, biz, { start: '2026-12-09 14:00', status: 'pending', phone: '966500000005', created: '2026-12-01 10:00:00' });
  // One outside the window, and one on the other doctor with a different price.
  book(db, biz, { start: '2027-01-05 10:00', status: 'confirmed', phone: '966500000006', created: '2026-12-20 10:00:00' });
  book(db, biz, { start: '2026-12-10 15:00', status: 'completed', doctor: biz.other, service: biz.svcB, phone: '966500000007', created: '2026-12-08 15:00:00' });
  return { db, biz };
}

test('الحجوزات: الملغاة والمعلّقة ما بيتحسبوش، واللي ما حضرش بيتحسب', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  // 3 + the second doctor's completed visit
  assert.equal(out.kpi.bookings, 4);
  assert.equal(out.kpi.noShow, 1);
  assert.equal(out.kpi.noShowRate, 25, 'one no-show out of four bookings');
  assert.equal(out.kpi.canceled, 1);
  assert.equal(out.kpi.cancelRate, 20, 'one cancelled out of four bookings plus one cancelled');
});

test('الملغي مش «لم يحضر»، واللي ما حضرش لسه حجز', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  assert.equal(out.kpi.noShow, 1, 'the cancelled booking is not counted as a no-show');
  const cancelled = db.prepare("SELECT * FROM bookings WHERE status = 'cancelled'").get();
  assert.ok(cancelled, 'the fixture really has a cancelled booking');
  assert.equal(out.kpi.bookings, 4, 'and the no-show is still inside the booking count');
});

test('المرضى الجدد: أول موعد ليهم، ومش أكتر من الحجوزات', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  // 002, 003 and 007 are first visits for their numbers. 001 had a November
  // visit so he is not new; 004's first visit was cancelled and 005's is still
  // a hold, so neither counts; 006's visit is in January, outside the window.
  assert.equal(out.kpi.newPatients, 3);
  assert.ok(out.kpi.newPatients <= out.kpi.bookings,
    'a new patient is one of the bookings counted above: ' + out.kpi.newPatients + ' of ' + out.kpi.bookings);
});

test('أكثر الساعات والأيام: من وقت الموعد نفسه', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  assert.equal(out.hours[10], 1);
  assert.equal(out.hours[11], 1);
  assert.equal(out.hours[12], 1);
  assert.equal(out.hours[15], 1);
  assert.equal(out.hours.reduce((a, b) => a + b, 0), 4, 'every counted booking lands in one hour');
  const total = out.weekdays.reduce((acc, day) => acc + day.count, 0);
  assert.equal(total, 4);
  // 2026-12-05 is a Saturday, so the busiest weekday list carries it.
  assert.equal(out.weekdays[6].count, 1);
});

test('الخدمات والإيراد: اللي ما حضرش مش إيراد', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  const clean = out.services.find((s) => s.name === 'تنظيف');
  assert.equal(clean.count, 3, 'confirmed, completed and the no-show');
  assert.equal(clean.revenue, 400, 'two visits at 200; the no-show is not revenue');
  const filling = out.services.find((s) => s.name === 'حشو');
  assert.equal(filling.count, 1);
  assert.equal(filling.revenue, 500);
});

test('طبيب بطبيب: حجوزاته، نسبة عدم الحضور، ومتوسط المدة قبل الموعد', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  const nora = out.doctors.find((d) => d.name === 'د. نورة');
  const sara = out.doctors.find((d) => d.name === 'د. سارة');
  assert.equal(nora.bookings, 3);
  assert.equal(nora.noShows, 1);
  assert.equal(nora.noShowRate, 33);
  // Two days, two days and an hour, and the same morning (three hours).
  assert.equal(nora.avgLeadDays, 1.4);
  assert.equal(sara.bookings, 1);
  assert.equal(sara.noShowRate, 0);
  assert.equal(sara.avgLeadDays, 2);
});

test('كل رقم معاه ملاحظة تقول بيحسب إيه وبيسيب إيه', () => {
  for (const key of ['bookings', 'noShow', 'canceled', 'newPatients', 'hours', 'weekdays', 'services', 'doctors']) {
    assert.ok(reporting.NOTES[key], 'note for ' + key);
    assert.ok(/[\u0600-\u06FF]/.test(reporting.NOTES[key]), key + ' note is Arabic');
  }
});

test('فترة فاضية: أصفار، مش أخطاء', () => {
  const { db, biz } = seed();
  const out = reporting.board(db, biz.id, '2025-01-01', '2025-01-31', TZ);
  assert.equal(out.kpi.bookings, 0);
  assert.equal(out.kpi.noShowRate, 0);
  assert.equal(out.kpi.cancelRate, 0);
  assert.equal(out.doctors.length, 0);
  assert.equal(out.services.length, 0);
});

/* ---------------- the sweep: one non-trivial fixture, counted by hand ------ */

// Everything the board can get wrong in one window: a cancelled visit, a
// no-show, a hold, a patient whose older visit is outside the range, and a
// doctor with no bookings at all. Each figure below is counted here by hand
// from the rows this test wrote, and the board has to say the same.
test('كل رقم في اللوحة يطابق عد يدوي على نفس الصفوف', () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const quiet = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. ليلى')").run(biz.id).lastInsertRowid;
  assert.ok(quiet, 'a doctor with no bookings exists');

  // inside the window
  book(db, biz, { start: '2026-12-02 09:00', status: 'completed', phone: '966500000011', created: '2026-11-30 09:00:00' });
  book(db, biz, { start: '2026-12-03 10:00', status: 'no_show', phone: '966500000012', created: '2026-12-02 10:00:00' });
  book(db, biz, { start: '2026-12-04 11:00', status: 'cancelled', phone: '966500000013', created: '2026-12-01 10:00:00' });
  book(db, biz, { start: '2026-12-05 12:00', status: 'pending', phone: '966500000014', created: '2026-12-01 10:00:00' });
  book(db, biz, { start: '2026-12-06 13:00', status: 'confirmed', phone: '966500000015', created: '2026-12-01 13:00:00' });
  // the same patient, an older visit outside the window: not a new patient
  book(db, biz, { start: '2026-09-01 09:00', status: 'completed', phone: '966500000015', created: '2026-08-30 09:00:00' });
  // a second visit for a patient who is new inside the window
  book(db, biz, { start: '2026-12-07 14:00', status: 'confirmed', phone: '966500000011', created: '2026-12-05 09:00:00' });

  const out = reporting.board(db, biz.id, FROM, TO, TZ);
  const rows = db.prepare("SELECT * FROM bookings WHERE substr(start_at,1,10) >= ? AND substr(start_at,1,10) <= ?").all(FROM, TO);
  const countedRows = rows.filter((r) => ['confirmed', 'completed', 'done', 'attended', 'no_show', 'noshow'].includes(r.status));
  const canceledRows = rows.filter((r) => ['canceled', 'cancelled'].includes(r.status));
  const noShowRows = countedRows.filter((r) => ['no_show', 'noshow'].includes(r.status));

  assert.equal(out.kpi.bookings, countedRows.length, 'bookings');
  assert.equal(out.kpi.canceled, canceledRows.length, 'cancellations');
  assert.equal(out.kpi.noShow, noShowRows.length, 'no-shows');
  assert.equal(out.kpi.bookings, 4, 'three visits that happened and one no-show');
  assert.equal(out.kpi.canceled, 1);
  assert.equal(out.kpi.noShow, 1);
  assert.equal(out.kpi.noShowRate, 25);
  assert.equal(out.kpi.cancelRate, 20, 'one cancellation in five scheduled visits');
  // 011 is new on 2 December and comes back on the 7th, so only the first visit
  // counts; 012 is new; 015 had a September visit so is not new.
  assert.equal(out.kpi.newPatients, 2);
  assert.equal(out.services.find((s) => s.name === 'تنظيف').count, 4);
  assert.equal(out.services.find((s) => s.name === 'تنظيف').revenue, 600, 'the no-show is not revenue');
  assert.equal(out.doctors.find((d) => d.name === 'د. ليلى'), undefined, 'a doctor with no bookings is not on the list');
  assert.equal(out.doctors.find((d) => d.name === 'د. نورة').bookings, 4);
  assert.equal(out.hours.reduce((a, b) => a + b, 0), 4);
  assert.equal(out.weekdays.reduce((a, d) => a + d.count, 0), 4);
});
