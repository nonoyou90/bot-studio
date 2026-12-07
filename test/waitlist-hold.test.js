'use strict';
// A held booking is not a free slot.
//
// A booking in "بحاجة تأكيد" owns its time until the morning shift confirms it
// or lets it go. The waitlist may only offer that time once the hold is
// released or cancelled, and then it is an ordinary freed slot.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const waitlist = require('../src/lib/waitlist');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الحجز المعلّق', 'hold', 'الرياض', 'حي', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-910001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)')
    .run(biz, 'د. نورة').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '12:00');
  return { db, biz, svc, doctor };
}

function holdAt(db, biz, svc, doctor, time, phone) {
  const out = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'مريض الليل', patientPhone: phone || '0501111111',
    date: tomorrow, time, hold: true,
  });
  assert.strictEqual(out.ok, true, 'the hold could be taken: ' + out.error);
  return out;
}

test('موعد معلّق ما ينعرض على قائمة الانتظار', () => {
  const { db, biz, svc, doctor } = fixture();
  const held = holdAt(db, biz, svc, doctor, '10:00');
  assert.strictEqual(held.booking.status, 'pending');
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: '966500000999', serviceId: svc, doctorId: doctor, source: 'staff' });

  const offers = waitlist.offerNext(db, biz, {
    doctorId: doctor, serviceId: svc,
    startAt: tomorrow + ' 10:00', endAt: tomorrow + ' 10:30',
  });
  assert.deepStrictEqual(offers, [], 'the held time is not a slot to give away');
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM waitlist_offers').get().c, 0);
});

test('الموعد المعلّق ما ينحجز مرتين', () => {
  const { db, biz, svc, doctor } = fixture();
  holdAt(db, biz, svc, doctor, '10:00');
  const second = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'مريض ثاني', patientPhone: '0502222222', date: tomorrow, time: '10:00',
  });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.error, 'slot_unavailable');
});

test('الحجز المعلّق اللي ينتهي وقته يرجّع الموعد لقائمة الانتظار', async () => {
  const { db, biz, svc, doctor } = fixture();
  const held = holdAt(db, biz, svc, doctor, '11:00');
  db.prepare("UPDATE bookings SET created_at = datetime('now', '-13 hours') WHERE id = ?").run(held.booking.id);
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: '966500000999', serviceId: svc, doctorId: doctor, source: 'staff' });

  const out = await booking.holdSweep(db, biz, { send: async () => ({ ok: true }) });
  assert.strictEqual(out.released.length, 1);
  assert.strictEqual(db.prepare('SELECT status FROM bookings WHERE id = ?').get(held.booking.id).status, 'released');

  const offer = db.prepare('SELECT * FROM waitlist_offers').get();
  assert.ok(offer, 'the released time was offered');
  assert.strictEqual(offer.slot_start_at, tomorrow + ' 11:00');
  assert.strictEqual(offer.patient_phone, '966500000999');
});

test('الموعد المنتهي ما ينعرض على نفس المريض اللي كان معلّقاً عليه', async () => {
  const { db, biz, svc, doctor } = fixture();
  const held = holdAt(db, biz, svc, doctor, '11:00', '0501111111');
  db.prepare("UPDATE bookings SET created_at = datetime('now', '-13 hours') WHERE id = ?").run(held.booking.id);
  waitlist.addEntry(db, biz, { name: 'مريض الليل', phone: '0501111111', serviceId: svc, doctorId: doctor, source: 'chat' });

  await booking.holdSweep(db, biz, { send: async () => ({ ok: true }) });
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM waitlist_offers').get().c, 0,
    'his own released time is not a new offer to him');
});
