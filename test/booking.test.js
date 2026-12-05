'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const { getSlots, createBooking, cancelBooking } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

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
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  return { db, biz, service, doctor };
}

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);
const NOW = { date: today, time: '07:00' };

test('المواعيد تتحسب من دوام الدكتور ومدة الخدمة', () => {
  const { db, biz, doctor } = fixture();
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW });
  assert.deepStrictEqual(slots.map((s) => s.time), ['09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  const longSlots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 60, nowOverride: NOW });
  assert.deepStrictEqual(longSlots.map((s) => s.time), ['09:00', '10:00', '11:00']);
});

test('الحجز ياخذ الموعد من القائمة', () => {
  const { db, biz, service, doctor } = fixture();
  const res = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'محمد',
    patientPhone: '0551234567', date: tomorrow, time: '10:00', nowOverride: NOW,
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.booking.start_at, `${tomorrow} 10:00`);
  assert.strictEqual(res.booking.end_at, `${tomorrow} 10:30`);
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW });
  assert.ok(!slots.some((s) => s.time === '10:00'), 'الموعد المحجوز لازم يختفي');
});

test('نفس الموعد لنفس الدكتور يترفض مرتين', () => {
  const { db, biz, service, doctor } = fixture();
  const args = {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'أول',
    patientPhone: '0500000001', date: tomorrow, time: '09:30', nowOverride: NOW,
  };
  assert.strictEqual(createBooking(db, args).ok, true);
  const second = createBooking(db, { ...args, patientName: 'ثاني', patientPhone: '0500000002' });
  assert.strictEqual(second.ok, false);
  assert.ok(['slot_unavailable', 'slot_taken'].includes(second.error));
  const count = db.prepare('SELECT COUNT(*) c FROM bookings WHERE status = ?').get('confirmed').c;
  assert.strictEqual(count, 1);
});

test('الحجز على وقت طويل يمنع الأوقات اللي تتقاطع معه', () => {
  const { db, biz, doctor } = fixture();
  const longService = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تبييض', 900, 60).lastInsertRowid;
  assert.strictEqual(createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: longService, patientName: 'سعد',
    patientPhone: '0500000003', date: tomorrow, time: '10:00', nowOverride: NOW,
  }).ok, true);
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW });
  assert.ok(!slots.some((s) => s.time === '10:30'), '10:30 داخل الحجز الطويل');
  assert.ok(slots.some((s) => s.time === '11:00'), '11:00 لسه فاضي');
});

test('يوم الإجازة يقفل المواعيد', () => {
  const { db, biz, doctor } = fixture();
  db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, ?, ?, ?)')
    .run(biz, doctor, tomorrow, 'إجازة');
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW });
  assert.deepStrictEqual(slots, []);
});

test('إجازة العيادة كلها تقفل كل الدكاترة', () => {
  const { db, biz, doctor } = fixture();
  db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, NULL, ?, ?)')
    .run(biz, tomorrow, 'عيد');
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW });
  assert.deepStrictEqual(slots, []);
});

test('الأوقات اللي راحت من اليوم ما تظهر', () => {
  const { db, biz, doctor } = fixture();
  const slots = getSlots(db, {
    businessId: biz, doctorId: doctor, date: today, durationMinutes: 30,
    nowOverride: { date: today, time: '10:15' },
  });
  assert.deepStrictEqual(slots.map((s) => s.time), ['10:30', '11:00', '11:30']);
});

test('الإلغاء يرجّع الموعد للقائمة', () => {
  const { db, biz, service, doctor } = fixture();
  const res = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'منال',
    patientPhone: '0500000004', date: tomorrow, time: '11:00', nowOverride: NOW,
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(cancelBooking(db, res.booking.id, biz).ok, true);
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW });
  assert.ok(slots.some((s) => s.time === '11:00'));
});

test('ما ينفع تحجز خدمة من عيادة ثانية', () => {
  const { db, biz, doctor } = fixture();
  const otherBiz = db.prepare(
    `INSERT INTO businesses (name, slug, timezone, currency, serial) VALUES ('ثانية', 'other', 'Asia/Riyadh', 'SAR', 'BS-888888')`
  ).run().lastInsertRowid;
  const otherService = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(otherBiz, 'خدمة غريبة', 100, 30).lastInsertRowid;
  const res = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: otherService, patientName: 'x',
    patientPhone: '0500000005', date: tomorrow, time: '09:00', nowOverride: NOW,
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.error, 'service_not_found');
});
