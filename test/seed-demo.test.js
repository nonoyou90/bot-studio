'use strict';
// The demo package is what he runs on his own laptop, so the seed it depends on
// has to keep producing a clinic that looks busy: bookings today and tomorrow,
// holds waiting, one real overlap, one waitlist patient, and one hold whose
// patient notice failed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { open } = require('../src/db');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-demo-'));
const file = path.join(dir, 'demo.db');

const run = spawnSync('node', ['seed-demo.js'], { cwd: root, env: Object.assign({}, process.env, { DB_PATH: file }), encoding: 'utf8' });
const db = open(file);

test('the demo seed exits cleanly and prints what it made', () => {
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Demo data ready/);
});

test('one clinic, reachable with the serial and phone the runbook names', () => {
  const rows = db.prepare('SELECT name, serial, phone, slug FROM businesses').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].serial, 'BS-100001');
  assert.equal(rows[0].phone, '0112345678');
  // A slug that collides with the product's own demo clinic breaks /demo on the
  // marketing page with a UNIQUE constraint error.
  const demo = require('../src/lib/demo');
  assert.notEqual(rows[0].slug, demo.SLUG);
});

test('two doctors with hours and four services with prices', () => {
  const doctors = db.prepare('SELECT id FROM doctors').all();
  assert.equal(doctors.length, 2);
  const clinic = {};
  for (const row of db.prepare('SELECT weekday, is_open, start_time, end_time FROM business_hours').all()) clinic[row.weekday] = row;
  for (const doctor of doctors) {
    const hours = db.prepare('SELECT weekday, start_time, end_time FROM doctor_hours WHERE doctor_id = ? ORDER BY weekday').all(doctor.id);
    // A doctor works shifts, not the whole day, and never on the clinic's day off.
    assert.equal(hours.length, 6, 'أربعة أيام كاملة + خميس أقصر + السبت');
    assert.ok(hours.every((h) => h.start_time !== '00:00' && h.end_time !== '23:59'));
    assert.ok(!hours.some((h) => h.weekday === 5), 'الجمعة ما فيها دوام');
    for (const h of hours) {
      const day = clinic[h.weekday];
      assert.ok(day && Number(day.is_open), 'دوام في يوم مقفل');
      assert.ok(h.start_time >= day.start_time && h.end_time <= day.end_time,
        'دوام ' + h.start_time + '-' + h.end_time + ' برّا دوام العيادة ' + day.start_time + '-' + day.end_time);
    }
  }
  const booking = require('../src/lib/booking');
  const biz = db.prepare('SELECT id FROM businesses LIMIT 1').get();
  assert.deepStrictEqual(booking.hoursOutsideClinic(db, biz.id), []);
  const services = db.prepare('SELECT name, price, duration_minutes FROM services ORDER BY price').all();
  assert.equal(services.length, 4);
  assert.ok(services.every((s) => s.price > 0 && s.duration_minutes > 0));
});

test('a busy day: bookings today and tomorrow, and holds still waiting', () => {
  const today = db.prepare("SELECT count(*) c FROM bookings WHERE date(start_at) = date('now', '+3 hours')").get().c;
  const tomorrow = db.prepare("SELECT count(*) c FROM bookings WHERE date(start_at) = date('now', '+3 hours', '+1 day')").get().c;
  assert.ok(today >= 4, 'today: ' + today);
  assert.ok(tomorrow >= 4, 'tomorrow: ' + tomorrow);
  assert.ok(db.prepare("SELECT count(*) c FROM bookings WHERE status = 'pending'").get().c >= 2);
});

test('one hold whose patient notice failed, so the card has something to say', () => {
  const row = db.prepare('SELECT hold_notice_attempts a, hold_notice_error e, hold_notice_at at FROM bookings WHERE hold_notice_attempts > 0').all();
  assert.equal(row.length, 1);
  assert.ok(row[0].a >= 1);
  assert.ok(row[0].e);
  assert.equal(row[0].at, null);
});

test('one overlap for the conflicts screen, and the guards are back on', () => {
  const rows = db.prepare("SELECT doctor_id, start_at, end_at FROM bookings WHERE status IN ('confirmed','pending')").all();
  let overlaps = 0;
  for (const a of rows) {
    for (const b of rows) {
      if (a === b || a.doctor_id !== b.doctor_id) continue;
      if (a.start_at < b.end_at && b.start_at < a.end_at) overlaps += 1;
    }
  }
  assert.equal(overlaps / 2, 1, 'exactly one overlapping pair');
  const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'bookings_no_overlap%'").all();
  assert.equal(triggers.length, 2);
});

test('one patient on the waitlist', () => {
  assert.equal(db.prepare('SELECT count(*) c FROM waitlist').get().c, 1);
});

test('running it twice with --if-empty keeps the data instead of rebuilding', () => {
  const before = db.prepare('SELECT count(*) c FROM bookings').get().c;
  const again = spawnSync('node', ['seed-demo.js', '--if-empty'], { cwd: root, env: Object.assign({}, process.env, { DB_PATH: file }), encoding: 'utf8' });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already there/);
  assert.equal(db.prepare('SELECT count(*) c FROM bookings').get().c, before);
});

test.after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
