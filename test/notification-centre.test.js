'use strict';

// The nightly copy is encrypted, and the key comes from the environment: these
// tests set one, the same way a deployment would.
process.env.BACKUP_KEY = process.env.BACKUP_KEY || 'test-backup-key-not-a-real-one';
// The notification centre.
//
// Phase two adds three kinds (a send that failed, a system error, a backup that
// failed) and a tab for each, without letting the new noise bury the booking
// alerts the desk already works from. The tests below write each kind the way
// the code writes it, then read the feed the way the screen reads it.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const DB = path.join('/tmp', 'bot-studio-centre-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const notifications = require('../src/lib/notifications');
const channels = require('../src/lib/channels');
const whatsapp = require('../src/lib/whatsapp');
const backup = require('../src/lib/backup');

const SERIAL_A = 'BS-670001';
const PHONE_A = '0110000011';

function clinic(db, name, slug, serial, phone) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', 'حي النخيل', ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, phone, '9665' + String(phone).slice(2), serial).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', ?, 'owner')")
    .run(id, phone);
  return id;
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const a = clinic(db, 'عيادة الإشعارات', 'centre', SERIAL_A, PHONE_A);
  const b = clinic(db, 'عيادة ثانية', 'centre2', 'BS-670002', '0110000022');
  return { db, a, b };
}

/* ------------------------------ the kinds ------------------------------- */

test('the three new kinds exist, with Arabic labels and a tab each', () => {
  const byKey = new Map(notifications.KINDS.map((kind) => [kind.key, kind]));
  for (const key of ['send_failure', 'system', 'backup_failure']) {
    assert.ok(byKey.has(key), 'kind ' + key + ' exists');
    const kind = byKey.get(key);
    assert.ok(kind.label && /[\u0600-\u06FF]/.test(kind.label), key + ' has an Arabic label');
    assert.ok(kind.hint, key + ' explains itself');
  }
  const tabs = new Map(notifications.TABS.map((tab) => [tab.key, tab]));
  assert.deepEqual((tabs.get('send') || {}).kinds, ['send_failure']);
  assert.deepEqual((tabs.get('system') || {}).kinds, ['system', 'limit']);
  assert.deepEqual((tabs.get('backup') || {}).kinds, ['backup_failure']);
  assert.equal(tabs.get('all').kinds, null, 'the all tab is everything');
});

test('a message that failed to send lands in the centre as its own kind', async () => {
  const { db, a } = seed();
  channels.save(db, a, 'whatsapp', {
    phone_number_id: '1443554542181183', waba_id: '1138385839079207',
    verify_token: 'botstudio123', access_token: 'EAAG-live-shaped-token',
  });
  const failing = async () => ({
    ok: false, status: 400,
    json: async () => ({ error: { message: 'Recipient phone number not in allowed list', code: 131030 } }),
  });
  const out = await whatsapp.sendToCustomer(db, a, '966500000001', 'تذكير بموعدك', { fetchImpl: failing });
  assert.equal(out.ok, false);

  const rows = db.prepare("SELECT * FROM notifications WHERE business_id = ? AND kind = 'send_failure'").all(a);
  assert.equal(rows.length, 1, 'the failed send is in the centre, not only in the channel log');
  assert.match(rows[0].title, /رسالة ما وصلت/);
  assert.match(rows[0].body, /966500000001/, 'the number that failed is on the row');
  assert.ok(rows[0].inapp, 'and it is visible inside the platform');

  // A second failure in the same hour is the same fact, not a second alert.
  await whatsapp.sendToCustomer(db, a, '966500000001', 'تذكير بموعدك', { fetchImpl: failing });
  const again = db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE business_id = ? AND kind = 'send_failure'").get(a).c;
  assert.equal(again, 1, 'one row per reason per hour, not one per attempt');
});

/* ------------------------------- the feed ------------------------------- */

test('a booking alert stays in front of a newer technical failure', () => {
  const { db, a } = seed();
  notifications.emit(db, a, { kind: 'booking', title: 'حجز جديد مؤكد', body: 'نورة — 10:00' }, { dedupeKey: 'b1' });
  notifications.noticeSendFailure(db, a, { what: 'رسالة واتساب', phone: '966500000002', error: 'network_error' });
  notifications.noticeBackupFailure(db, a, { error: 'ENOTDIR' });

  const all = notifications.feed(db, a, { tab: 'all', limit: 20 });
  assert.equal(all.rows.length, 3);
  assert.equal(all.rows[0].kind, 'booking', 'the phase-one alert is first even though it is the oldest');

  const send = notifications.feed(db, a, { tab: 'send', limit: 20 });
  assert.deepEqual(send.rows.map((row) => row.kind), ['send_failure'], 'the send tab shows only send failures');

  const back = notifications.feed(db, a, { tab: 'backup', limit: 20 });
  assert.deepEqual(back.rows.map((row) => row.kind), ['backup_failure']);

  const counts = notifications.feed(db, a, { tab: 'all' }).counts;
  assert.equal(counts.all.c, 3);
  assert.equal(counts.send.u, 1, 'the tab counts what is unread behind it');
});

test('a booking and a system alert do not share a tab, and neither hides the other', () => {
  const { db, a } = seed();
  notifications.emit(db, a, { kind: 'booking', title: 'حجز جديد', body: 'x' }, { dedupeKey: 'b2' });
  notifications.emit(db, a, { kind: 'system', title: 'الملخص الصباحي ما انرسل', body: 'no_template' }, { dedupeKey: 's1' });
  assert.deepEqual(notifications.feed(db, a, { tab: 'system' }).rows.map((r) => r.kind), ['system']);
  assert.deepEqual(notifications.feed(db, a, { tab: 'bookings' }).rows.map((r) => r.kind), ['booking']);
  assert.equal(notifications.feed(db, a, { tab: 'all' }).rows.length, 2);
});

/* ------------------------------ the backup ------------------------------ */

test('a failed backup reaches every clinic once a day, and does not repeat', () => {
  const { db, a, b } = seed();
  const blocked = path.join('/tmp', 'centre-block-' + process.pid);
  fs.writeFileSync(blocked, 'not a directory'); // mkdir under it must fail

  const first = backup.run(db, { dir: path.join(blocked, 'backups') });
  assert.equal(first.ok, false);
  const rows = db.prepare("SELECT business_id, kind, title FROM notifications WHERE kind = 'backup_failure' ORDER BY business_id").all();
  assert.equal(rows.length, 2, 'both clinics hear about it');
  assert.deepEqual(rows.map((row) => row.business_id), [a, b]);
  assert.match(rows[0].title, /نسخة احتياطية/);

  const second = backup.run(db, { dir: path.join(blocked, 'backups') });
  assert.equal(second.ok, false);
  const after = db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE kind = 'backup_failure'").get().c;
  assert.equal(after, 2, 'a second failure the same day does not repeat the alert');
  fs.rmSync(blocked, { force: true });
});

/* ------------------------------- the page ------------------------------- */

function request(port, urlPath, options) {
  const opts = Object.assign({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: {} }, options || {});
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function login(port, serial, phone) {
  const body = 'serial=' + encodeURIComponent(serial) + '&phone=' + encodeURIComponent(phone);
  const res = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  const cookie = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  return (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });
}

test('the centre shows the tabs and this clinic only', async (t) => {
  const { db, a, b } = seed();
  notifications.emit(db, a, { kind: 'booking', title: 'حجز جديد مؤكد', body: 'نورة — 10:00' }, { dedupeKey: 'pa' });
  notifications.noticeSendFailure(db, a, { what: 'رسالة واتساب', phone: '966500000003', error: 'network_error' });
  notifications.emit(db, b, { kind: 'booking', title: 'حجز في العيادة الثانية', body: 'سارة' }, { dedupeKey: 'pb' });

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const get = await login(port, SERIAL_A, PHONE_A);
  const page = await get('/notifications/inbox');
  assert.equal(page.status, 200);
  for (const label of ['الكل', 'الحجوزات', 'الإرسال', 'النظام', 'النسخ الاحتياطي']) {
    assert.ok(page.body.includes(label), 'the ' + label + ' tab is on the page');
  }
  assert.ok(page.body.includes('حجز جديد مؤكد'), 'this clinic\'s booking alert is listed');
  assert.ok(page.body.includes('رسالة ما وصلت'), 'and the failed send');
  assert.ok(!page.body.includes('حجز في العيادة الثانية'), 'another clinic\'s alert is not');

  const sendTab = await get('/notifications/inbox?tab=send');
  assert.equal(sendTab.status, 200);
  assert.ok(sendTab.body.includes('رسالة ما وصلت'));
  assert.ok(!sendTab.body.includes('حجز جديد مؤكد'), 'the send tab holds only send failures');
});
