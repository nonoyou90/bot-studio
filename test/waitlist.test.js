'use strict';
// Smart waitlist: a cancelled slot is offered to the waiting patients, the
// first to confirm takes it, and an offer that runs out moves to the next one.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const waitlist = require('../src/lib/waitlist');
const booking = require('../src/lib/booking');
const optout = require('../src/lib/optout');
const reports = require('../src/lib/reports');
const tools = require('../src/lib/tools');
const bot = require('../src/lib/bot');

function clinic(db, name, slug, serial) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  return { id, doctor, service };
}

function tomorrow() {
  return new Date(Date.now() + 86400000).toISOString().slice(0, 10);
}

// The clinic's own day: rows are stamped with datetime('now') and bucketed by
// the clinic timezone, so "today" must be that timezone's date too.
function clinicToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
}

// A confirmed appointment the clinic will later cancel.
function bookedSlot(db, c, time, phone) {
  const info = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'مريض ملغي', ?, ?, ?, 'confirmed', 'chat')`
  ).run(c.id, c.doctor, c.service, phone || '0550000001', tomorrow() + ' ' + time, tomorrow() + ' ' + time);
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(info.lastInsertRowid);
}

test('a cancelled slot is offered to one waiting patient at a time, oldest first', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930001');
  waitlist.addEntry(db, c.id, { name: 'سارة', phone: '0551111111', serviceId: c.service });
  waitlist.addEntry(db, c.id, { name: 'نورة', phone: '0552222222', serviceId: c.service });
  const booked = bookedSlot(db, c, '10:00');

  const result = booking.cancelBooking(db, booked.id, c.id);
  assert.equal(result.ok, true);
  const offers = result.recovery.offers;
  assert.equal(offers.length, 1, 'one patient at a time, never two on the same slot');
  assert.match(offers[0].message, /سارة/, 'the oldest patient is first');
  assert.match(offers[0].message, /1/, 'the message says how to confirm');
  assert.match(offers[0].message, /15 دقيقة/, 'the offer says how long it stays open');

  const entries = waitlist.listEntries(db, c.id);
  assert.deepEqual(entries.map((row) => row.state), ['offered', 'waiting']);

  // While that offer is live, the slot cannot go to a second patient.
  const second = waitlist.offerNext(db, c.id, {
    doctorId: c.doctor, serviceId: c.service, startAt: booked.start_at, endAt: booked.end_at,
  }, {});
  assert.deepEqual(second, [], 'no second offer while one is open');
  const again = booking.cancelBooking(db, booked.id, c.id);
  assert.equal(again.ok, false, 'the booking is already cancelled');
});

test('the patient holding the offer confirms and takes the freed slot', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930002');
  waitlist.addEntry(db, c.id, { name: 'سارة', phone: '0551111111', serviceId: c.service });
  waitlist.addEntry(db, c.id, { name: 'نورة', phone: '0552222222', serviceId: c.service });
  const booked = bookedSlot(db, c, '10:00');
  const offers = booking.cancelBooking(db, booked.id, c.id).recovery.offers;

  const confirmed = waitlist.confirmOffer(db, c.id, offers[0].id);
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.booking.source, 'waitlist');
  assert.equal(confirmed.booking.start_at, booked.start_at, 'the same freed slot');

  const entries = waitlist.listEntries(db, c.id);
  const byPhone = new Map(entries.map((row) => [row.phone_key, row.state]));
  assert.equal(byPhone.get('551111111'), 'booked');
  assert.equal(byPhone.get('552222222'), 'waiting', 'the second patient keeps his place');

  const again = waitlist.confirmOffer(db, c.id, offers[0].id);
  assert.equal(again.ok, false, 'a closed offer cannot be confirmed twice');
  const count = db.prepare("SELECT COUNT(*) c FROM bookings WHERE start_at = ? AND status = 'confirmed'").get(booked.start_at).c;
  assert.equal(count, 1, 'two patients can never take the same slot');
});

test('an offer that runs out moves to the next patient, and the slot stays bookable', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930003');
  for (const [name, phone] of [['سارة', '0551111111'], ['نورة', '0552222222'], ['هند', '0553333333'], ['ريم', '0554444444']]) {
    waitlist.addEntry(db, c.id, { name, phone, serviceId: c.service });
  }
  const booked = bookedSlot(db, c, '11:00');
  const first = booking.cancelBooking(db, booked.id, c.id).recovery.offers;
  assert.equal(first.length, 1, 'one patient at a time');
  assert.equal(first[0].patient_phone, '0551111111');

  // The first patient never answers: the offer expires and the slot moves on by
  // itself, to the next patient in line, one at a time.
  db.prepare("UPDATE waitlist_offers SET expires_at = '2000-01-01 00:00:00' WHERE state = 'sent'").run();
  const sweep = waitlist.expireDue(db, { now: Date.now() });
  assert.equal(sweep.expired.length, 1);
  assert.equal(sweep.offers.length, 1, 'the next patient gets the slot');
  assert.equal(sweep.offers[0].patient_phone, '0552222222');
  assert.equal(sweep.offers[0].slot_start_at, booked.start_at);

  const free = booking.getSlots(db, {
    businessId: c.id, doctorId: c.doctor, date: tomorrow(), durationMinutes: 30,
  });
  assert.equal(free.some((slot) => slot.time === '11:00'), true, 'nothing was booked, so the slot is open again');
});

test('opt-out and one offer a day keep a patient off the list', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930004');
  waitlist.addEntry(db, c.id, { name: 'سارة', phone: '0551111111', serviceId: c.service });
  waitlist.addEntry(db, c.id, { name: 'نورة', phone: '0552222222', serviceId: c.service });
  waitlist.addEntry(db, c.id, { name: 'هند', phone: '0553333333', serviceId: c.service });

  // سارة asked us to stop messaging her.
  optout.optOut(db, c.id, '0551111111', 'طلب العميل');

  const first = bookedSlot(db, c, '12:00', '0599999999');
  const firstOffers = booking.cancelBooking(db, first.id, c.id).recovery.offers;
  assert.equal(firstOffers.length, 1, 'one offer at a time');
  assert.equal(firstOffers.some((offer) => offer.patient_phone === '0551111111'), false, 'سارة is skipped because of the opt-out');
  assert.deepEqual(firstOffers.map((offer) => offer.patient_phone), ['0552222222']);

  // A second cancellation the same day: نورة already had her offer today, so the
  // next patient in line gets this one.
  const second = bookedSlot(db, c, '13:00', '0599999999');
  const secondOffers = booking.cancelBooking(db, second.id, c.id).recovery.offers;
  assert.deepEqual(secondOffers.map((offer) => offer.patient_phone), ['0553333333'], 'nobody gets more than one offer a day');

  const fourth = waitlist.addEntry(db, c.id, { name: 'ريم', phone: '0554444444', serviceId: c.service });
  assert.equal(fourth.ok, true);
  const third = bookedSlot(db, c, '14:00', '0599999999');
  const thirdOffers = booking.cancelBooking(db, third.id, c.id).recovery.offers;
  assert.deepEqual(thirdOffers.map((offer) => offer.patient_phone), ['0554444444'], 'the new patient is next in line');
});

test('two declines and we stop offering to that patient', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930004');
  const added = waitlist.addEntry(db, c.id, { name: 'هند', phone: '0553333333', serviceId: c.service });

  const first = waitlist.offerNow(db, c.id, added.entry.id);
  assert.equal(first.ok, true);
  const declined = waitlist.declineOffer(db, c.id, first.offer.id, { noNext: true });
  assert.equal(declined.ok, true);
  let entry = waitlist.listEntries(db, c.id).find((row) => row.id === added.entry.id);
  assert.equal(entry.declines, 1);
  assert.equal(entry.state, 'waiting', 'one decline keeps the patient on the list');

  const second = waitlist.offerNow(db, c.id, added.entry.id);
  assert.equal(second.ok, true);
  waitlist.declineOffer(db, c.id, second.offer.id, { noNext: true });
  entry = waitlist.listEntries(db, c.id).find((row) => row.id === added.entry.id);
  assert.equal(entry.declines, 2);
  assert.equal(entry.state, 'declined', 'two declines and we stop offering');

  const third = waitlist.offerNow(db, c.id, added.entry.id);
  assert.equal(third.ok, true, 'staff can still offer by hand if the patient asks again');
});

test('the patient answers the offer from the chat and gets the booking back', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930005');
  waitlist.addEntry(db, c.id, { name: 'سارة', phone: '0551111111', serviceId: c.service });
  const booked = bookedSlot(db, c, '15:00');
  booking.cancelBooking(db, booked.id, c.id);

  const other = waitlist.handleReply(db, c.id, '0559999999', '1');
  assert.equal(other.handled, false, 'a stranger saying "1" is not answering an offer');

  const replied = waitlist.handleReply(db, c.id, '0551111111', '1');
  assert.equal(replied.handled, true);
  assert.equal(replied.kind, 'confirmed');
  assert.match(replied.replies[0], /تم حجز الموعد/);
  assert.match(replied.replies[0], /15:00|٣:٠٠|3:00/, 'the confirmed time is in the reply');
});

test('a handoff carries the service, the times offered, the choice and the follow-up', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930006');
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(c.id);
  const sessionId = bot.createSession(db, c.id);
  bot.addMessage(db, sessionId, 'user', 'أبغى موعد تنظيف');
  const state = {
    sessionId,
    customer_name: 'سارة',
    customer_phone: '0551111111',
    booking: { serviceId: c.service, slots: ['09:00', '09:30', '10:00'], date: tomorrow(), time: '09:30' },
  };
  const result = tools.runTool(db, biz, state, 'handoff_to_human', {
    reason: 'يبي تأكيد الموظف على السعر',
    question: 'أبغى موعد تنظيف',
  });
  assert.equal(result.ok, true);

  const handoff = db.prepare('SELECT * FROM handoffs WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(sessionId);
  assert.equal(handoff.service_name, 'تنظيف الأسنان');
  assert.match(handoff.suggested_times, /9:00 ص/);
  assert.ok(handoff.patient_choice, 'the choice the patient made is recorded');
  assert.equal(handoff.followup, 'يبي تأكيد الموظف على السعر');
});

test('the reports count what came from chat, what came back, and what converted', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930007');
  const today = clinicToday();

  // Two conversations, one of them ends in a booking.
  db.prepare("INSERT INTO chat_sessions (id, business_id, customer_phone, status, created_at) VALUES ('s1', ?, '0551111111', 'done', datetime('now'))").run(c.id);
  db.prepare("INSERT INTO chat_sessions (id, business_id, customer_phone, status, created_at) VALUES ('s2', ?, '0552222222', 'open', datetime('now'))").run(c.id);

  const insert = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, datetime('now'))`
  );
  insert.run(c.id, c.doctor, c.service, 'سارة', '0551111111', tomorrow() + ' 09:00', tomorrow() + ' 09:30', 'chat');
  insert.run(c.id, c.doctor, c.service, 'نورة', '0553333333', tomorrow() + ' 10:00', tomorrow() + ' 10:30', 'waitlist');

  const report = reports.collect(db, c.id, today, today);
  assert.equal(report.selling.chatConfirmed, 1);
  assert.equal(report.selling.recovered, 1);
  assert.equal(report.selling.recoveredValue, 200, 'valued at the service price, as an estimate');
  assert.equal(report.selling.enquiries, 2);
  assert.equal(report.selling.enquiriesBooked, 1);
  assert.equal(report.selling.conversionPct, 50);
  assert.equal(report.selling.estimated, true);

  const csv = reports.csv(report);
  assert.match(csv, /مواعيد رجعت بعد إلغاء, 1/);
});
