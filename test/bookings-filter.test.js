'use strict';
// The counters on the bookings screen count the rows on the screen.
//
// A date range wider than this week used to leave the band on this week while
// the table showed the range: the page said «عرض 8 من 7». Whatever the desk
// filters to, the numbers above the list describe that same list.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-filter-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const soon = addDays(today, 2);
const later = addDays(today, 20);

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الفلتر', 'filter', 'الرياض', 'شارع', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-777010', 'سارة')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. فحص').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');
  const insert = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', 'chat', ?)`
  );
  insert.run(biz, doc, svc, 'مريض قريب', '966500000111', soon + ' 10:00', soon + ' 10:30', soon + ' 08:00:00');
  insert.run(biz, doc, svc, 'مريض بعيد', '966500000222', later + ' 11:00', later + ' 11:30', soon + ' 08:00:00');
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
  const form = 'serial=BS-777010&phone=0111111111';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  return { get: (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } }) };
}

test('عدادات الشاشة بتتحسب على نفس الفلتر المعروض', async (t) => {
  seed();
  const { get } = await session(t);
  const page = await get('/bookings?from=' + today + '&to=' + addDays(today, 30));
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('مريض قريب'), 'الحجز القريب في القائمة');
  assert.ok(page.body.includes('مريض بعيد'), 'الحجز البعيد في القائمة');
  assert.match(page.body, /عرض 2 حجوزات/, 'عداد الصفوف ما طابق القائمة');
  assert.ok(!/عرض 2 من 1/.test(page.body), 'العداد لسه بيعد على أسبوع تاني');
  assert.match(page.body, /حجوزات الفلتر/, 'عنوان العداد ما بيقول إنه على الفلتر');
});
