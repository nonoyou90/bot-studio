'use strict';
// The clock is pinned to 18:00 on Wednesday 9 December in Riyadh. These clinics
// work 09:00 to 12:00, so the pinned hour is after today's hours: the soonest
// free slot is tomorrow at 09:00, which is what the offers below are about.
process.env.BOT_CLOCK = '2026-12-09T18:00:00+03:00';
// A yes that arrives after the slot is gone.
//
// The patient read the offer, decided, and by the time the yes came back
// somebody else had taken the time. He must not be dropped, must not be double
// booked, and must not be told "soon" and then hear nothing: he gets the next
// time that matches, or his place at the front of the queue back.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const waitlist = require('../src/lib/waitlist');
const { nowParts, addDays, AR_WEEKDAYS, weekdayOf } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);
const PATIENT = '966500000777';

function fixture(hoursRows) {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة السباق', 'race', 'الرياض', 'حي', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-920001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)')
    .run(biz, 'د. نورة').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (const row of hoursRows || [[0, '09:00', '12:00'], [1, '09:00', '12:00'], [2, '09:00', '12:00'], [3, '09:00', '12:00'], [4, '09:00', '12:00'], [5, '09:00', '12:00'], [6, '09:00', '12:00']]) {
    hours.run(doctor, row[0], row[1], row[2]);
  }
  return { db, biz, svc, doctor };
}

// A booking that is cancelled frees its slot, and the queue takes it from there.
function offerFor(db, biz, svc, doctor, date, time) {
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'صاحب الموعد', patientPhone: '0503333333', date, time,
  });
  assert.strictEqual(made.ok, true, 'the slot could be taken: ' + made.error);
  const out = booking.cancelBooking(db, made.booking.id, biz, { noWaitlist: true });
  assert.strictEqual(out.ok, true);
  const freed = waitlist.recoverSlot(db, biz, out.booking);
  assert.strictEqual(freed.ok, true);
  assert.strictEqual(freed.offers.length, 1, 'the freed slot was offered to the queue');
  return freed.offers[0];
}

function take(db, biz, svc, doctor, date, time, phone) {
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'واحد ثاني', patientPhone: phone || '0504444444', date, time,
  });
  assert.strictEqual(made.ok, true, 'the slot went to someone else: ' + made.error);
  return made;
}

test('الموعد اللي انحجز قبل الرد: المريض ياخذ أقرب موعد ثاني يناسبه', () => {
  const { db, biz, svc, doctor } = fixture();
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: PATIENT, serviceId: svc, doctorId: doctor, source: 'staff' });
  const offer = offerFor(db, biz, svc, doctor, tomorrow, '10:00');
  take(db, biz, svc, doctor, tomorrow, '10:00');

  const reply = waitlist.handleReply(db, biz, PATIENT, 'نعم');
  assert.strictEqual(reply.handled, true);
  assert.strictEqual(reply.kind, 'moved');
  assert.match(reply.replies[0], /انحجز قبلك/);
  assert.match(reply.replies[0], /ما حجزته لك على موعد محجوز/);
  assert.match(reply.replies[1], /موعد فاضي/);

  const fresh = db.prepare("SELECT * FROM waitlist_offers WHERE state = 'sent'").get();
  assert.ok(fresh, 'a new offer is live');
  assert.notStrictEqual(fresh.slot_start_at, offer.slot_start_at);
  assert.strictEqual(fresh.slot_start_at, tomorrow + ' 09:00', 'the soonest free slot that matches him');
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM bookings WHERE patient_phone = ?').get(PATIENT).c, 0,
    'nothing was booked on a taken slot');
});

test('ما فيه موعد بديل: يقول له بصراحة ويرجّعه أول القائمة', () => {
  const weekday = weekdayOf(tomorrow);
  // The clinic only works one half hour a week, so there is exactly one slot
  // to lose and no second one to hand over.
  const { db, biz, svc, doctor } = fixture([[weekday, '09:00', '09:30']]);
  waitlist.addEntry(db, biz, {
    name: 'منتظر', phone: PATIENT, serviceId: svc, doctorId: doctor,
    preferredDays: AR_WEEKDAYS[weekday], source: 'staff',
  });
  offerFor(db, biz, svc, doctor, tomorrow, '09:00');
  take(db, biz, svc, doctor, tomorrow, '09:00');
  // The same weekday for the next four weeks, so the search finds nothing.
  for (const weeks of [1, 2, 3, 4]) take(db, biz, svc, doctor, addDays(tomorrow, weeks * 7), '09:00', '050555555' + weeks);

  const reply = waitlist.handleReply(db, biz, PATIENT, 'نعم');
  assert.strictEqual(reply.handled, true);
  assert.strictEqual(reply.kind, 'failed');
  assert.match(reply.replies[0], /انحجز قبلك/);
  assert.match(reply.replies[0], /أول قائمة الانتظار/);

  const entry = db.prepare('SELECT * FROM waitlist').get();
  assert.strictEqual(entry.state, 'waiting', 'he stays in the queue');
  assert.strictEqual(entry.priority, 1, 'and goes to the front of it');
});

test('اللي خسر السباق يتقدّم على الأقدم منه في القائمة', () => {
  const { db, biz, svc, doctor } = fixture();
  const older = waitlist.addEntry(db, biz, { name: 'أقدم', phone: '966500000888', serviceId: svc, doctorId: doctor, source: 'staff' });
  const loser = waitlist.addEntry(db, biz, { name: 'خسر السباق', phone: PATIENT, serviceId: svc, doctorId: doctor, source: 'staff' });
  db.prepare("UPDATE waitlist SET priority = 1 WHERE id = ?").run(loser.entry.id);

  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'صاحب الموعد', patientPhone: '0503333333', date: tomorrow, time: '10:00',
  });
  const out = booking.cancelBooking(db, made.booking.id, biz, { noWaitlist: true });
  const freed = waitlist.recoverSlot(db, biz, out.booking);
  assert.strictEqual(freed.ok, true);
  assert.ok(freed.offers.length >= 1);
  assert.strictEqual(freed.offers[0].patient_phone, PATIENT, 'the front of the queue, not the oldest row');
  assert.ok(older.entry.id);
});
