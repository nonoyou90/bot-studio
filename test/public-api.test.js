'use strict';
// الـAPI العام: مفتاح واحد لعيادة واحدة. بيفتح خدماتها وأطباءها وحجوزاتها، وبيعمل
// حجز، وما بيشوفش عيادة تانية. والمفتاح نفسه ما بيتخزنش، بيتخزن الهاش بس.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-api-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const keys = require('../src/lib/apikeys');
const { nowParts, addDays } = require('../src/lib/time');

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

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const make = (name, slug, serial) => db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const biz = make('عيادة الـAPI', 'api', 'BS-780001');
  const other = make('عيادة تانية', 'other', 'BS-780002');
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const otherDoc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(other, 'د. تانية').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');
  return { db, biz, other, doc, svc, otherDoc };
}

test('المفتاح بيفتح البيانات، وبدونه 401', async (t) => {
  const f = seed();
  const made = keys.make(f.db, f.biz, 'تكامل المواعيد');
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const anon = await request(port, '/api/v1/ping');
  assert.equal(anon.status, 401);
  assert.equal(JSON.parse(anon.body).error, 'unauthorized');

  const ping = await request(port, '/api/v1/ping', { headers: { Authorization: 'Bearer ' + made.key } });
  assert.equal(ping.status, 200);
  const info = JSON.parse(ping.body);
  assert.equal(info.clinic, 'عيادة الـAPI');
  assert.equal(info.currency, 'SAR');

  const services = await request(port, '/api/v1/services', { headers: { Authorization: 'Bearer ' + made.key } });
  assert.equal(services.status, 200);
  assert.equal(JSON.parse(services.body).services.length, 1);
});

test('المفتاح ما بيتخزنش خام، والملغي بيقف', async (t) => {
  const f = seed();
  const made = keys.make(f.db, f.biz, 'مؤقت');
  const row = f.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(made.id);
  const values = Object.values(row).map(String).join(' ');
  assert.equal(values.includes(made.key), false);
  assert.match(row.key_hash, /^[0-9a-f]{64}$/);

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const ok = await request(port, '/api/v1/ping', { headers: { Authorization: 'Bearer ' + made.key } });
  assert.equal(ok.status, 200);
  assert.equal(keys.revoke(f.db, f.biz, made.id).ok, true);
  const dead = await request(port, '/api/v1/ping', { headers: { Authorization: 'Bearer ' + made.key } });
  assert.equal(dead.status, 401);
});

test('حجز من الـAPI، وعيادة تانية ما بتتلمسش', async (t) => {
  const f = seed();
  const made = keys.make(f.db, f.biz, 'حجوزات');
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const date = addDays(nowParts('Asia/Riyadh').date, 2);
  const body = JSON.stringify({ doctor_id: f.doc, service_id: f.svc, date, time: '10:00', patient_name: 'محمد سامي', patient_phone: '0551234567' });
  const created = await request(port, '/api/v1/bookings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + made.key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  assert.equal(created.status, 201);
  const saved = f.db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(f.biz);
  assert.equal(saved.patient_name, 'محمد سامي');
  assert.equal(saved.source, 'api');

  // نفس الوقت تاني = 409
  const again = await request(port, '/api/v1/bookings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + made.key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  assert.equal(again.status, 409);

  // دكتور عيادة تانية = 404
  const foreign = JSON.stringify({ doctor_id: f.otherDoc, service_id: f.svc, date, time: '11:00', patient_name: 'سارة', patient_phone: '0559876543' });
  const blocked = await request(port, '/api/v1/bookings', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + made.key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(foreign) },
    body: foreign,
  });
  assert.equal(blocked.status, 404);

  const list = await request(port, '/api/v1/bookings?from=' + date + '&to=' + date, { headers: { Authorization: 'Bearer ' + made.key } });
  assert.equal(list.status, 200);
  assert.equal(JSON.parse(list.body).count, 1);
});
