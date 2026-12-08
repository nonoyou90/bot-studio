'use strict';
// The lapsed tab is where a clinic picks up the phone, and the CSV is what it
// hands to reception. Both broke together once: a local date formatter inside
// lapsedPage was named dateAr and hid the Arabic date picker of the same name,
// so the tab and its export threw before rendering anything.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-lapsed-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة المنقطعين', 'lapsedx', 'الرياض', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-600101', 'سارة')`
  ).run().lastInsertRowid;
  const doctor = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. نورة')").run(biz).lastInsertRowid;
  const service = db.prepare("INSERT INTO services (business_id, name, price) VALUES (?, 'تنظيف', 200)").run(biz).lastInsertRowid;
  db.prepare("INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, 'منى القديمة', '966500000777', '966500000777')").run(biz);
  db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, 'منى القديمة', '966500000777', '2025-02-10 10:00:00', '2025-02-10 10:30:00', 'completed')`
  ).run(biz, doctor, service);
  return { db, biz };
}

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(port, urlPath, options) {
  const opts = Object.assign({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: {} }, options || {});
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function session(t) {
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const form = 'serial=BS-600101&phone=0111111111';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  return { get: (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } }) };
}

test('تبويب المنقطعين: التاريخ بالمنتقي العربي، والصفحة تفتح', async (t) => {
  seed();
  const { get } = await session(t);
  const res = await get('/reports?tab=lapsed');
  assert.equal(res.status, 200);
  assert.ok(res.body.includes('name="since"'), 'ما فيه حقل التاريخ');
  assert.ok(res.body.includes('din-y'), 'التاريخ مش بالمنتقي العربي');
  assert.ok(!res.body.includes('type="date"'), 'فيه منتقي تاريخ المتصفح');
  assert.ok(res.body.includes('منى القديمة'), 'المريضة المنقطعة مش في القائمة');
});

test('تنزيل قائمة المنقطعين يرجّع ملف فيه المريضة', async (t) => {
  seed();
  const { get } = await session(t);
  const res = await get('/reports/lapsed.csv');
  assert.equal(res.status, 200, 'التنزيل رجّع ' + res.status);
  assert.match(String(res.headers['content-type']), /text\/csv/);
  assert.ok(res.body.includes('منى القديمة'), 'اسم المريضة مش في الملف');
  assert.ok(res.body.includes('966500000777'), 'الجوال مش في الملف');
  assert.ok(res.body.includes('د. نورة'), 'الطبيب المعتاد مش في الملف');
});

test('تنزيل القائمة بتاريخ أقدم ما يحسب المريضة منقطعة لو زارت بعده', async (t) => {
  seed();
  const { get } = await session(t);
  const res = await get('/reports/lapsed.csv?since=2024-01-01');
  assert.equal(res.status, 200);
  assert.ok(!res.body.includes('منى القديمة'), 'زارت بعد التاريخ فما تنحسب منقطعة');
});
