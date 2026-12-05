'use strict';
// The launcher runs the seed on every start. These tests hold the two rules
// that broke on a real Windows machine: a database file that exists with an
// empty schema must still get its data, and a database that already has a
// clinic must not be touched. The console output stays plain ASCII, because a
// Windows console turns Arabic into blocks.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { open } = require('../src/db');

const ROOT = path.join(__dirname, '..');

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botseed-'));
  return path.join(dir, 'botstudio.db');
}

function seed(dbPath, args) {
  return execFileSync(process.execPath, ['seed.js'].concat(args || []), {
    cwd: ROOT,
    env: Object.assign({}, process.env, { DB_PATH: dbPath }),
    encoding: 'utf8',
  });
}

test('a database file that exists with an empty schema still gets seeded', () => {
  const file = tempDb();
  // This is the real failure: opening the app creates the file and every table,
  // so "does the file exist" says yes while the clinic list is empty.
  const created = open(file);
  assert.equal(created.prepare('SELECT COUNT(*) c FROM businesses').get().c, 0);
  created.close();
  assert.ok(fs.existsSync(file));

  const out = seed(file, ['--if-empty']);
  assert.match(out, /Demo data is ready/);

  const db = open(file);
  assert.ok(db.prepare('SELECT COUNT(*) c FROM businesses').get().c >= 2);
  assert.ok(db.prepare('SELECT COUNT(*) c FROM services').get().c > 0);
  assert.ok(db.prepare('SELECT COUNT(*) c FROM chat_sessions').get().c > 0);
  db.close();
});

test('--if-empty does nothing when a clinic already exists', () => {
  const file = tempDb();
  seed(file, ['--if-empty']);

  const before = open(file);
  const clinics = before.prepare('SELECT COUNT(*) c FROM businesses').get().c;
  const sessions = before.prepare('SELECT COUNT(*) c FROM chat_sessions').get().c;
  const bookings = before.prepare('SELECT COUNT(*) c FROM bookings').get().c;
  before.close();

  const out = seed(file, ['--if-empty']);
  assert.match(out, /already in the database, nothing to do/);
  assert.ok(!/Demo data is ready/.test(out));

  const after = open(file);
  assert.equal(after.prepare('SELECT COUNT(*) c FROM businesses').get().c, clinics);
  assert.equal(after.prepare('SELECT COUNT(*) c FROM chat_sessions').get().c, sessions);
  assert.equal(after.prepare('SELECT COUNT(*) c FROM bookings').get().c, bookings);
  after.close();
});

test('the seed console output is plain ASCII, with no Arabic to turn into blocks', () => {
  const file = tempDb();
  const out = seed(file, ['--if-empty']);
  assert.ok(out.length > 0);
  assert.ok(!/[\u0600-\u06FF]/.test(out), 'seed output must not contain Arabic: ' + out.slice(0, 120));
  const again = seed(file, ['--if-empty']);
  assert.ok(!/[\u0600-\u06FF]/.test(again), 'the no-op line must not contain Arabic either');
});
