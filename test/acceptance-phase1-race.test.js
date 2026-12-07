'use strict';
// The offer expires in the same moment the patient answers.
//
// Two things happen at once: the sweep takes the offer back and hands the slot
// to the next patient, and the first patient's yes arrives. Whichever order
// they land in, exactly one patient may hold the slot, nobody is booked twice,
// and the patient whose offer had just expired is still answered: a clear
// message and the nearest real alternative, never the general assistant.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const waitlist = require('../src/lib/waitlist');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);
const A = '966500000031';
const B = '966500000032';

function fixture(serial) {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة السباق', ?, 'الرياض', '0112345678', '966501234567', ?, 'SAR', ?, 'سارة')`
  ).run('race-' + serial, TZ, 'BS-8300' + serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '00:00', '23:59');
  return { db, biz, doctor, service };
}

// A slot that is freed, with two patients waiting for it: the first holds the
// offer, the second is next in line.
function offeredToA(serial) {
  const f = fixture(serial);
  const booked = booking.createBooking(f.db, {
    businessId: f.biz, doctorId: f.doctor, serviceId: f.service,
    patientName: 'صاحب الموعد', patientPhone: '966500000039', date: tomorrow, time: '11:00',
  });
  assert.equal(booked.ok, true, 'the slot could be taken: ' + booked.error);
  [A, B].forEach((phone, i) => {
    waitlist.addEntry(f.db, f.biz, { name: 'منتظر ' + (i + 1), phone, serviceId: f.service, doctorId: f.doctor, source: 'staff' });
  });
  const out = booking.cancelBooking(f.db, booked.booking.id, f.biz, { noWaitlist: true });
  const freed = waitlist.recoverSlot(f.db, f.biz, out.booking);
  assert.equal(freed.offers.length, 1);
  assert.equal(freed.offers[0].patient_phone, A);
  f.db.prepare("UPDATE waitlist_offers SET expires_at = '2000-01-01 00:00:00' WHERE state = 'sent'").run();
  return { f, slot: booked.booking.start_at };
}

test('the sweep takes the offer back, and the yes arriving at that moment is still answered', () => {
  const { f, slot } = offeredToA('1');
  // The sweep wins the race: the offer is expired and the slot moves to B.
  const sweep = waitlist.expireDue(f.db, { now: Date.now() });
  assert.equal(sweep.expired.length, 1);
  assert.equal(sweep.offers[0].patient_phone, B);
  // A's yes lands now, on an offer that no longer exists as live.
  const reply = waitlist.handleReply(f.db, f.biz, A, 'نعم');
  assert.equal(reply.handled, true, 'a late yes is never handed to the general assistant');
  assert.equal(reply.kind, 'expired');
  assert.match(reply.replies[0], /انتهى وقت العرض/);
  // A is not booked into a slot that belongs to B.
  const aBookings = f.db.prepare("SELECT * FROM bookings WHERE patient_phone = ? AND status IN ('confirmed', 'pending')").all(A);
  assert.equal(aBookings.length, 0);
  // B still holds the slot, and only B.
  const live = f.db.prepare("SELECT * FROM waitlist_offers WHERE slot_start_at = ? AND state = 'sent'").all(slot);
  assert.equal(live.length, 1);
  assert.equal(live[0].patient_phone, B);
});

test('the yes wins the race, and the sweep right after it does not offer the slot again', () => {
  const { f, slot } = offeredToA('2');
  // This time the offer is still open when the yes arrives.
  f.db.prepare("UPDATE waitlist_offers SET expires_at = datetime('now', '+1 hour') WHERE state = 'sent'").run();
  const reply = waitlist.handleReply(f.db, f.biz, A, 'نعم');
  assert.equal(reply.handled, true);
  assert.equal(reply.kind, 'confirmed');
  const booked = f.db.prepare("SELECT * FROM bookings WHERE patient_phone = ? AND status = 'confirmed'").all(A);
  assert.equal(booked.length, 1, 'the patient who answered first gets the slot, once');
  // The sweep runs in the same moment, after the confirmation.
  const sweep = waitlist.expireDue(f.db, { now: Date.now() });
  assert.equal(sweep.expired.length, 0);
  assert.equal(sweep.offers.length, 0, 'a slot that is now booked is not offered to anyone else');
  const live = f.db.prepare("SELECT * FROM waitlist_offers WHERE slot_start_at = ? AND state = 'sent'").all(slot);
  assert.equal(live.length, 0);
});

test('two sweeps in the same moment expire one offer once and hand the slot to one patient', () => {
  const { f, slot } = offeredToA('3');
  const first = waitlist.expireDue(f.db, { now: Date.now() });
  const second = waitlist.expireDue(f.db, { now: Date.now() });
  assert.equal(first.expired.length, 1);
  assert.equal(second.expired.length, 0, 'the second sweep finds nothing left to expire');
  assert.equal(second.offers.length, 0, 'and does not offer the same slot twice');
  const live = f.db.prepare("SELECT * FROM waitlist_offers WHERE slot_start_at = ? AND state = 'sent'").all(slot);
  assert.equal(live.length, 1);
  assert.equal(live[0].patient_phone, B);
});

test('an offer that expired days ago does not hijack an ordinary message', () => {
  const { f } = offeredToA('4');
  waitlist.expireDue(f.db, { now: Date.now() });
  f.db.prepare("UPDATE waitlist_offers SET resolved_at = datetime('now', '-3 days') WHERE patient_phone = ?").run(A);
  const reply = waitlist.handleReply(f.db, f.biz, A, 'السلام عليكم');
  assert.equal(reply.handled, false, 'after a day the expired offer is history, not a live thread');
});
