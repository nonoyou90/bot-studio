'use strict';
// The subscription edges that bite: a trial running out must not take a booking
// with it, a suspended clinic must stop sending, and a clinic that has ended
// must still be able to take its own data out.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-subs-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const plans = require('../src/lib/plans');
const automations = require('../src/lib/automations');
const app = require('../server');

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الاشتراك', 'subs', 'الرياض', '0115555555', '966555555555', 'Asia/Riyadh', 'SAR', 'BS-955001', 'سارة')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. سارة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price) VALUES (?, ?, 100)').run(biz, 'تنظيف').lastInsertRowid;
  db.prepare('INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, ?, ?, ?)')
    .run(biz, 'منى عبدالله', '966500000301', '966500000301');
  db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, 'منى عبدالله', '966500000301', datetime('now', '+1 day'), datetime('now', '+1 day'), 'confirmed')`
  ).run(biz, doc, svc);
  db.close();
  return biz;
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

test('تجربة بتنتهي نص الليل ما تلغي موعد محجوز', () => {
  const biz = seed();
  const db = open(DB);
  plans.get(db, biz);
  // A trial that ended a minute ago: the replies stop, the appointment does not.
  db.prepare("UPDATE subscriptions SET status = 'trial', trial_ends_at = datetime('now', '-1 minute') WHERE business_id = ?").run(biz);
  const state = plans.state(db, biz);
  assert.equal(state.status, 'expired');
  assert.equal(state.trialDaysLeft, 0);
  const gate = plans.canRespond(db, biz);
  assert.equal(gate.ok, false, 'the bot stops answering after the trial ends');
  assert.equal(gate.reason, 'trial_ended');
  const booking = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.ok(booking, 'the appointment the patient already made is still there');
  assert.equal(booking.status, 'confirmed');
  db.close();
});

test('عيادة موقوفة ما ترسل ولا رسالة أتمتة', async () => {
  const biz = seed();
  const db = open(DB);
  plans.get(db, biz);
  plans.setStatus(db, biz, 'suspended', 'admin');
  db.close();
  const results = await automations.run(open(DB), { businessId: biz });
  const mine = results.filter((r) => r.businessId === biz);
  assert.ok(mine.some((r) => r.status === 'skipped_suspended'), 'the run skipped the suspended clinic');
  const db2 = open(DB);
  const logged = db2.prepare('SELECT COUNT(*) AS c FROM automation_log WHERE business_id = ?').get(biz).c;
  assert.equal(logged, 0, 'nothing was written to the log, so nothing went out');
  db2.close();
});

test('عيادة انتهت تجربتها تقدر تنزّل بياناتها', async (t) => {
  const biz = seed();
  const db = open(DB);
  plans.get(db, biz);
  plans.setStatus(db, biz, 'expired', 'admin');
  db.close();

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const form = 'serial=BS-955001&phone=0115555555';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const res = await request(port, '/import/export.csv', { headers: { Cookie: cookie } });
  assert.equal(res.status, 200, 'the export is not behind the subscription gate');
  assert.ok(res.body.includes('عيادة الاشتراك'), 'the file names the clinic');
  assert.ok(res.body.includes('966500000301'), 'and carries the clinic\'s own patients');
});

test('عيادة انتهى اشتراكها تشوف شاشة تقول لها إيه اللي صار، مش تطبيق مكسور', async (t) => {
  const biz = seed();
  const db = open(DB);
  plans.get(db, biz);
  plans.setStatus(db, biz, 'expired', 'admin');
  db.close();

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const form = 'serial=BS-955001&phone=0115555555';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const get = (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });

  const dashboard = await get('/dashboard');
  assert.equal(dashboard.status, 200, 'the clinic gets a page, not an error');
  assert.ok(dashboard.body.includes('انتهت فترة الاشتراك'), 'the page says what happened');
  assert.ok(dashboard.body.includes('/import/export.csv'), 'and offers the data on the same screen');
  assert.ok(dashboard.body.includes('نزّل بيانات العيادة'), 'the way out is a button on the same screen');
  assert.ok(dashboard.body.includes('المواعيد والمرضى والخدمات محفوظة'), 'and it says the data is safe');

  const billing = await get('/billing');
  assert.equal(billing.status, 200, 'the billing page still opens');
  assert.ok(!billing.body.includes('انتهت فترة الاشتراك'), 'the stopped screen does not swallow the page that fixes it');
});

test('عيادة في التجربة تشوف الباقي من التجربة ورسائلها، والعداد في صفحة الاشتراك', async (t) => {
  const biz = seed();
  const db = open(DB);
  plans.get(db, biz);
  db.prepare("UPDATE subscriptions SET status = 'trial', trial_ends_at = datetime('now', '+9 days') WHERE business_id = ?").run(biz);
  const auto = db.prepare('SELECT id FROM automations WHERE business_id = ? LIMIT 1').get(biz);
  if (auto) {
    for (let i = 0; i < 4; i += 1) {
      db.prepare("INSERT INTO automation_log (business_id, automation_id, kind, target, ref, body, status) VALUES (?, ?, 'reminder', '966500000301', ?, 'تذكير', 'sent')")
        .run(biz, auto.id, 'msg-' + i);
    }
  }
  db.close();

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const form = 'serial=BS-955001&phone=0115555555';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const get = (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });

  const dash = await get('/dashboard');
  assert.ok(dash.body.includes('تجربة — باقي'), 'the trial banner is on the page they land on');
  assert.ok(/باقي\s*9\s*يوم/.test(dash.body) || dash.body.includes('باقي 9 يوم'), 'and it counts the days left');
  assert.ok(!dash.body.includes('من 100 محادثة'), 'no conversation limit the owner never set');
  assert.ok(dash.body.includes('الحد ما انحدد'), 'the limit reads as not set, not as a number');

  const billing = await get('/billing');
  assert.equal(billing.status, 200);
  assert.ok(billing.body.includes('الرسائل هذا الشهر'), 'the clinic sees its own message count');
  assert.ok(billing.body.includes('الحد ما انحدد'), 'and is told the allowance is not set rather than shown a zero');
});

test('تغيير في إعدادات العيادة ينحفظ في السجل باسم اللي غيّره', async (t) => {
  const biz = seed();
  const db = open(DB);
  plans.get(db, biz);
  db.close();

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength('serial=BS-955001&phone=0115555555') },
    body: 'serial=BS-955001&phone=0115555555',
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const body = 'hold_release_hours=6&hold_warn_hours=2&hold_release_policy=auto';
  const res = await request(port, '/clinic/hold-policy', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  assert.ok(res.status === 302 || res.status === 200, 'the save went through');

  const db2 = open(DB);
  const audit = require('../src/lib/audit');
  const rows = audit.recent(db2, biz, { area: 'settings' });
  const hours = rows.find((row) => row.field === 'ساعات تحرير الحجز');
  assert.ok(hours, 'the hold release hours change is recorded');
  assert.equal(hours.new_value, '6');
  assert.ok(hours.actor && hours.actor !== 'الفريق', 'and it carries the name of the person who saved it');
  assert.equal(rows.filter((row) => row.field === 'سياسة تحرير الحجز').length, 0, 'nothing unchanged is recorded');
  db2.close();
});
