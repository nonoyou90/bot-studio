'use strict';

// The nightly copy is encrypted, and the key comes from the environment: these
// tests set one, the same way a deployment would.
process.env.BACKUP_KEY = process.env.BACKUP_KEY || 'test-backup-key-not-a-real-one';
// النسخة اللي بتطلع برة السيرفر: بتوصل لمجلد تاني أو لرابط بياخد PUT، وبتتسجل
// نتيجتها، وفشلها ما بيضيّعش النسخة المحلية.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { open } = require('../src/db');
const backup = require('../src/lib/backup');
const offsite = require('../src/lib/offsite');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'offsite-'));
  const dbPath = path.join(root, 'botstudio.db');
  const db = open(dbPath);
  db.prepare(
    `INSERT INTO businesses (name, slug, city, serial) VALUES ('عيادة النسخ', 'offsite', 'الرياض', 'BS-995001')`
  ).run();
  return { db, dbPath, root };
}

function clearEnv() {
  delete process.env.OFFSITE_DIR;
  delete process.env.OFFSITE_URL;
  delete process.env.OFFSITE_TOKEN;
}

test('النسخة بتوصل لمجلد برة مجلد قاعدة البيانات', async (t) => {
  const { db, dbPath, root } = fixture();
  t.after(() => clearEnv());
  const out = path.join(root, 'elsewhere');
  process.env.OFFSITE_DIR = out;
  assert.equal(offsite.configured(), true);
  const made = backup.run(db, { dbPath, trigger: 'test' });
  assert.equal(made.ok, true);
  const sent = await offsite.send(db, made.file);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ok, true);
  const copied = path.join(out, path.basename(made.file));
  assert.equal(fs.existsSync(copied), true);
  assert.equal(fs.statSync(copied).size, fs.statSync(made.file).size);
  const row = db.prepare('SELECT * FROM offsite_copies ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.status, 'ok');
  assert.equal(row.kind, 'folder');
  assert.equal(offsite.lastOk(db).kind, 'folder');
});

test('رابط بياخد PUT: البايتات بتوصل والتوكن بيتبعت', async (t) => {
  const { db, dbPath, root } = fixture();
  t.after(() => clearEnv());
  const got = [];
  const server = http.createServer((req, res) => {
    let size = 0;
    req.on('data', (c) => { size += c.length; });
    req.on('end', () => {
      got.push({ method: req.method, auth: req.headers.authorization, size });
      res.statusCode = 201; res.end('created');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  process.env.OFFSITE_URL = 'http://127.0.0.1:' + server.address().port + '/upload';
  process.env.OFFSITE_TOKEN = 'tok_test_123';

  const made = backup.run(db, { dbPath, trigger: 'test' });
  assert.equal(made.ok, true);
  const sent = await offsite.send(db, made.file);
  assert.equal(sent[0].ok, true);
  assert.equal(got.length >= 1, true);
  assert.equal(got[0].method, 'PUT');
  assert.equal(got[0].auth, 'Bearer tok_test_123');
  assert.equal(got[0].size, fs.statSync(made.file).size);
  const row = db.prepare("SELECT * FROM offsite_copies WHERE kind = 'http' ORDER BY id DESC LIMIT 1").get();
  assert.equal(row.status, 'ok');
  assert.ok(root);
});

test('رابط بيرجع خطأ: النسخة المحلية تفضل سليمة والفشل بيتسجل', async (t) => {
  const { db, dbPath } = fixture();
  t.after(() => clearEnv());
  const server = http.createServer((req, res) => { req.resume(); res.statusCode = 500; res.end('nope'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  process.env.OFFSITE_URL = 'http://127.0.0.1:' + server.address().port + '/upload';

  const made = backup.run(db, { dbPath, trigger: 'test' });
  assert.equal(made.ok, true);
  assert.equal(fs.existsSync(made.file), true);
  const sent = await offsite.send(db, made.file);
  assert.equal(sent[0].ok, false);
  const failed = offsite.lastFailed(db);
  assert.ok(failed);
  assert.match(String(failed.error), /500/);
});

test('من غير إعداد: مفيش محاولة ومفيش صف', async () => {
  const { db, dbPath } = fixture();
  clearEnv();
  assert.equal(offsite.configured(), false);
  const made = backup.run(db, { dbPath, trigger: 'test' });
  assert.equal(made.ok, true);
  const sent = await offsite.send(db, made.file);
  assert.deepEqual(sent, []);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM offsite_copies').get().c, 0);
});
