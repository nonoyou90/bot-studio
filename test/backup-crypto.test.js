'use strict';
// A backup is only a backup once it has been put back. This walks the whole
// circle: write a copy, prove the plaintext is gone, wipe the live database, put
// the copy back with the key, and compare the rows. Then the two ways it must
// refuse: no key at all, and the wrong key.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

process.env.BACKUP_KEY = 'test-backup-key-not-a-real-one';

const { open } = require('../src/db');
const backup = require('../src/lib/backup');
const backupCrypto = require('../src/lib/backupCrypto');

function tmpDir() {
  const dir = path.join('/tmp', 'bot-studio-backupc-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function seed(file) {
  const db = open(file);
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة النسخ', 'bk', 'الرياض', 'حي النخيل', '0110001204', '966511000204', 'Asia/Riyadh', 'SAR', 'BS-671204', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'سعد الحربي', '+966551112233', 'owner')").run(biz);
  return db;
}

test('نسخة مشفّرة، والنص الصريح مش موجود، والاسترجاع بيرجّع نفس الصفوف', (t) => {
  const dir = tmpDir();
  const file = path.join(dir, 'live.db');
  const db = seed(file);
  t.after(() => {
    try { db.close(); } catch (err) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const out = backup.run(db, { dbPath: file, trigger: 'test' });
  assert.equal(out.ok, true, 'النسخة فشلت: ' + out.error);
  assert.ok(/\.db\.enc$/.test(out.file), 'ملف النسخة مش مشفّر: ' + out.file);

  const dirFiles = fs.readdirSync(path.join(dir, 'backups'));
  assert.ok(!dirFiles.some((n) => /^botstudio-.*\.db$/.test(n)), 'فيه ملف نص صريح في مجلد النسخ');
  assert.ok(backupCrypto.isEncrypted(out.file), 'الملف مش بالصيغة المشفّرة');

  // مفيش نص صريح: أول بايتات الملف هي الترويسة، مش "SQLite format 3"
  const head = fs.readFileSync(out.file).slice(0, 15).toString('latin1');
  assert.ok(!head.startsWith('SQLite format 3'), 'الملف لسه قاعدة بيانات مقروءة');

  // نمسح قاعدة البيانات الحية ونرجّع النسخة
  db.close();
  fs.rmSync(file);
  const restored = backup.restoreTo(file, out.file);
  assert.equal(restored.ok, true, 'الاسترجاع فشل: ' + restored.error);
  const again = open(file);
  const rows = again.prepare('SELECT name, phone FROM staff_contacts').all();
  again.close();
  assert.deepEqual(rows, [{ name: 'سعد الحربي', phone: '+966551112233' }], 'الصفوف اللي رجعت مش هي اللي اتنسخت');
});

test('مفتاح غلط: بيرفض بصوت عالي وما يلمسش قاعدة البيانات', (t) => {
  const dir = tmpDir();
  const file = path.join(dir, 'live.db');
  const db = seed(file);
  const out = backup.run(db, { dbPath: file, trigger: 'test' });
  assert.equal(out.ok, true, 'النسخة فشلت: ' + out.error);
  db.close();

  const before = fs.readFileSync(file);
  process.env.BACKUP_KEY = 'a-completely-different-key';
  t.after(() => {
    process.env.BACKUP_KEY = 'test-backup-key-not-a-real-one';
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const restored = backup.restoreTo(file, out.file);
  assert.equal(restored.ok, false, 'الاسترجاع نجح بمفتاح غلط');
  assert.equal(restored.error, 'wrong_backup_key', 'سبب الرفض مش واضح: ' + restored.error);
  assert.deepEqual(fs.readFileSync(file), before, 'قاعدة البيانات اتغيّرت رغم الرفض');
});

test('من غير مفتاح: ما فيه نسخة خالص، والفشل مسجّل', (t) => {
  const dir = tmpDir();
  const file = path.join(dir, 'live.db');
  const db = seed(file);
  const keep = process.env.BACKUP_KEY;
  delete process.env.BACKUP_KEY;
  t.after(() => {
    process.env.BACKUP_KEY = keep;
    try { db.close(); } catch (err) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const out = backup.run(db, { dbPath: file, trigger: 'test' });
  assert.equal(out.ok, false, 'النسخة اشتغلت من غير مفتاح');
  assert.match(String(out.error), /BACKUP_KEY/, 'سبب الرفض مش مذكور');
  const backupsDir = path.join(dir, 'backups');
  const made = fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter((n) => /botstudio-/.test(n)) : [];
  assert.deepEqual(made, [], 'فيه ملف نسخة اتكتب من غير مفتاح');
  const row = db.prepare("SELECT status, error FROM backups ORDER BY id DESC LIMIT 1").get();
  assert.equal(row.status, 'failed', 'الفشل ما اتسجلش');
  assert.match(String(row.error), /BACKUP_KEY/, 'السبب ما اتسجلش في الجدول');
});

test('نسخة قديمة نص صريح بتتشال في أول نسخة مشفّرة', (t) => {
  const dir = tmpDir();
  const file = path.join(dir, 'live.db');
  const db = seed(file);
  t.after(() => {
    try { db.close(); } catch (err) {}
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const backupsDir = path.join(dir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const old = path.join(backupsDir, 'botstudio-2026-11-01-03-00-00.db');
  fs.writeFileSync(old, 'SQLite format 3\0 an old readable copy');

  const out = backup.run(db, { dbPath: file, trigger: 'test' });
  assert.equal(out.ok, true, 'النسخة فشلت: ' + out.error);
  assert.equal(fs.existsSync(old), false, 'النسخة القديمة النص الصريح لسه موجودة');
  assert.ok(fs.existsSync(out.file), 'النسخة المشفّرة مش موجودة');
});
