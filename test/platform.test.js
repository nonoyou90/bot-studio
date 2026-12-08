'use strict';
// The platform layer, end to end.
//
// The serial flow is the one the whole business runs on, so it is tested the way
// a clinic uses it: the owner mints a serial, the clinic redeems it with its own
// number, an account appears scoped to that serial, and the serial can never be
// redeemed twice. The hours rule is tested the same way: a change that lands
// under 30 minutes before opening must wait for the owner instead of applying.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-platform-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';

const { open } = require('../src/db');
const app = require('../server');
const platform = require('../src/lib/platform');
const { nowParts, weekdayOf } = require('../src/lib/time');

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

function seed(db) {
  // Rows that point at a business without a cascade go first, or the delete
  // trips the foreign key.
  db.prepare('DELETE FROM serials').run();
  db.prepare('DELETE FROM review_requests').run();
  db.prepare('DELETE FROM ticket_messages').run();
  db.prepare('DELETE FROM tickets').run();
  db.prepare('DELETE FROM businesses').run();
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, vertical)
     VALUES ('عيادة الأساس', 'base', 'الرياض', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-700001', 'سارة', 'clinic')`
  ).run().lastInsertRowid;
  // A clinic that exists has a week of hours: the activation writes them, and a
  // database that predates the platform layer gets them from the migration.
  const hours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday++) hours.run(id, weekday, '09:00', '21:00');
  return id;
}

test('the serial flow creates a real account, and a serial works once', async () => {
  const db = open(DB);
  seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const cookie = { value: '' };

  try {
    // the owner signs in
    const login = await request(port, '/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie: cookie.value },
      body: form({ password: 'admin123' }),
    });
    assert.equal(login.status, 302);
    cookie.value = String(login.headers['set-cookie'][0]).split(';')[0];

    // and mints one serial
    const mint = await request(port, '/serials', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie: cookie.value },
      body: form({ plan_key: 'growth', count: '1', note: 'اختبار' }),
    });
    assert.equal(mint.status, 302);
    const minted = db.prepare("SELECT * FROM serials WHERE note = 'اختبار' ORDER BY rowid DESC LIMIT 1").get();
    assert.ok(minted, 'the serial row exists');
    assert.equal(minted.status, 'unused');
    assert.equal(minted.plan_key, 'growth');

    // the clinic redeems it with its own number and email
    const redeem = await request(port, '/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: minted.serial, name: 'عيادة سمايل', phone: '+966 55 612 3480', email: 'rima@smile.sa', city: 'جدة', vertical: 'clinic', password: 'Smile-2026-clinic', password2: 'Smile-2026-clinic' }),
    });
    assert.equal(redeem.status, 302);
    assert.match(String(redeem.headers.location), /^\/dashboard\?ok=/);

    const biz = db.prepare('SELECT * FROM businesses WHERE serial = ?').get(minted.serial);
    assert.ok(biz, 'the account is created');
    assert.equal(biz.name, 'عيادة سمايل');
    assert.equal(biz.city, 'جدة');
    assert.ok(String(biz.whatsapp).includes('612'), 'the clinic number is stored');

    const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(biz.id);
    assert.ok(sub, 'the account has a subscription');
    assert.equal(sub.plan_key, 'growth', 'the plan comes from the serial');
    assert.equal(sub.status, 'trial');

    const owner = db.prepare("SELECT * FROM staff_contacts WHERE business_id = ? AND role = 'owner'").get(biz.id);
    assert.ok(owner, 'the clinic owner is a contact, so the number can sign in');

    const hours = db.prepare('SELECT COUNT(*) c FROM business_hours WHERE business_id = ?').get(biz.id).c;
    assert.equal(hours, 7, 'a full week of hours is created');

    const used = db.prepare('SELECT * FROM serials WHERE serial = ?').get(minted.serial);
    assert.equal(used.status, 'redeemed');
    assert.equal(used.business_id, biz.id);
    assert.ok(used.redeemed_at);

    // the same serial cannot make a second account
    const again = await request(port, '/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: minted.serial, name: 'عيادة ثانية', phone: '+966 55 000 1111', email: 'x@y.sa' }),
    });
    assert.equal(again.status, 302);
    assert.match(String(again.headers.location), /err=/);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM businesses WHERE name = ?').get('عيادة ثانية').c, 0, 'no second account');

    // a bogus serial is refused, with no account behind it
    const bogus = await request(port, '/activate', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: 'BS-000000', name: 'عيادة وهمية', phone: '+966 55 000 2222', email: 'z@y.sa' }),
    });
    assert.match(String(bogus.headers.location), /err=/);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM businesses WHERE name = ?').get('عيادة وهمية').c, 0);
  } finally {
    server.close();
  }
});

test('an hours change inside 30 minutes of opening waits for the owner', async () => {
  const db = open(DB);
  const businessId = seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const cookie = { value: '' };

  try {
    const login = await request(port, '/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ password: 'admin123' }),
    });
    cookie.value = String(login.headers['set-cookie'][0]).split(';')[0];

    // a start time 15 minutes from now, on today's weekday
    const now = nowParts('Asia/Riyadh');
    // Stay inside the same day: near midnight now+15 would wrap to 00:00 and
    // the change would no longer sit inside the 30-minute window.
    const minutes = Math.min(1439, Number(now.time.slice(0, 2)) * 60 + Number(now.time.slice(3, 5)) + 15);
    const soon = String(Math.floor(minutes / 60) % 24).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
    const weekday = weekdayOf(now.date);

    const body = {};
    for (let day = 0; day < 7; day++) {
      body['open_' + day] = '1';
      body['start_' + day] = day === weekday ? soon : '09:00';
      body['end_' + day] = '21:00';
    }

    const save = await request(port, '/businesses/' + businessId + '/hours', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie: cookie.value },
      body: form(body),
    });
    assert.equal(save.status, 302);
    assert.match(String(save.headers.location), /err=/, 'the page says it went to review');

    const pending = db.prepare("SELECT * FROM review_requests WHERE business_id = ? AND kind = 'hours' AND status = 'pending'").all(businessId);
    assert.equal(pending.length, 1, 'one review request was created');

    const today = db.prepare('SELECT * FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekday);
    assert.notEqual(today.start_time, soon, 'the change was not applied directly');
  } finally {
    server.close();
  }
});

test('the owner list counts clinics, and a clinic detail reads its own rows', () => {
  const db = open(DB);
  const businessId = seed(db);
  db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف', 200, 30)").run(businessId);
  db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. سارة')").run(businessId);

  const model = platform.listBusinesses(db, { today: nowParts('Asia/Riyadh').date });
  assert.ok(model.counts.all >= 1);
  const row = model.rows.find((item) => item.id === businessId);
  assert.ok(row, 'the seeded clinic is in the list');
  assert.ok(['active', 'trial', 'stopped'].includes(row.status));

  const services = platform.services(db, businessId);
  assert.equal(services.length, 1);
  assert.equal(platform.hours(db, businessId).length, 7);
  assert.equal(platform.team(db, businessId).length, 1);
});

test('the owner reads the decisions of every clinic from one page', async () => {
  const db = open(DB);
  seed(db);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const cookie = { value: '' };

  try {
    const login = await request(port, '/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ password: 'admin123' }),
    });
    cookie.value = String(login.headers['set-cookie'][0]).split(';')[0];

    // The owner's page carries both tabs, and the decisions tab answers across
    // clinics instead of sending him back to the clinic list.
    const list = await request(port, '/reports', { headers: { cookie: cookie.value } });
    assert.equal(list.status, 200);
    assert.match(String(list.body), /tab=decisions/);

    const res = await request(port, '/reports?tab=decisions', { headers: { cookie: cookie.value } });
    assert.equal(res.status, 200);
    const html = String(res.body);
    assert.match(html, /كل العيادات/);
    assert.doesNotMatch(html, /Cannot read|undefined<\/div>/);
  } finally {
    server.close();
  }
});
