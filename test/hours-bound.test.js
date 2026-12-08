'use strict';
// The clinic's hours are the outer bound for every slot. A doctor's hours say
// when that doctor sits, never when the door is open.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const { getSlots, hoursOutsideClinic } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const NOW = { date: today, time: '06:00' };

function fixture(opts) {
  const o = opts || {};
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة اختبار', 'test', 'الرياض', '0111111111', '966500000000', 'Asia/Riyadh', 'SAR', 'BS-999999')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'تقويم').lastInsertRowid;
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) {
    if (o.closedWeekday === wd) bizHours.run(biz, wd, 0, '09:00', '21:00');
    else bizHours.run(biz, wd, 1, o.open || '09:00', o.close || '21:00');
  }
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) {
    docHours.run(doctor, wd, o.doctorOpen || '08:00', o.doctorClose || '22:00');
  }
  return { db, biz, service, doctor };
}

test('ما فيه موعد قبل الفتح ولا بعد الإغلاق، ولا يوم من أيام الأسبوع', () => {
  const { db, biz, doctor } = fixture();
  for (let i = 0; i < 7; i++) {
    const date = addDays(today, i);
    const slots = getSlots(db, { businessId: biz, doctorId: doctor, date, durationMinutes: 30, nowOverride: NOW });
    for (const slot of slots) {
      assert.ok(slot.time >= '09:00', `موعد قبل الفتح: ${date} ${slot.time}`);
      assert.ok(slot.end <= '21:00', `موعد بعد الإغلاق: ${date} ${slot.time}-${slot.end}`);
    }
  }
});

test('دوام الدكتور الطويل ينقصّه دوام العيادة، ما يزيده', () => {
  // doctor 08:00-22:00 inside a clinic that opens 10:00 and closes 14:00
  const { db, biz, doctor } = fixture({ open: '10:00', close: '14:00' });
  const slots = getSlots(db, { businessId: biz, doctorId: doctor, date: addDays(today, 1), durationMinutes: 30, nowOverride: NOW });
  assert.deepStrictEqual(slots.map((s) => s.time), ['10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30']);
});

test('يوم إجازة العيادة ما فيه ولا موعد', () => {
  const tomorrow = addDays(today, 1);
  const { db, biz, doctor } = fixture({ closedWeekday: new Date(tomorrow + 'T12:00:00Z').getUTCDay() });
  assert.deepStrictEqual(getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW }), []);
});

test('إجازة مسجّلة (عيد أو يوم مقفل) تسكّر اليوم كله', () => {
  const tomorrow = addDays(today, 1);
  const { db, biz, doctor } = fixture();
  db.prepare('INSERT INTO days_off (business_id, date) VALUES (?, ?)').run(biz, tomorrow);
  assert.deepStrictEqual(getSlots(db, { businessId: biz, doctorId: doctor, date: tomorrow, durationMinutes: 30, nowOverride: NOW }), []);
});

test('الحرس: دوام دكتور خارج دوام العيادة ينكشف', () => {
  const good = fixture({ doctorOpen: '09:00', doctorClose: '21:00' });
  assert.deepStrictEqual(hoursOutsideClinic(good.db, good.biz), []);

  const bad = fixture(); // doctor 08:00-22:00, clinic 09:00-21:00
  const rows = hoursOutsideClinic(bad.db, bad.biz);
  assert.strictEqual(rows.length, 7, 'لازم ينكشف كل يوم فيه دوام خارج دوام العيادة');

  const closedDay = fixture({ closedWeekday: 5 });
  assert.ok(hoursOutsideClinic(closedDay.db, closedDay.biz).length >= 1, 'دوام يوم مقفل لازم ينكشف');
});

test('بيانات العرض التجريبي: ولا دكتور برّا دوام العيادة', () => {
  const demo = require('../src/lib/demo');
  const db = open(':memory:');
  demo.seed(db);
  const biz = db.prepare('SELECT id FROM businesses LIMIT 1').get();
  assert.ok(biz, 'العيادة التجريبية ما انبنت');
  assert.deepStrictEqual(hoursOutsideClinic(db, biz.id).map((r) => r.doctor_name + ' يوم ' + r.weekday), []);
});
