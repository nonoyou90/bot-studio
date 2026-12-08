'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// Two things the first screen in the product gets wrong if nobody looks: a
// count whose noun does not agree with it, and a rail foot that draws the same
// person twice on the console.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-hero-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';
delete process.env.DEMO_MODE;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');

const db = open(DB);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const biz = signup.provision(db, {
  name: 'عيادة النخبة لطب الأسنان', owner: 'د. ريم العتيبي', phone: '+966 55 612 3480',
  email: 'rima@elite.sa', city: 'الرياض', password: 'Rima-2026-clinic', source: 'signup',
}).businessId;
const doc = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. ريم')").run(biz).lastInsertRowid;
const svc = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف', 300, 30)").run(biz).lastInsertRowid;
db.prepare("UPDATE channels SET status = 'connected' WHERE business_id = ?").run(biz);
// Five of each, so the plural is the case under test.
for (let i = 0; i < 5; i++) {
  // Stamped on the clinic's own day, not on UTC: between 21:00 and midnight UTC
  // the Riyadh date is already tomorrow, and datetime('now') then counts as
  // yesterday on the panel.
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone, status, channel, updated_at) VALUES (?, ?, '{}', ?, ?, 'open', 'whatsapp', ?)")
    .run('hero_' + i, biz, 'مريض ' + i, '0550000' + i, today + ' 1' + i + ':00');
  db.prepare("INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status) VALUES (?,?,?,?,?,?,?,'confirmed')")
    .run(biz, doc, svc, 'مريض ' + i, '0550000' + i, today + ' 1' + i + ':00', today + ' 1' + i + ':30');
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
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test('the login panel says five conversations, not five conversation', async (t) => {
  const server = await listen();
  t.after(() => { server.closeAllConnections(); server.close(); });
  const res = await request(server.address().port, '/admin/login');
  assert.equal(res.status, 200);
  assert.match(res.body, /محادثات اليوم/, 'conversations in the plural at five');
  assert.match(res.body, /حجوزات اليوم/, 'bookings in the plural at five');
  assert.ok(!/محادثة اليوم/.test(res.body), 'never "5 محادثة"');
  assert.ok(!/حجز اليوم/.test(res.body), 'never "5 حجز"');
});

test('the console rail foot names the owner once, not twice', async (t) => {
  const server = await listen();
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = server.address().port;
  const body = new URLSearchParams({ password: 'admin123' }).toString();
  const login = await request(port, '/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  assert.equal(login.status, 302);
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const page = await request(port, '/admin', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  const foot = page.body.split('rail-foot')[1] || '';
  assert.ok(!/rail-clinic/.test(foot), 'no clinic card on the console: there is no clinic');
  assert.match(foot, /rail-user/, 'the person row is the one that names the owner');
  // Once as the row's own label, once as the avatar's tooltip - the same card,
  // not two cards. A clinic card would print the name a third time.
  assert.strictEqual((foot.match(/<strong>مالك المنصة<\/strong>/g) || []).length, 1, 'one card names the owner');
});
