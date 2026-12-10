'use strict';
// The audience number on the campaign screen has to be the number the clinic
// will actually reach, so a patient who cancels leaves the audience on her own.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const campaigns = require('../src/lib/campaigns');

const NOW = Date.parse('2026-12-09T09:00:00Z');

function clinic(db) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الحملة', 'aud', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-911001', 'سارة')`
  ).run().lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)').run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)').run(id, 'تنظيف', 200, 30).lastInsertRowid;
  return { id, doctor, service };
}

function patient(db, bizId, name, phone) {
  return db.prepare('INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, ?, ?, ?)')
    .run(bizId, name, phone, String(phone).replace(/\D/g, '')).lastInsertRowid;
}

function appointment(db, c, phone, when, status) {
  return db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, 'مريض', ?, ?, ?, ?)`
  ).run(c.id, c.doctor, c.service, phone, when, when, status || 'confirmed').lastInsertRowid;
}

test('العدد ينزل أول ما يلغي مريض موعده', () => {
  const db = open(':memory:');
  const c = clinic(db);
  patient(db, c.id, 'سارة', '0550000001');
  patient(db, c.id, 'نورة', '0550000002');
  patient(db, c.id, 'عبدالله', '0550000003');
  const sara = appointment(db, c, '0550000001', '2026-12-10 11:00', 'confirmed');
  appointment(db, c, '0550000002', '2026-12-12 09:30', 'confirmed');
  appointment(db, c, '0550000003', '2026-11-20 09:30', 'confirmed'); // past, not upcoming

  const filters = { upcomingDays: 7, now: NOW };
  assert.equal(campaigns.segment(db, c.id, filters).count, 2, 'المواعيد القادمة بس');

  // She cancels from her own page. Nothing else in the database changes.
  db.prepare("UPDATE bookings SET status = 'canceled' WHERE id = ?").run(sara);
  const after = campaigns.segment(db, c.id, filters);
  assert.equal(after.count, 1, 'العدد نزل بعد الإلغاء');
  assert.deepEqual(after.rows.map((r) => r.name), ['نورة']);
});

test('حجز ملغي من الأساس ما يدخل الشريحة، والحجز البعيد ما يدخل', () => {
  const db = open(':memory:');
  const c = clinic(db);
  patient(db, c.id, 'سارة', '0550000001');
  patient(db, c.id, 'نورة', '0550000002');
  appointment(db, c, '0550000001', '2026-12-10 11:00', 'canceled');
  appointment(db, c, '0550000002', '2027-03-01 11:00', 'confirmed');
  assert.equal(campaigns.segment(db, c.id, { upcomingDays: 7, now: NOW }).count, 0);
  assert.equal(campaigns.segment(db, c.id, { upcomingDays: 120, now: NOW }).count, 1);
});

test('الحملة تحتفظ بالشريحة اللي انبنت عليها', () => {
  const db = open(':memory:');
  const c = clinic(db);
  patient(db, c.id, 'سارة', '0550000001');
  // Stamped on the clinic's own clock: a fixed date in the fixture turns this
  // test red the day the suite runs past it.
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  appointment(db, c, '0550000001', soon + ' 11:00', 'confirmed');
  const saved = campaigns.create(db, c.id, { name: 'تذكير', message: 'أهلاً {{name}}', upcomingDays: '7' }, 'المالك');
  assert.equal(saved.filters.upcomingDays, 7);
  assert.equal(campaigns.segment(db, c.id, saved.filters).count, 1);
});
