'use strict';
// The S2 screens, end to end: the review queue decides for real, a ticket moves
// through its states, the reset link is one-time, and the clinic panel reads and
// writes its own rows through its own session.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-screens2-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';

const { open } = require('../src/db');
const app = require('../server');
const { nowParts, weekdayOf, addDays } = require('../src/lib/time');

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

function form(values) {
  return Object.keys(values)
    .map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(values[key]))
    .join('&');
}

function post(port, urlPath, values, cookie, origin) {
  return request(port, urlPath, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie: cookie || '' },
    body: form(values),
  });
}

async function signIn(port, origin) {
  const login = await post(port, '/admin/login', { password: 'admin123' }, '', origin);
  assert.equal(login.status, 302);
  return String(login.headers['set-cookie'][0]).split(';')[0];
}

function seed(db) {
  db.prepare('DELETE FROM bookings').run();
  db.prepare('DELETE FROM review_requests').run();
  db.prepare('DELETE FROM ticket_messages').run();
  db.prepare('DELETE FROM tickets').run();
  db.prepare('DELETE FROM services').run();
  db.prepare('DELETE FROM doctors').run();
  db.prepare('DELETE FROM business_hours').run();
  db.prepare('DELETE FROM serials').run();
  db.prepare('DELETE FROM businesses').run();

  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, vertical)
     VALUES ('عيادة الاختبار', 'screens2', 'الرياض', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-800001', 'سارة', 'clinic')`
  ).run().lastInsertRowid;
  const serviceId = db.prepare(
    "INSERT INTO services (business_id, name, price, duration_minutes, sort) VALUES (?, 'تنظيف وتلميع', 350, 45, 0)"
  ).run(id).lastInsertRowid;
  const doctorId = db.prepare(
    "INSERT INTO doctors (business_id, name, specialty) VALUES (?, 'د. سارة العتيبي', 'طبيبة أسنان')"
  ).run(id).lastInsertRowid;
  for (let day = 0; day < 7; day++) {
    db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)')
      .run(id, day, '09:00', '21:00');
  }
  db.prepare("INSERT INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', 'connected')").run(id);
  return { businessId: id, serviceId, doctorId };
}

test('the review queue applies an approved change, and a rejection changes nothing', async () => {
  const db = open(DB);
  const { businessId } = seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;

  try {
    const cookie = await signIn(port, origin);
    const weekday = weekdayOf(nowParts('Asia/Riyadh').date);
    const payload = {};
    for (let day = 0; day < 7; day++) {
      payload['open_' + day] = '1';
      payload['start_' + day] = day === weekday ? '11:00' : '09:00';
      payload['end_' + day] = '21:00';
    }
    const approveId = db.prepare(
      `INSERT INTO review_requests (business_id, kind, title, summary, before_text, after_text, payload, status, priority)
       VALUES (?, 'hours', 'تعديل ساعات', '09:00 ← 11:00', '09:00 – 21:00', '11:00 – 21:00', ?, 'pending', 'high')`
    ).run(businessId, JSON.stringify(payload)).lastInsertRowid;
    const rejectId = db.prepare(
      `INSERT INTO review_requests (business_id, kind, title, summary, before_text, after_text, payload, status, priority)
       VALUES (?, 'hours', 'تعديل مرفوض', '09:00 ← 07:00', '09:00 – 21:00', '07:00 – 21:00', ?, 'pending', 'normal')`
    ).run(businessId, JSON.stringify(Object.assign({}, payload, { ['start_' + weekday]: '07:00' }))).lastInsertRowid;

    const approved = await post(port, '/review/' + approveId + '/approve', { note: 'موافق' }, cookie, origin);
    assert.equal(approved.status, 302);
    assert.equal(db.prepare('SELECT status FROM review_requests WHERE id = ?').get(approveId).status, 'approved');
    assert.equal(db.prepare('SELECT start_time FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekday).start_time, '11:00');

    const rejected = await post(port, '/review/' + rejectId + '/reject', { note: 'غير مناسب' }, cookie, origin);
    assert.equal(rejected.status, 302);
    assert.equal(db.prepare('SELECT status FROM review_requests WHERE id = ?').get(rejectId).status, 'rejected');
    assert.equal(db.prepare('SELECT start_time FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekday).start_time, '11:00');
  } finally {
    server.close();
  }
});

test('a ticket reply moves it to review, and closing it sticks', async () => {
  const db = open(DB);
  const { businessId } = seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;

  try {
    const cookie = await signIn(port, origin);
    const ticketId = db.prepare(
      "INSERT INTO tickets (code, business_id, subject, status, priority, opened_by) VALUES ('T-900001', ?, 'البوت لا يرد', 'open', 'normal', 'عيادة الاختبار')"
    ).run(businessId).lastInsertRowid;

    const reply = await post(port, '/tickets/' + ticketId + '/reply', { body: 'وصلنا، جاري الفحص.' }, cookie, origin);
    assert.equal(reply.status, 302);
    assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(ticketId).status, 'review');
    assert.equal(db.prepare("SELECT COUNT(*) c FROM ticket_messages WHERE ticket_id = ? AND role = 'out'").get(ticketId).c, 1);

    const close = await post(port, '/tickets/' + ticketId + '/close', {}, cookie, origin);
    assert.equal(close.status, 302);
    assert.equal(db.prepare('SELECT status FROM tickets WHERE id = ?').get(ticketId).status, 'closed');

    const late = await post(port, '/tickets/' + ticketId + '/reply', { body: 'بعد الإغلاق' }, cookie, origin);
    assert.match(String(late.headers.location), /err=/, 'a closed ticket refuses a reply');
  } finally {
    server.close();
  }
});

test('the reset link is one-time, and the new password is what signs in', async () => {
  const db = open(DB);
  const { businessId } = seed(db);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'ريم الحربي', '966500000001', 'owner')").run(businessId);
  process.env.OWNER_EMAIL = 'owner@example.sa';
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;

  try {
    const ask = await request(port, '/reset');
    assert.equal(ask.status, 200);

    // an unknown address gets the same screen, and never the link
    const unknown = await post(port, '/reset', { address: 'nobody@example.sa' }, '', origin);
    assert.equal(unknown.status, 200);
    assert.ok(!String(unknown.body).includes('/reset/'), 'an unknown address gets no link');

    const known = await post(port, '/reset', { address: 'owner@example.sa' }, '', origin);
    assert.equal(known.status, 200);
    const link = String(known.body).match(/\/reset\/([A-Za-z0-9_-]{16,})/);
    assert.ok(link, 'the screen carries the reset link');
    assert.ok(!String(known.body).includes('token_hash'), 'the hash is never printed');

    const openForm = await request(port, link[0]);
    assert.equal(openForm.status, 200);

    const set = await post(port, link[0], { password: 'NewPass!2026', confirm: 'NewPass!2026' }, '', origin);
    assert.equal(set.status, 302);
    const burned = db.prepare("SELECT COUNT(*) c FROM password_resets WHERE state = 'used'").get().c;
    assert.equal(burned, 1, 'the token that was used is marked used');
    delete process.env.OWNER_EMAIL;

    const again = await request(port, link[0]);
    assert.equal(again.status, 200);
    assert.match(String(again.body), /انتهت|مستخدم|رابط/, 'a used link says so instead of working');

    const oldPassword = await post(port, '/admin/login', { password: 'admin123' }, '', origin);
    assert.match(String(oldPassword.headers.location), /err=/, 'the old password no longer signs in');
    const newPassword = await post(port, '/admin/login', { password: 'NewPass!2026' }, '', origin);
    assert.equal(String(newPassword.headers.location), '/admin', 'the new password signs in');
    db.prepare("DELETE FROM app_keys WHERE name = 'admin_password_hash'").run();
  } finally {
    server.close();
  }
});

test('the owner screens open with their own data', async () => {
  const db = open(DB);
  const { businessId } = seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;

  try {
    const cookie = await signIn(port, origin);
    const pages = ['/analytics', '/settings', '/serials', '/review', '/tickets', '/businesses', '/bookings', '/bookings/day?clinic=' + businessId];
    for (const page of pages) {
      const res = await request(port, page, { headers: { cookie } });
      assert.equal(res.status, 200, page + ' opens');
      assert.ok(res.body.length > 500, page + ' renders a page');
    }
    const analytics = await request(port, '/analytics?days=30', { headers: { cookie } });
    assert.match(String(analytics.body), /التحليلات/);
    const settings = await request(port, '/settings', { headers: { cookie } });
    assert.match(String(settings.body), /الإعدادات/, 'the settings page renders its own title');
  } finally {
    server.close();
  }
});

test('the clinic panel reads its own rows and writes through them', async () => {
  const db = open(DB);
  const { businessId, serviceId, doctorId } = seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;

  try {
    const cookie = await signIn(port, origin);
    for (const page of ['/clinic', '/clinic/hours', '/clinic/services', '/clinic/bookings', '/clinic/revenue', '/clinic/team', '/clinic/support', '/clinic/settings']) {
      const res = await request(port, page, { headers: { cookie } });
      assert.equal(res.status, 200, page + ' opens');
    }

    // a price change lands in the services table
    const save = await post(port, '/clinic/services', { ['price_' + serviceId]: '500', ['active_' + serviceId]: '1' }, cookie, origin);
    assert.equal(save.status, 302);
    assert.equal(db.prepare('SELECT price FROM services WHERE id = ?').get(serviceId).price, 500);

    // a manual booking is a real row, and the same slot cannot be booked twice
    const date = addDays(nowParts('Asia/Riyadh').date, 2);
    const booking = { patient_name: 'مريض الاختبار', patient_phone: '966500000002', service_id: String(serviceId), doctor_id: String(doctorId), date, time: '13:00' };
    const made = await post(port, '/clinic/bookings', booking, cookie, origin);
    assert.equal(made.status, 302);
    const row = db.prepare('SELECT * FROM bookings WHERE business_id = ? AND start_at = ?').get(businessId, date + ' 13:00');
    assert.ok(row, 'the booking exists');
    assert.equal(row.status, 'confirmed');
    assert.equal(row.source, 'manual');

    const clash = await post(port, '/clinic/bookings', booking, cookie, origin);
    assert.match(String(clash.headers.location), /err=/, 'the same slot is refused');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(businessId).c, 1);
  } finally {
    server.close();
  }
});
