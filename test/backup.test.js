'use strict';

// The nightly copy is encrypted, and the key comes from the environment: these
// tests set one, the same way a deployment would.
process.env.BACKUP_KEY = process.env.BACKUP_KEY || 'test-backup-key-not-a-real-one';
// A backup is only worth anything if it comes back. These tests take a copy,
// damage the live database, restore the copy, and check the rows returned; they
// also prove a failure is recorded rather than swallowed.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { open } = require('../src/db');
const backup = require('../src/lib/backup');

function clinic(db, serial) {
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة النسخ', ?, 'الرياض', '0110000000', '966500000000', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run('bk-' + serial, serial).lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, 200, 30)').run(biz, 'تنظيف').lastInsertRowid;
  const bk = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'مريض', '966500000001', '2026-12-08 10:00', '2026-12-08 10:30', 'confirmed', 'chat')`
  ).run(biz, doc, svc).lastInsertRowid;
  return { biz, bk };
}

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-backup-'));
  const file = path.join(dir, 'live.db');
  const db = open(file);
  const ids = clinic(db, 'BS-550001');
  return { dir, file, db, ids };
}

test('a copy is written, checked, and holds the same rows as the live database', () => {
  const { file, db, ids } = fresh();
  const out = backup.run(db, { dbPath: file, trigger: 'test' });
  assert.equal(out.ok, true, out.error);
  assert.ok(fs.existsSync(out.file));
  assert.equal(out.counts.businesses, 1);
  assert.equal(out.counts.bookings, 1);
  const check = backup.verify(out.file);
  assert.equal(check.ok, true);
  const row = db.prepare('SELECT status, businesses, bookings FROM backups ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.status, 'ok');
  assert.equal(row.bookings, 1);
  assert.equal(backup.due(db), false, 'a fresh copy is not due again');
  db.close();
});

test('restoring brings back a booking that was deleted, and keeps the old state aside', () => {
  const { file, db, ids } = fresh();
  const out = backup.run(db, { dbPath: file });
  assert.equal(out.ok, true, out.error);
  db.prepare('DELETE FROM bookings WHERE id = ?').run(ids.bk);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM bookings').get().c, 0);
  db.close();

  const restored = backup.restoreTo(file, out.file);
  assert.equal(restored.ok, true, restored.error);
  assert.ok(restored.safety && fs.existsSync(restored.safety), 'the previous state is kept');
  assert.equal(restored.counts.bookings, 1, 'the booking came back');
  const after = open(file);
  assert.equal(after.prepare('SELECT COUNT(*) c FROM bookings').get().c, 1);
  assert.equal(after.pragma('integrity_check', { simple: true }), 'ok');
  after.close();
});

test('a copy that cannot be written is recorded as a failure, not swallowed', () => {
  const { db, dir } = fresh();
  // A file where a folder should be: creating the backup folder fails at once.
  const blocker = path.join(dir, 'blocker');
  fs.writeFileSync(blocker, 'x');
  const blocked = path.join(blocker, 'backups');
  const out = backup.run(db, { dir: blocked, dbPath: path.join(dir, 'live.db'), trigger: 'test' });
  assert.equal(out.ok, false);
  assert.ok(out.error);
  const row = db.prepare('SELECT status, error FROM backups ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.status, 'failed');
  assert.ok(row.error);
  assert.equal(backup.lastFailed(db).status, 'failed');
  db.close();
});

test('only the last few copies are kept', () => {
  const { file, db } = fresh();
  for (let i = 0; i < 4; i += 1) {
    const out = backup.run(db, { dbPath: file, keep: 2 });
    assert.equal(out.ok, true, out.error);
  }
  const dir = backup.dirFor(file);
  const left = fs.readdirSync(dir).filter((n) => /^botstudio-/.test(n));
  assert.ok(left.length <= 2, 'kept ' + left.length);
  db.close();
});

test('a restore is refused for any file outside the backups folder', () => {
  const db = open(path.join('/tmp', 'bot-studio-bk-guard-' + process.pid + '-' + Date.now() + '.db'));
  const outside = backup.restoreTo('/tmp/x/botstudio.db', '/etc/passwd');
  assert.equal(outside.ok, false);
  assert.equal(outside.error, 'outside_backups', 'a path from the form cannot reach the live file');
  const traversed = backup.restoreTo('/tmp/x/botstudio.db', '/tmp/x/backups/../../etc/passwd');
  assert.equal(traversed.ok, false, 'and neither can one that climbs out with ..');
  db.close();
});
