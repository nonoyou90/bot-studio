'use strict';
// Phase one acceptance tests, from the owner's own list: the overnight hold, the
// waitlist offers, overlapping appointments of different lengths, doctor hours,
// leave and deactivation, and a connection that dies after the booking is saved.
//
// Every case here runs against the real functions and a real database. Nothing
// is asserted from a screen existing.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const waitlist = require('../src/lib/waitlist');
const notifications = require('../src/lib/notifications');
const { nowParts, addDays, weekdayOf, toMinutes } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

function fixture(serial) {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الاختبار', ?, 'الرياض', '0112345678', '966501234567', ?, 'SAR', ?, 'سارة')`
  ).run('p1-' + (serial || '1'), TZ, serial || 'BS-810001').lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const long = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'زراعة', 3000, 60).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '21:00');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(biz, 'أم عبدالله', '0112345678');
  return { db, biz, doctor, service, long };
}

function book(db, f, opts) {
  return booking.createBooking(db, Object.assign({
    businessId: f.biz, doctorId: f.doctor, serviceId: f.service,
    patientName: 'مريض', patientPhone: '966500000001', date: tomorrow, time: '10:00',
  }, opts || {}));
}

/* ---------------- overlapping appointments ---------------- */

test('two appointments of different lengths may not overlap for the same doctor', () => {
  const f = fixture('ov1');
  const first = book(f.db, f, { serviceId: f.long, time: '10:00' }); // 10:00 - 11:00
  assert.equal(first.ok, true);
  // A 30-minute appointment that starts inside the hour is not offered at all.
  const inside = book(f.db, f, { time: '10:30' });
  assert.equal(inside.ok, false);
  assert.equal(inside.error, 'slot_unavailable');
  // Nor can a raw insert sneak one in: the database refuses it.
  assert.throws(() => {
    f.db.prepare(
      `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
       VALUES (?, ?, ?, 'متسلل', '966500000009', ?, ?, 'confirmed', 'chat')`
    ).run(f.biz, f.doctor, f.service, tomorrow + ' 10:15', tomorrow + ' 10:45');
  }, /slot_overlap/);
});

test('back-to-back appointments are not an overlap', () => {
  const f = fixture('ov2');
  assert.equal(book(f.db, f, { time: '10:00' }).ok, true); // 10:00 - 10:30
  assert.equal(book(f.db, f, { time: '10:30', patientPhone: '966500000002' }).ok, true);
  assert.equal(f.db.prepare('SELECT COUNT(*) c FROM bookings').get().c, 2);
});

test('moving an appointment onto an occupied time leaves the original in place', () => {
  const f = fixture('ov3');
  const first = book(f.db, f, { time: '10:00' });
  book(f.db, f, { serviceId: f.long, time: '12:00', patientPhone: '966500000003' }); // 12:00 - 13:00
  const moved = booking.rescheduleBooking(f.db, {
    businessId: f.biz, bookingId: first.booking.id, doctorId: f.doctor, date: tomorrow, time: '12:30',
  });
  assert.equal(moved.ok, false);
  const row = f.db.prepare('SELECT start_at FROM bookings WHERE id = ?').get(first.booking.id);
  assert.equal(row.start_at, tomorrow + ' 10:00');
});

/* ---------------- waitlist: one at a time, late replies ---------------- */

test('a freed slot goes to one patient at a time, and the next gets it on expiry', () => {
  const f = fixture('wl1');
  const booked = book(f.db, f, { time: '11:00' });
  ['966500000011', '966500000012', '966500000013'].forEach((phone, i) => {
    waitlist.addEntry(f.db, f.biz, { name: 'منتظر ' + (i + 1), phone, serviceId: f.service, doctorId: f.doctor, source: 'staff' });
  });
  const out = booking.cancelBooking(f.db, booked.booking.id, f.biz, { noWaitlist: true });
  const freed = waitlist.recoverSlot(f.db, f.biz, out.booking);
  assert.equal(freed.offers.length, 1, 'one patient at a time');
  assert.equal(freed.offers[0].patient_phone, '966500000011');

  f.db.prepare("UPDATE waitlist_offers SET expires_at = '2000-01-01 00:00:00' WHERE state = 'sent'").run();
  const sweep = waitlist.expireDue(f.db, { now: Date.now() });
  assert.equal(sweep.expired.length, 1);
  assert.equal(sweep.offers.length, 1);
  assert.equal(sweep.offers[0].patient_phone, '966500000012');
  assert.equal(sweep.offers[0].slot_start_at, booked.booking.start_at);
});

test('a reply after the offer expired gets a clear answer and the nearest alternative', () => {
  const f = fixture('wl2');
  const booked = book(f.db, f, { time: '11:00' });
  const phone = '966500000021';
  waitlist.addEntry(f.db, f.biz, { name: 'منتظر', phone, serviceId: f.service, doctorId: f.doctor, source: 'staff' });
  const out = booking.cancelBooking(f.db, booked.booking.id, f.biz, { noWaitlist: true });
  waitlist.recoverSlot(f.db, f.biz, out.booking);
  f.db.prepare("UPDATE waitlist_offers SET expires_at = '2000-01-01 00:00:00' WHERE state = 'sent'").run();

  const reply = waitlist.handleReply(f.db, f.biz, phone, 'نعم');
  assert.equal(reply.handled, true, 'a late reply is never left unanswered');
  assert.equal(reply.kind, 'expired');
  assert.ok(reply.replies.length >= 1);
  assert.match(reply.replies[0], /انتهى وقت العرض/);
  assert.ok(reply.replies[1], 'the alternative comes in the same answer');
  assert.match(reply.replies[1], /موعد/);
  // The alternative is a real offer the patient can accept.
  const live = f.db.prepare("SELECT * FROM waitlist_offers WHERE state = 'sent'").all();
  assert.equal(live.length, 1);
  assert.notEqual(live[0].slot_start_at, booked.booking.start_at);
  const taken = waitlist.confirmOffer(f.db, f.biz, live[0].id);
  assert.equal(taken.ok, true);
});

/* ---------------- the overnight hold ---------------- */

test('a hold is warned, announced, then released with a recorded reason', async () => {
  const f = fixture('hold1');
  const held = book(f.db, f, { hold: true, time: '10:00' });
  f.db.prepare("UPDATE bookings SET created_at = datetime('now', '-10 hours') WHERE id = ?").run(held.booking.id);
  const told = [];
  const send = async (db, bizId, phone, text) => { told.push({ phone, text }); return { ok: true }; };

  const early = await booking.holdSweep(f.db, f.biz, { send });
  assert.equal(early.warned.length, 1, 'the desk hears about it before the deadline');
  assert.equal(early.notified.length, 1, 'and the patient is told before anything moves');
  assert.equal(early.released.length, 0, 'not yet: the deadline has not arrived');
  assert.match(told[0].text, /ما زال ينتظر تأكيد الاستقبال/);

  f.db.prepare("UPDATE bookings SET created_at = datetime('now', '-13 hours') WHERE id = ?").run(held.booking.id);
  const late = await booking.holdSweep(f.db, f.biz, { send });
  assert.equal(late.released.length, 1);
  const row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(held.booking.id);
  assert.equal(row.status, 'released');
  assert.ok(row.released_reason);
  assert.ok(row.released_by);
  assert.ok(row.released_at);
  assert.ok(row.hold_warned_at && row.hold_notice_at);
  const desk = f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE business_id = ? AND title LIKE '%تحرير حجز معلّق%'").get(f.biz).c;
  assert.equal(desk, 1, 'the desk is told what was released and why');
});

test('a clinic that keeps holds itself gets warnings and no release', async () => {
  const f = fixture('hold2');
  f.db.prepare("UPDATE businesses SET hold_release_policy = 'manual' WHERE id = ?").run(f.biz);
  const held = book(f.db, f, { hold: true, time: '10:00' });
  f.db.prepare("UPDATE bookings SET created_at = datetime('now', '-3 days') WHERE id = ?").run(held.booking.id);
  const out = await booking.holdSweep(f.db, f.biz, { send: async () => ({ ok: true }) });
  assert.equal(out.warned.length, 1);
  assert.equal(out.released.length, 0);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(held.booking.id).status, 'pending');
});

test('a hold whose patient could not be told is kept, and the desk is told why', async () => {
  const f = fixture('hold3');
  const held = book(f.db, f, { hold: true, time: '10:00' });
  f.db.prepare("UPDATE bookings SET created_at = datetime('now', '-3 days') WHERE id = ?").run(held.booking.id);
  const out = await booking.holdSweep(f.db, f.biz, { send: async () => ({ ok: false, error: 'no_template' }) });
  assert.equal(out.released.length, 0);
  assert.equal(out.kept.length, 1);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(held.booking.id).status, 'pending');
  const note = f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE business_id = ? AND title LIKE '%ما قدرنا نبلّغ%'").get(f.biz).c;
  assert.equal(note, 1);
});

test('the hold deadline never touches a confirmed booking', async () => {
  const f = fixture('hold4');
  const confirmed = book(f.db, f, { time: '10:00' });
  f.db.prepare("UPDATE bookings SET created_at = datetime('now', '-4 days') WHERE id = ?").run(confirmed.booking.id);
  const out = await booking.holdSweep(f.db, f.biz, { send: async () => ({ ok: true }) });
  assert.equal(out.released.length, 0);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(confirmed.booking.id).status, 'confirmed');
});

test('releasing a hold by hand needs a reason and records who did it', async () => {
  const f = fixture('hold5');
  const held = book(f.db, f, { hold: true, time: '10:00' });
  const refused = await booking.releaseHold(f.db, { businessId: f.biz, bookingId: held.booking.id, reason: '  ', by: 'أم عبدالله' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'reason_required');
  const done = await booking.releaseHold(f.db, {
    businessId: f.biz, bookingId: held.booking.id, reason: 'طلب المريض إلغاء الحجز', by: 'أم عبدالله',
    send: async () => ({ ok: true }),
  });
  assert.equal(done.ok, true);
  const row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(held.booking.id);
  assert.equal(row.released_reason, 'طلب المريض إلغاء الحجز');
  assert.equal(row.released_by, 'أم عبدالله');
});

/* ---------------- doctor hours, leave, deactivation ---------------- */

test('changing the doctor hours warns the desk and leaves confirmed bookings alone', () => {
  const f = fixture('hrs1');
  const booked = book(f.db, f, { time: '10:00' });
  f.db.prepare('UPDATE doctor_hours SET start_time = ?, end_time = ? WHERE doctor_id = ? AND weekday = ?')
    .run('13:00', '15:00', f.doctor, weekdayOf(tomorrow));
  const warned = booking.warnAffectedBookings(f.db, f.biz, f.doctor, 'outside_hours');
  assert.equal(warned.count, 1);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(booked.booking.id).status, 'confirmed');
  const note = f.db.prepare("SELECT COUNT(*) c FROM notifications WHERE business_id = ? AND title LIKE '%خارج أوقات الطبيب%'").get(f.biz).c;
  assert.equal(note, 1, 'the desk is told, in plain words, which bookings to look at');
  const slots = booking.getSlots(f.db, { businessId: f.biz, doctorId: f.doctor, date: tomorrow, durationMinutes: 30 });
  assert.deepEqual(slots.map((s) => s.time), ['13:00', '13:30', '14:00', '14:30']);
});

test('leave added under an existing booking warns the desk and stops new slots', () => {
  const f = fixture('hrs2');
  const booked = book(f.db, f, { time: '10:00' });
  f.db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, ?, ?, ?)').run(f.biz, f.doctor, tomorrow, 'إجازة');
  const warned = booking.warnAffectedBookings(f.db, f.biz, f.doctor, 'day_off');
  assert.equal(warned.count, 1);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(booked.booking.id).status, 'confirmed');
  const slots = booking.getSlots(f.db, { businessId: f.biz, doctorId: f.doctor, date: tomorrow, durationMinutes: 30 });
  assert.deepEqual(slots, []);
});

test('a doctor switched off stops being offered, and his bookings are flagged', () => {
  const f = fixture('hrs3');
  const booked = book(f.db, f, { time: '10:00' });
  f.db.prepare('UPDATE doctors SET active = 0 WHERE id = ?').run(f.doctor);
  const slots = booking.getSlots(f.db, { businessId: f.biz, doctorId: f.doctor, date: tomorrow, durationMinutes: 30 });
  assert.deepEqual(slots, [], 'no times are shown for a doctor nobody covers');
  const warned = booking.warnAffectedBookings(f.db, f.biz, f.doctor, 'doctor_inactive');
  assert.equal(warned.count, 1);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(booked.booking.id).status, 'confirmed');
});

test('a hold cannot be confirmed into a slot the doctor no longer works', async () => {
  const f = fixture('hrs4');
  const held = book(f.db, f, { hold: true, time: '10:00' });
  f.db.prepare('UPDATE doctor_hours SET start_time = ?, end_time = ? WHERE doctor_id = ? AND weekday = ?')
    .run('13:00', '15:00', f.doctor, weekdayOf(tomorrow));
  const out = await booking.confirmBooking(f.db, { id: held.booking.id, businessId: f.biz, staffName: 'أم عبدالله' });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'outside_hours');
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(held.booking.id).status, 'pending');
});

/* ---------------- the connection that dies after the save ---------------- */

test('a booking that was saved is never reported as failed', () => {
  const f = fixture('net1');
  const original = notifications.emit;
  notifications.emit = () => { throw new Error('connection reset'); };
  let out;
  try {
    out = book(f.db, f, { time: '10:00' });
  } finally {
    notifications.emit = original;
  }
  assert.equal(out.ok, true, 'the patient is not told it failed when the row is there');
  assert.ok(out.booking.id);
  assert.ok(out.warnings.length >= 1, 'the failure is recorded, not hidden');
  assert.equal(f.db.prepare('SELECT COUNT(*) c FROM bookings').get().c, 1);
});

test('a retried booking request lands on the same appointment', () => {
  const f = fixture('net2');
  const first = book(f.db, f, { time: '10:00', idempotencyKey: 'msg:wamid.TEST1' });
  assert.equal(first.ok, true);
  const retry = book(f.db, f, { time: '10:00', idempotencyKey: 'msg:wamid.TEST1', patientPhone: '966500000001' });
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.booking.id, first.booking.id);
  assert.equal(f.db.prepare('SELECT COUNT(*) c FROM bookings').get().c, 1, 'one appointment, not two');
});

test('tapping confirm twice sends one message and confirms once', async () => {
  const f = fixture('net3');
  const held = book(f.db, f, { hold: true, time: '10:00' });
  f.db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone) VALUES ('cs1', ?, '{}', 'مريض', '966500000001')").run(f.biz);
  f.db.prepare("INSERT INTO chat_messages (session_id, role, body, created_at) VALUES ('cs1', 'user', 'أبغى موعد', datetime('now'))").run();
  let sends = 0;
  const send = async () => { sends += 1; return { ok: true }; };
  const one = await booking.confirmBooking(f.db, { id: held.booking.id, businessId: f.biz, staffName: 'أم عبدالله', send });
  const two = await booking.confirmBooking(f.db, { id: held.booking.id, businessId: f.biz, staffName: 'أم عبدالله', send });
  assert.equal(one.ok, true);
  assert.equal(two.ok, true, 'a second tap is not an error');
  assert.equal(sends, 1, 'and does not message the patient again');
  assert.equal(f.db.prepare('SELECT COUNT(*) c FROM bookings').get().c, 1);
});

test('a failed WhatsApp send never changes the booking', async () => {
  const f = fixture('net4');
  const held = book(f.db, f, { hold: true, time: '10:00' });
  f.db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone) VALUES ('cs2', ?, '{}', 'مريض', '966500000001')").run(f.biz);
  f.db.prepare("INSERT INTO chat_messages (session_id, role, body, created_at) VALUES ('cs2', 'user', 'أبغى موعد', datetime('now'))").run();
  const out = await booking.confirmBooking(f.db, {
    id: held.booking.id, businessId: f.biz, staffName: 'أم عبدالله',
    send: async () => ({ ok: false, error: 'network down' }),
  });
  assert.equal(out.ok, true);
  assert.equal(out.sent.ok, false);
  assert.equal(f.db.prepare('SELECT status FROM bookings WHERE id = ?').get(held.booking.id).status, 'confirmed');
});

/* ---------------- one clinic cannot touch another ---------------- */

test('a clinic cannot confirm, release or move another clinic\'s booking', async () => {
  // Two clinics in the same database, the way the real one holds them.
  const db = open(':memory:');
  const make = (serial, slug) => {
    const biz = db.prepare(
      `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
       VALUES ('عيادة', ?, 'الرياض', '0112345678', '966501234567', ?, 'SAR', ?, 'سارة')`
    ).run(slug, TZ, serial).lastInsertRowid;
    const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
    const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
      .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
    const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '21:00');
    return { db, biz, doctor, service };
  };
  const a = make('BS-820001', 'x1');
  const b = make('BS-820002', 'x2');
  assert.notEqual(a.biz, b.biz);
  const theirs = book(b.db, b, { hold: true, time: '10:00' });

  const confirmed = await booking.confirmBooking(b.db, { id: theirs.booking.id, businessId: a.biz, staffName: 'موظف' });
  assert.equal(confirmed.ok, false);
  assert.equal(confirmed.error, 'not_yours');

  const released = await booking.releaseHold(b.db, { businessId: a.biz, bookingId: theirs.booking.id, reason: 'x', by: 'موظف' });
  assert.equal(released.ok, false);
  assert.equal(released.error, 'not_yours');

  const moved = booking.rescheduleBooking(b.db, { businessId: a.biz, bookingId: theirs.booking.id, date: tomorrow, time: '11:00' });
  assert.equal(moved.ok, false);
  assert.equal(moved.error, 'not_found');
  assert.equal(b.db.prepare('SELECT status FROM bookings WHERE id = ?').get(theirs.booking.id).status, 'pending');
});

/* ---------------- the notice: retry policy, and what the desk sees ---------------- */

const NOTICE_FAIL = async () => ({ ok: false, error: 'no_template' });
const NOTICE_OK = async () => ({ ok: true });

function agedHold(f, hoursAgo, time) {
  const made = book(f.db, f, { time: time || '13:00', hold: true });
  assert.equal(made.ok, true, 'the hold was made: ' + made.error);
  f.db.prepare("UPDATE bookings SET created_at = datetime('now', ?) WHERE id = ?")
    .run('-' + hoursAgo + ' hours', made.booking.id);
  return made.booking.id;
}

test('a notice that fails is written on the booking and retried on a backoff, not every cycle', async () => {
  const f = fixture('nt1');
  const id = agedHold(f, 8);
  const now = Date.now();

  const first = await booking.holdSweep(f.db, f.biz, { send: NOTICE_FAIL, now });
  assert.equal(first.notified.length, 0);
  let row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.equal(row.status, 'pending', 'no notice means no release');
  assert.equal(row.hold_notice_attempts, 1);
  assert.equal(row.hold_notice_error, 'no_template');
  assert.ok(row.hold_notice_next_at, 'the next attempt is scheduled, not immediate');

  // A minute later the sweep must not hammer the provider again.
  const second = await booking.holdSweep(f.db, f.biz, { send: NOTICE_FAIL, now: now + 60 * 1000 });
  row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.equal(row.hold_notice_attempts, 1);
  assert.equal(second.kept.length, 1);
  assert.equal(second.kept[0].waiting, true);

  // Once the backoff has passed it tries again.
  const third = await booking.holdSweep(f.db, f.biz, { send: NOTICE_FAIL, now: now + 6 * 60 * 1000 });
  assert.equal(third.notified.length, 0);
  row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.equal(row.hold_notice_attempts, 2);
});

test('after the last attempt the desk sees a problem instead of a quiet loop', async () => {
  const f = fixture('nt2');
  const id = agedHold(f, 20, '14:00');
  let now = Date.now();
  for (let i = 0; i < booking.NOTICE_MAX_ATTEMPTS; i += 1) {
    await booking.holdSweep(f.db, f.biz, { send: async () => ({ ok: false, error: 'network down' }), now });
    now += 10 * 60 * 60 * 1000;
  }
  const row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.equal(row.hold_notice_attempts, booking.NOTICE_MAX_ATTEMPTS);
  assert.equal(row.status, 'pending', 'the hold is still kept');
  assert.equal(row.hold_notice_next_at, null, 'nothing is scheduled after giving up');

  const again = await booking.holdSweep(f.db, f.biz, { send: async () => ({ ok: false, error: 'network down' }), now });
  assert.equal(again.notified.length + again.released.length, 0);
  assert.equal(f.db.prepare('SELECT hold_notice_attempts a FROM bookings WHERE id = ?').get(id).a, booking.NOTICE_MAX_ATTEMPTS);
  const raised = f.db.prepare('SELECT * FROM notifications WHERE dedupe_key = ?').get('hold-notice-gaveup:' + id);
  assert.ok(raised, 'the desk is told a person has to step in');
  assert.match(raised.title, /يحتاج تدخّل/);
});

test('a retry from the row sends once, and the release can go through after it', async () => {
  const f = fixture('nt3');
  const id = agedHold(f, 13, '15:00');
  await booking.holdSweep(f.db, f.biz, { send: NOTICE_FAIL, now: Date.now() });
  assert.equal(f.db.prepare('SELECT hold_notice_attempts a FROM bookings WHERE id = ?').get(id).a, 1);

  const retry = await booking.sendHoldNotice(f.db, { businessId: f.biz, bookingId: id, send: NOTICE_OK });
  assert.equal(retry.ok, true);
  let row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.ok(row.hold_notice_at, 'the patient was told');
  assert.equal(row.hold_notice_error, null);
  assert.equal(row.hold_notice_next_at, null);

  // Pressing it again does not send a second message.
  const twice = await booking.sendHoldNotice(f.db, {
    businessId: f.biz, bookingId: id,
    send: async () => { throw new Error('a second notice must not be sent'); },
  });
  assert.equal(twice.already, true);

  // Now, and only now, the deadline can let the slot go, once.
  const sweep = await booking.holdSweep(f.db, f.biz, { send: NOTICE_OK, now: Date.now() });
  assert.deepEqual(sweep.released, [id]);
  row = f.db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  assert.equal(row.status, 'released');
  assert.ok(row.released_reason);
  const second = await booking.holdSweep(f.db, f.biz, { send: NOTICE_OK, now: Date.now() });
  assert.equal(second.released.length, 0, 'a released hold is not released twice');
});

test('a clinic cannot retry the notice on another clinic booking', async () => {
  const f = fixture('nt4');
  const id = agedHold(f, 8, '16:00');
  const otherBiz = f.db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة ثانية', 'p1-other', 'الرياض', '0112345679', '966501234568', ?, 'SAR', 'BS-810099', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const out = await booking.sendHoldNotice(f.db, { businessId: otherBiz, bookingId: id, send: NOTICE_OK });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'not_yours');
});
