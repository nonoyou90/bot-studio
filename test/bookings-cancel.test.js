'use strict';
// Cancelling from the bookings row.
//
// The receptionist works the list, so the list has to be where an appointment
// is dropped. The slot goes to the waitlist from there, and the message back
// says whether anyone was actually offered it.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-cancel-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const waitlist = require('../src/lib/waitlist');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الإلغاء', 'cancel', 'الرياض', 'شارع', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-777009', 'سارة')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. فحص').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(biz, 'أم عبدالله', '0111111111');

  const booking = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const confirmed = booking.run(biz, doc, svc, 'مريض مؤكد', '966500000222', tomorrow + ' 10:00', tomorrow + ' 10:30',
    'confirmed', 'chat', tomorrow + ' 08:00:00').lastInsertRowid;
  const held = booking.run(biz, doc, svc, 'مريض معلّق', '966500000333', tomorrow + ' 11:00', tomorrow + ' 11:30',
    'pending', 'chat', tomorrow + ' 08:10:00').lastInsertRowid;
  return { db, biz, doc, svc, confirmed, held };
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
  const form = 'serial=BS-777009&phone=0111111111';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const post = (urlPath, body) => request(port, urlPath, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
    },
    body,
  });
  const get = (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });
  return { get, post };
}

test('كل صف عنده زر إلغاء، والمعلّق عنده تأكيد كمان', async (t) => {
  const { confirmed, held } = seed();
  const { get } = await session(t);
  // The list defaults to this week, and on a Friday tomorrow is next week, so
  // the range is asked for rather than assumed.
  const page = await get('/bookings?status=all&from=' + tomorrow + '&to=' + tomorrow);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('/bookings/' + confirmed + '/cancel'), 'a confirmed row can be cancelled');
  assert.ok(page.body.includes('/bookings/' + held + '/confirm'), 'a held row can still be confirmed');
  assert.ok(page.body.includes('/bookings/' + held + '/cancel'), 'a held row can be dropped');
});

test('الإلغاء يفرّغ الموعد لقائمة الانتظار ويقول كم واحد انعرض عليه', async (t) => {
  const { db, biz, doc, svc, confirmed } = seed();
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: '966500000444', serviceId: svc, doctorId: doc, source: 'staff' });
  const { post } = await session(t);

  const res = await post('/bookings/' + confirmed + '/cancel', 'back=%2Fbookings%3Fstatus%3Dall');
  assert.equal(res.status, 302);
  const location = decodeURIComponent(res.headers.location);
  assert.match(location, /status=all/, 'the list comes back as it was');
  assert.match(location, /ok=/);
  assert.match(location, /تم إلغاء الحجز/);
  assert.match(location, /انعرض على/);

  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(confirmed).status, 'cancelled');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM waitlist_offers WHERE state = 'sent'").get().c, 1);
});

test('الإلغاء ما يمس حجز عيادة ثانية', async (t) => {
  const { db, biz, doc, svc, confirmed } = seed();
  const other = db.prepare(
    `INSERT INTO businesses (name, slug, timezone, currency, serial) VALUES ('عيادة ثانية', 'other', 'Asia/Riyadh', 'SAR', 'BS-777010')`
  ).run().lastInsertRowid;
  db.prepare('UPDATE bookings SET business_id = ? WHERE id = ?').run(other, confirmed);
  const { post } = await session(t);

  const res = await post('/bookings/' + confirmed + '/cancel', 'back=%2Fbookings');
  assert.equal(res.status, 302);
  assert.match(decodeURIComponent(res.headers.location), /ليس لعيادتك/);
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(confirmed).status, 'confirmed');
});
