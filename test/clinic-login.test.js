'use strict';
// دخول العيادة: الرقم التسلسلي + كلمة سر. رقم الجوال بيفضل للتواصل، وما بقاش
// مفتاح دخول بعد ما العيادة تحدّد كلمة سر.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-cliniclogin-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');
const staff = require('../src/lib/staff');

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}
function form(values) { return new URLSearchParams(values).toString(); }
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
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM serials').run();
  db.exec('PRAGMA foreign_keys = ON');
  const out = signup.provision(db, {
    name: 'عيادة الدخول',
    owner: 'د. ريم',
    phone: '+966 55 800 1000',
    email: 'login@clinic.sa',
    city: 'الرياض',
    source: 'signup',
  });
  return { db, out };
}

test('أول كلمة سر: الرقم التسلسلي ورقم الجوال مرة واحدة، وبعدها الجوال ما بيدخلش', async () => {
  const { db, out } = seed();
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  try {
    // Before any password, the phone still works, and the login page offers the way in.
    const page = await request(port, '/inbox/login');
    assert.equal(page.status, 200);
    assert.match(page.body, /set-password/);

    const setPage = await request(port, '/inbox/set-password');
    assert.equal(setPage.status, 200);
    assert.match(setPage.body, /name="password2"/);

    const weak = await request(port, '/inbox/set-password', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000', password: '1234', password2: '1234' }),
    });
    assert.match(String(weak.headers.location), /err=/);

    const mismatch = await request(port, '/inbox/set-password', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000', password: 'Rima-2026-clinic', password2: 'Rima-2026-clinicx' }),
    });
    assert.match(String(mismatch.headers.location), /err=/);

    const set = await request(port, '/inbox/set-password', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000', password: 'Rima-2026-clinic', password2: 'Rima-2026-clinic' }),
    });
    assert.equal(set.status, 302);
    assert.match(String(set.headers.location), /^\/inbox\?ok=/);
    const cookie = String(set.headers['set-cookie'] || '').split(';')[0];

    const saved = db.prepare('SELECT password_hash, password_set_at FROM staff_contacts WHERE business_id = ? AND role = ?').get(out.businessId, 'owner');
    assert.ok(saved.password_hash && saved.password_hash.startsWith('scrypt:'));
    assert.ok(saved.password_set_at);

    // The number stops being a key the moment a password exists.
    const byPhone = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000' }),
    });
    assert.match(String(byPhone.headers.location), /err=/);
    assert.match(decodeURIComponent(String(byPhone.headers.location)), /كلمة سر/);

    // And the password gets in.
    const byPassword = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, password: 'Rima-2026-clinic' }),
    });
    assert.equal(byPassword.status, 302);
    assert.equal(byPassword.headers.location, '/inbox');

    const wrong = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, password: 'wrong-password' }),
    });
    assert.match(String(wrong.headers.location), /err=/);

    // A second person cannot set the first password again behind the owner's back.
    const again = await request(port, '/inbox/set-password', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000', password: 'Another-2026-x', password2: 'Another-2026-x' }),
    });
    assert.match(String(again.headers.location), /err=/);
    assert.match(decodeURIComponent(String(again.headers.location)), /كلمة سر بالفعل/);

    // The session from the set-password screen is a real staff session.
    const inbox = await request(port, '/inbox', { headers: { cookie } });
    assert.equal(inbox.status, 200);
  } finally {
    server.close();
  }
});

test('عيادة من غير كلمة سر لسه بتدخل برقمها (الحسابات القديمة)', () => {
  const { db, out } = seed();
  const legacy = staff.loginStaff(db, out.serial, '+966 55 800 1000');
  assert.equal(legacy.ok, true);
  assert.equal(legacy.isOwner, true);
  assert.equal(staff.clinicHasPassword(db, out.businessId), false);
});

test('عيادة اتطلب منها كلمة سر ما بتشوفش أي شاشة قبل ما تحددها', async () => {
  const { db, out } = seed();
  db.prepare('UPDATE businesses SET password_required = 1 WHERE id = ?').run(out.businessId);
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  try {
    // The phone still signs in, but the gate sends it straight to the password.
    const login = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000' }),
    });
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
    const blocked = await request(port, '/inbox', { headers: { cookie } });
    assert.equal(blocked.status, 302);
    assert.match(String(blocked.headers.location), /^\/inbox\/set-password/);

    const set = await request(port, '/inbox/set-password', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: out.serial, phone: '+966 55 800 1000', password: 'Desk-2026-clinic', password2: 'Desk-2026-clinic' }),
    });
    const fresh = String(set.headers['set-cookie'] || '').split(';')[0];
    const open = await request(port, '/inbox', { headers: { cookie: fresh } });
    assert.equal(open.status, 200, 'بعد كلمة السر المفروضة لازم الشاشة تفتح');
  } finally {
    server.close();
  }
});

test('صفحات الدخول ما فيها شهادة منسوبة لعميل مش حقيقي', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    for (const path of ['/inbox/login', '/inbox/set-password', '/admin/login']) {
      const page = await request(port, path);
      assert.equal(page.status, 200, path);
      assert.ok(!/أ\. ريم الحربي/.test(page.body), 'شهادة منسوبة لعميل في ' + path);
      assert.ok(!/عيادة النخبة لطب الأسنان/.test(page.body), 'اسم عيادة تجريبية كشهادة في ' + path);
    }
  } finally {
    server.close();
  }
});

test('«اخرج من كل الأجهزة» بيقفل الجلسات التانية كلها', async () => {
  const { db, out } = seed();
  staff.setPassword(db, out.businessId, db.prepare("SELECT id FROM staff_contacts WHERE business_id = ? AND role = 'owner'").get(out.businessId).id, 'Desk-2026-clinic');
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const login = () => request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
    body: form({ serial: out.serial, password: 'Desk-2026-clinic' }),
  });
  try {
    const first = await login();
    const cookieA = String(first.headers['set-cookie'] || '').split(';')[0];
    const second = await login();
    const cookieB = String(second.headers['set-cookie'] || '').split(';')[0];
    assert.equal((await request(port, '/inbox', { headers: { cookie: cookieA } })).status, 200);
    assert.equal((await request(port, '/inbox', { headers: { cookie: cookieB } })).status, 200);

    const out1 = await request(port, '/inbox/logout-everywhere', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie: cookieB },
    });
    assert.equal(out1.status, 302);
    assert.match(String(out1.headers.location), /^\/inbox\/login/);

    // The other device is out too, and the one that pressed the button is out.
    const stale = await request(port, '/inbox', { headers: { cookie: cookieA } });
    assert.equal(stale.status, 302);
    assert.match(String(stale.headers.location), /^\/inbox\/login/);
    const self = await request(port, '/inbox', { headers: { cookie: cookieB } });
    assert.equal(self.status, 302);

    // And a fresh sign-in still works.
    const again = await login();
    assert.equal(again.status, 302);
    assert.equal(again.headers.location, '/inbox');
  } finally {
    server.close();
  }
});
