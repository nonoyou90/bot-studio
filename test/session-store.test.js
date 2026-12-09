'use strict';
// Sessions live in the database, not in the process. Two things have to be true
// for that to be worth anything: a session written before a restart is readable
// after it, and an expired session is never readable again.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { open } = require('../src/db');
const { SqliteStore } = require('../src/lib/sessionStore');

function tmpDb() {
  return path.join('/tmp', 'bot-studio-sessions-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

const call = (store, method, ...args) => new Promise((resolve, reject) => {
  store[method](...args, (err, value) => (err ? reject(err) : resolve(value)));
});

test('الجلسة بتعيش بعد إعادة التشغيل: مخزن تاني على نفس الملف بيقراها', async (t) => {
  const file = tmpDb();
  t.after(() => { for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} } });
  const db1 = open(file);
  const store1 = new SqliteStore(db1);
  await call(store1, 'set', 'sid-1', { staffId: 7, cookie: { expires: new Date(Date.now() + 60000) } });
  db1.close();

  // A different process would open the same file: this is that, in one test.
  const db2 = open(file);
  const store2 = new SqliteStore(db2);
  const sess = await call(store2, 'get', 'sid-1');
  assert.ok(sess, 'الجلسة اتلقت ضايعة بعد ما المخزن اتغيّر');
  assert.equal(sess.staffId, 7, 'بيانات الجلسة اتغيّرت');
  db2.close();
});

test('الجلسة المنتهية مش بتتقرا، وبتتشال من الجدول', async (t) => {
  const file = tmpDb();
  t.after(() => { for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} } });
  const db = open(file);
  const store = new SqliteStore(db);
  await call(store, 'set', 'sid-old', { staffId: 3, cookie: { expires: new Date(Date.now() - 1000) } });

  const sess = await call(store, 'get', 'sid-old');
  assert.equal(sess, null, 'جلسة منتهية رجعت مقروءة');
  const row = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE sid = ?').get('sid-old');
  assert.equal(Number(row.n), 0, 'صف الجلسة المنتهية فضل في الجدول');
  db.close();
});

test('الخروج بيشيل الجلسة', async (t) => {
  const file = tmpDb();
  t.after(() => { for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} } });
  const db = open(file);
  const store = new SqliteStore(db);
  await call(store, 'set', 'sid-2', { staffId: 9, cookie: { expires: new Date(Date.now() + 60000) } });
  await call(store, 'destroy', 'sid-2');
  assert.equal(await call(store, 'get', 'sid-2'), null, 'الجلسة لسه موجودة بعد الخروج');
  db.close();
});

test('التنضيف بيمسح المنتهي وبيسيب الحاضر', async (t) => {
  const file = tmpDb();
  t.after(() => { for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} } });
  const db = open(file);
  const store = new SqliteStore(db);
  db.prepare('INSERT INTO sessions (sid, expires_at, data) VALUES (?, ?, ?)')
    .run('sid-dead', Date.now() - 5000, JSON.stringify({ staffId: 1 }));
  for (let i = 0; i < 100; i += 1) {
    await call(store, 'set', 'sid-live-' + i, { staffId: i, cookie: { expires: new Date(Date.now() + 60000) } });
  }
  const dead = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE sid = ?').get('sid-dead');
  assert.equal(Number(dead.n), 0, 'الصف المنتهي ما اتشالش في التنضيف');
  const live = await call(store, 'length');
  assert.equal(live, 100, 'عدد الجلسات الحاضرة غلط');
  db.close();
});
