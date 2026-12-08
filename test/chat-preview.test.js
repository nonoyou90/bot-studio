'use strict';
// The preview chat (/chat) is a signed-in tool, not a public page.
//
// v19 left it open: /chat?b=<slug> resolved any clinic for anyone and wrote
// real bookings into it. These tests hold the v20 line: no session, no chat;
// an owner always previews their own clinic whatever the URL says; and only the
// platform owner can point the preview at a clinic by slug.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-preview-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';

const { open } = require('../src/db');
const app = require('../server');

const db = open(DB);

// Two real clinics with their own catalogue. A booking written by one must land
// in that one and nowhere else.
function clinic(name, slug, serial, phone) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, timezone, currency, serial, bot_name, phone, whatsapp, bot_enabled)
     VALUES (?, ?, 'الرياض', 'Asia/Riyadh', 'SAR', ?, 'سارة', ?, ?, 1)`
  ).run(name, slug, serial, phone, phone).lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, 200, 30)')
    .run(id, 'تنظيف ' + name);
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)')
    .run(id, 'د. ' + name).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) {
    hours.run(doctor, weekday, '00:00', '23:59');
    bizHours.run(id, weekday, '00:00', '23:59');
  }
  db.prepare("INSERT INTO subscriptions (business_id, plan_key, status) VALUES (?, 'pro', 'active')").run(id);
  return id;
}

const clinicA = clinic('عيادة النخبة', 'clinic-a', 'BS-700001', '0110000001');
const clinicB = clinic('عيادة الشفاء', 'clinic-b', 'BS-700002', '0110000002');
// A conversation that belongs to clinic B only.
db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_name) VALUES ('cs_b_only', ?, '{}', 'مريض الشفاء')").run(clinicB);
db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES ('cs_b_only', 'user', 'كم سعر التنظيف؟')").run();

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

function form(port, urlPath, fields) {
  const body = new URLSearchParams(fields).toString();
  return request(port, urlPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
      Origin: 'http://127.0.0.1:' + port,
    },
    body,
  });
}

function json(port, urlPath, payload, cookie) {
  const body = JSON.stringify(payload);
  return request(port, urlPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      Origin: 'http://127.0.0.1:' + port,
      Cookie: cookie || '',
    },
    body,
  });
}

async function staffLogin(port, serial, phone) {
  const res = await form(port, '/inbox/login', { serial, phone });
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

test('الزائر ما يقدر يفتح معاينة البوت ولا يكتب محادثة', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const page = await request(port, '/chat');
    assert.strictEqual(page.status, 302, 'the preview chat is open to anyone');
    assert.match(String(page.headers.location || ''), /\/inbox\/login/);

    // The same door through the API would be the same hole.
    assert.strictEqual((await json(port, '/api/sessions', { slug: 'clinic-a' })).status, 401);
    assert.strictEqual((await request(port, '/api/sessions/cs_b_only')).status, 401);
    assert.strictEqual((await json(port, '/api/sessions/cs_b_only/messages', { text: 'مرحبا' })).status, 401);
    assert.strictEqual((await request(port, '/api/clinics')).status, 401);

    // Nothing was written by any of that.
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM chat_messages WHERE session_id = 'cs_b_only'").get().c, 1);
  } finally {
    server.close();
  }
});

test('فريق عيادة يشوف عيادته هو، ولو حط slug عيادة ثانية في الرابط', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const cookie = await staffLogin(port, 'BS-700001', '0110000001');
    assert.ok(cookie, 'staff login did not set a session');

    const page = await request(port, '/chat?b=clinic-b', { headers: { Cookie: cookie } });
    assert.strictEqual(page.status, 200);
    assert.match(page.body, /عيادة النخبة/, 'the preview did not open the staff clinic');
    assert.ok(!page.body.includes('عيادة الشفاء'), 'the preview resolved another clinic by slug');

    // The session it creates belongs to their clinic, not the slug they asked for.
    const created = await json(port, '/api/sessions', { slug: 'clinic-b' }, cookie);
    const sessionId = JSON.parse(created.body).sessionId;
    const row = db.prepare('SELECT business_id FROM chat_sessions WHERE id = ?').get(sessionId);
    assert.strictEqual(row.business_id, clinicA, 'a slug in the body moved the session to another clinic');

    // Another clinic's conversation is not readable or writable.
    assert.strictEqual((await request(port, '/api/sessions/cs_b_only', { headers: { Cookie: cookie } })).status, 404);
    assert.strictEqual((await json(port, '/api/sessions/cs_b_only/messages', { text: 'اختراق' }, cookie)).status, 404);
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM chat_messages WHERE session_id = 'cs_b_only'").get().c, 1);

    // The clinic list is theirs alone.
    const clinics = JSON.parse((await request(port, '/api/clinics', { headers: { Cookie: cookie } })).body);
    assert.deepStrictEqual(clinics.map((c) => c.slug), ['clinic-a']);
  } finally {
    server.close();
  }
});

test('مالك المنصة يفتح أي عيادة من المعاينة', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const login = await form(port, '/admin/login', { password: 'admin123' });
    const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
    const page = await request(port, '/chat?b=clinic-b', { headers: { Cookie: cookie } });
    assert.strictEqual(page.status, 200);
    assert.match(page.body, /عيادة الشفاء/);
    const clinics = JSON.parse((await request(port, '/api/clinics', { headers: { Cookie: cookie } })).body);
    assert.strictEqual(clinics.length, 2);
  } finally {
    server.close();
  }
});

test('الحجز من المعاينة ينزل في عيادة صاحب الجلسة', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const cookie = await staffLogin(port, 'BS-700001', '0110000001');
    const created = JSON.parse((await json(port, '/api/sessions', { slug: 'clinic-a' }, cookie)).body);
    const sessionId = created.sessionId;
    assert.ok(sessionId);

    const say = async (text) => {
      const res = await json(port, '/api/sessions/' + sessionId + '/messages', { text }, cookie);
      assert.strictEqual(res.status, 200);
      return JSON.parse(res.body).replies.join('\n');
    };

    assert.match(await say('أبغى أحجز تنظيف'), /أي يوم يناسبك/);
    assert.match(await say('بكرة'), /اختر رقم الموعد/);
    await say('1');
    await say('اسمي سعد');
    await say('0551234567');
    assert.match(await say('نعم'), /تم الحجز بنجاح/);

    const booked = db.prepare('SELECT business_id FROM bookings WHERE patient_phone = ?').all('0551234567');
    assert.strictEqual(booked.length, 1, 'the preview did not book');
    assert.strictEqual(booked[0].business_id, clinicA);
  } finally {
    server.close();
  }
});
