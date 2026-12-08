'use strict';
// One clinic, one story. «نشطة» has a single definition in the product - the
// plan is live - and both screens read it from the platform layer. A clinic on
// trial with its bot switched on is not an active clinic, and the number the
// console card shows is the number the clinics list counts.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-console-counts-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';

const { open } = require('../src/db');
const app = require('../server');
const platform = require('../src/lib/platform');
const signup = require('../src/lib/signup');
const { nowParts } = require('../src/lib/time');

const db = open(DB);
const today = nowParts('Asia/Riyadh').date;

function clinic(name, owner, phone, city, password) {
  return signup.provision(db, { name, owner, phone, email: phone.replace(/\D/g, '') + '@ex.sa', city, password, source: 'signup' });
}

const running = clinic('عيادة قائمة', 'د. أحمد', '+966 55 000 0001', 'الرياض', 'Pass-2026-aaa');
const trial = clinic('عيادة تجريبية', 'د. بدر', '+966 55 000 0002', 'جدة', 'Pass-2026-bbb');

// One clinic is really running: a connected channel and a live plan.
db.prepare('DELETE FROM channels WHERE business_id = ?').run(running.businessId);
db.prepare("INSERT INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', 'connected')").run(running.businessId);
db.prepare("INSERT OR REPLACE INTO subscriptions (business_id, plan_key, status) VALUES (?, 'growth', 'active')").run(running.businessId);
// The other signed up and has not connected WhatsApp yet.
db.prepare('DELETE FROM channels WHERE business_id = ?').run(trial.businessId);
db.prepare("INSERT OR REPLACE INTO subscriptions (business_id, plan_key, status) VALUES (?, 'starter', 'trial')").run(trial.businessId);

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

async function signIn(port) {
  const body = 'password=admin123';
  const res = await request(port, '/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  assert.equal(res.status, 302);
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

test('عيادة تجريبية مش نشطة، واللي شغالة هي النشطة', () => {
  const counts = platform.listBusinesses(db, { today }).counts;
  assert.equal(counts.all, 2);
  assert.equal(counts.active, 1, 'نشطة واحدة بس');
  assert.equal(counts.trial, 1);
  assert.equal(counts.attention, 1, 'التجريبية بلا قناة هي اللي تحتاج انتباه');
});

test('الكونسول والقائمة يعدّون نفس العيادات', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const cookie = await signIn(port);
    const overview = await request(port, '/admin', { headers: { Cookie: cookie } });
    assert.equal(overview.status, 200);
    const card = /المنشآت النشطة<\/span>[\s\S]{0,400}?class="stat-num"[^>]*>(\d+)/.exec(overview.body);
    assert.ok(card, 'كارت المنشآت النشطة موجود');
    assert.equal(card[1], '1');

    const list = await request(port, '/businesses', { headers: { Cookie: cookie } });
    assert.equal(list.status, 200);
    assert.ok(list.body.includes('2 منشأة مسجّلة · 1 نشطة · 1 تحتاج انتباه'), 'سطر القائمة يطابق الكارت');
  } finally {
    server.close();
  }
});
