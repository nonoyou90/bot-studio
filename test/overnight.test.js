'use strict';
// The overnight card says what came in while the clinic was shut.
//
// The window has to come from the clinic's own hours, because a card that
// counts "since midnight" is wrong for a clinic that closes at 6pm and wrong
// again on the day it is closed. These tests stand at a fixed time and check
// both the window and what falls inside it.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const overnight = require('../src/lib/overnight');
const { toInstant } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';

// A local wall time turned into the UTC stamp the tables store.
function stamp(local) {
  return toInstant(local, TZ).slice(0, 19).replace('T', ' ');
}

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, timezone, currency, serial, bot_name)
     VALUES ('عيادة الليل', 'night', ?, 'SAR', 'BS-880001', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  // The clinic's week lives in the doctors' hours: the same rows the bot reads
  // before it says "we are closed". Friday is the day off.
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) {
    if (wd === 5) continue;
    hours.run(doctor, wd, '09:00', '21:00');
  }
  const chat = db.prepare('INSERT INTO chat_sessions (id, business_id, state, created_at, updated_at, status) VALUES (?, ?, ?, ?, ?, ?)');
  const booking = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  return { db, biz, chat, booking, service, doctor };
}

test('the window runs from the last close to now, before opening', () => {
  const { db, biz } = fixture();
  const win = overnight.lastClosedWindow(db, biz, TZ, { now: { date: '2026-12-07', weekday: 1, minutes: 420 } });
  assert.equal(win.startWall.date, '2026-12-06');
  assert.equal(win.startWall.time, '21:00');
  assert.equal(win.endWall.time, '07:00');
  assert.equal(win.openNow, false);
});

test('while the clinic is open, the window ends at opening time', () => {
  const { db, biz } = fixture();
  const win = overnight.lastClosedWindow(db, biz, TZ, { now: { date: '2026-12-07', weekday: 1, minutes: 900 } });
  assert.equal(win.startWall.date, '2026-12-06');
  assert.equal(win.startWall.time, '21:00');
  assert.equal(win.endWall.time, '09:00');
  assert.equal(win.openNow, true);
});

test('a day the clinic is closed keeps the window open', () => {
  const { db, biz } = fixture();
  const win = overnight.lastClosedWindow(db, biz, TZ, { now: { date: '2026-12-04', weekday: 5, minutes: 900 } });
  assert.equal(win.startWall.date, '2026-12-03');
  assert.equal(win.startWall.time, '21:00');
  assert.equal(win.endWall.time, '15:00');
});

test('no recorded hours means no window, not a guessed one', () => {
  const { db, biz, doctor } = fixture();
  db.prepare('DELETE FROM doctor_hours WHERE doctor_id = ?').run(doctor);
  assert.equal(overnight.lastClosedWindow(db, biz, TZ), null);
});

test('the three numbers count only what landed inside the window', () => {
  const { db, biz, chat, booking, service, doctor } = fixture();
  chat.run('cs_night', biz, '{}', stamp('2026-12-06 22:30'), stamp('2026-12-06 22:35'), 'needs');
  booking.run(biz, doctor, service, 'مريض الليل', '966500000001', '2026-12-07 10:00', '2026-12-07 10:30', 'confirmed', stamp('2026-12-07 02:10'));
  chat.run('cs_day', biz, '{}', stamp('2026-12-06 11:00'), stamp('2026-12-06 11:05'), 'open');
  booking.run(biz, doctor, service, 'ملغي', '966500000002', '2026-12-07 11:00', '2026-12-07 11:30', 'cancelled', stamp('2026-12-07 03:00'));

  const win = overnight.lastClosedWindow(db, biz, TZ, { now: { date: '2026-12-07', weekday: 1, minutes: 420 } });
  const counts = overnight.counts(db, biz, win);
  assert.equal(counts.conversations, 1);
  assert.equal(counts.bookings, 1);
  assert.equal(counts.needs, 1);
});

test('a quiet night counts zero, it does not disappear', () => {
  const { db, biz } = fixture();
  const win = overnight.lastClosedWindow(db, biz, TZ, { now: { date: '2026-12-07', weekday: 1, minutes: 420 } });
  const counts = overnight.counts(db, biz, win);
  assert.deepEqual(counts, { conversations: 0, bookings: 0, needs: 0 });
});
