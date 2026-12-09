'use strict';
// The raw webhook payload is the most sensitive row in the database: a phone
// number, a name and a message body. It is kept to diagnose a delivery problem
// and dropped after thirty days, and the sweep reports a count, never content.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { open } = require('../src/db');
const retention = require('../src/lib/retention');

function tmpDb() {
  return path.join('/tmp', 'bot-studio-retention-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

function hit(db, createdAt, from) {
  db.prepare('INSERT INTO webhook_hits (kind, outcome, from_handle, body, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('whatsapp', 'received', from || '966501234567', 'a message', createdAt);
}

const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');

test('المدة 30 يوم، والمسح بيشيل الأقدم وبيسيب الأحدث', (t) => {
  const file = tmpDb();
  t.after(() => { for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} } });
  const db = open(file);
  assert.equal(retention.KEEP_DAYS, 30, 'المدة مش 30 يوم');
  hit(db, daysAgo(40), '966500000001');
  hit(db, daysAgo(31), '966500000002');
  hit(db, daysAgo(29), '966500000003');
  hit(db, daysAgo(1), '966500000004');

  const out = retention.sweep(db);
  assert.equal(out.removed, 2, 'عدد اللي اتشال غلط');
  const left = db.prepare('SELECT from_handle FROM webhook_hits ORDER BY id').all().map((r) => r.from_handle);
  assert.deepEqual(left, ['966500000003', '966500000004'], 'اللي فضل مش هو اللي المفروض يفضل');
  // اللي رجع عدّاد وتاريخ قطع بس، مفيش أي محتوى
  assert.deepEqual(Object.keys(out).sort(), ['cutoff', 'keepDays', 'removed'], 'المسح رجّع حاجة زيادة عن العدّاد');
  db.close();
});

test('المسح بيشتغل مرة واحدة في اليوم', () => {
  // يوم بعيد عن أي يوم استخدمه اختبار تاني في نفس الملف: الحالة في الوحدة نفسها.
  const now = Date.UTC(2027, 5, 1, 3, 0, 0);
  const file = tmpDb();
  const db = open(file);
  try {
    retention.sweep(db, now);
    assert.equal(retention.due(now + 60 * 1000), false, 'اشتغل تاني في نفس اليوم');
    assert.equal(retention.due(now + 24 * 60 * 60 * 1000), true, 'ما اشتغلش تاني يوم');
  } finally {
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  }
});
