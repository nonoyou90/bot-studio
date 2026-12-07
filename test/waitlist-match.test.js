'use strict';
// The waitlist only offers a slot the patient asked for.
//
// A freed slot offered to someone who said "Wednesdays only" is worse than no
// offer: the patient has to turn it down, the slot sits, and the next patient in
// line never hears about it. These tests stand on a known day and check the
// filter, then check that a yes outside business hours is a hold.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const waitlist = require('../src/lib/waitlist');
const booking = require('../src/lib/booking');
const { nowParts, addDays, weekdayOf, AR_WEEKDAYS } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const day = addDays(today, 1);
const weekday = Number(weekdayOf(day));
const otherWeekday = (weekday + 3) % 7;

function clinic(opts) {
  const o = opts || {};
  const db = open(':memory:');
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة النخيل', 'nakheel', 'الرياض', '0112345678', '966501234567', ?, 'SAR', 'BS-660001', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(id, 'د. نورة').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  // Closed right now means today's window is behind us, not that the clinic has
  // no hours: the freed slot is tomorrow, so tomorrow still has to be bookable.
  const nowWeekday = Number(nowParts(TZ).weekday);
  for (let wd = 0; wd < 7; wd += 1) {
    const shut = Boolean(o.closed) && wd === nowWeekday;
    hours.run(doctor, wd, shut ? '00:00' : '09:00', shut ? '00:01' : '21:00');
  }
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  db.prepare("INSERT INTO subscriptions (business_id, plan_key, status) VALUES (?, 'pro', 'active')").run(id);
  return { db, id, doctor, service };
}

// A freed slot, as a cancellation leaves it.
function freed(db, c, time) {
  const info = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'ملغي', '0550000009', ?, ?, 'cancelled', 'chat')`
  ).run(c.id, c.doctor, c.service, day + ' ' + time, day + ' ' + time);
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(info.lastInsertRowid);
}

test('a patient who asked for another day is not offered this one', () => {
  const c = clinic();
  waitlist.addEntry(c.db, c.id, {
    name: 'سارة', phone: '0551111111', serviceId: c.service,
    preferredDays: AR_WEEKDAYS[otherWeekday],
  });
  const out = waitlist.recoverSlot(c.db, c.id, freed(c.db, c, '10:00'));
  assert.equal(out.offers.length, 0, 'a slot on the wrong day was offered');
});

test('a patient who asked for this day is offered it', () => {
  const c = clinic();
  waitlist.addEntry(c.db, c.id, {
    name: 'نورة', phone: '0552222222', serviceId: c.service,
    preferredDays: AR_WEEKDAYS[weekday],
  });
  const out = waitlist.recoverSlot(c.db, c.id, freed(c.db, c, '10:00'));
  assert.equal(out.offers.length, 1);
  assert.equal(out.offers[0].patient_name, 'نورة');
});

test('a patient who asked for the evening is not offered a morning slot', () => {
  const c = clinic();
  waitlist.addEntry(c.db, c.id, {
    name: 'هند', phone: '0553333333', serviceId: c.service,
    preferredTimes: 'بعد العصر',
  });
  const out = waitlist.recoverSlot(c.db, c.id, freed(c.db, c, '10:00'));
  assert.equal(out.offers.length, 0, 'a morning slot was offered to an evening patient');

  const evening = waitlist.recoverSlot(c.db, c.id, freed(c.db, c, '18:00'));
  assert.equal(evening.offers.length, 1, 'an evening slot was not offered to an evening patient');
});

test('a patient who named no time is offered any free slot', () => {
  const c = clinic();
  waitlist.addEntry(c.db, c.id, { name: 'لمى', phone: '0554444444', serviceId: c.service });
  const out = waitlist.recoverSlot(c.db, c.id, freed(c.db, c, '10:00'));
  assert.equal(out.offers.length, 1);
});

test('a yes outside business hours is a hold, not a promise', () => {
  const c = clinic({ closed: true });
  assert.equal(booking.closedNow(c.db, c.id), true);
  waitlist.addEntry(c.db, c.id, { name: 'ريم', phone: '0555555555', serviceId: c.service });
  const out = waitlist.recoverSlot(c.db, c.id, freed(c.db, c, '10:00'));
  assert.equal(out.offers.length, 1);
  const reply = waitlist.handleReply(c.db, c.id, '0555555555', 'نعم', {});
  assert.equal(reply.kind, 'confirmed');
  const made = c.db.prepare('SELECT * FROM bookings WHERE business_id = ? AND status = ?').get(c.id, 'pending');
  assert.ok(made, 'the appointment was confirmed while the clinic was shut');
  assert.ok(reply.replies.join(' ').includes('يثبّت'), 'the patient was not told a person will confirm');
});
