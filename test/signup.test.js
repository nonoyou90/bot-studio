'use strict';
// التسجيل الذاتي من الموقع: العيادة تفتح حسابها بنفسها من غير سيريال ومن غير بطاقة،
// وتطلع من نفس الباب اللي بيطلع منه التفعيل بالسيريال: حساب، اشتراك تجربة، سيريال
// هو مفتاح الدخول، رقم الواتساب كمسؤول، وأسبوع دوام كامل.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-signup-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');
const plans = require('../src/lib/plans');
const { addDays, nowParts } = require('../src/lib/time');

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function form(values) {
  return new URLSearchParams(values).toString();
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

function fresh() {
  const db = open(DB);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM serials').run();
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

const CLINIC = {
  name: 'عيادة الابتسامة',
  owner: 'د. ريم العتيبي',
  phone: '+966 55 612 3480',
  email: 'rima@smile-clinic.sa',
  city: 'جدة',
  vertical: 'clinic',
};

test('التسجيل الذاتي بيفتح حساب كامل ويطلّع سيريال هو مفتاح الدخول', () => {
  const db = fresh();
  const out = signup.provision(db, Object.assign({ source: 'signup' }, CLINIC));

  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(out.businessId);
  assert.equal(biz.name, CLINIC.name);
  assert.equal(biz.city, 'جدة');
  assert.equal(biz.serial, out.serial);
  assert.match(out.serial, /^BS-\d{6}$/);

  const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(biz.id);
  assert.equal(sub.status, 'trial');
  assert.equal(sub.plan_key, 'starter');
  assert.equal(sub.trial_ends_at, addDays(nowParts('Asia/Riyadh').date, plans.TRIAL_DAYS));

  const serial = db.prepare('SELECT * FROM serials WHERE serial = ?').get(out.serial);
  assert.equal(serial.status, 'redeemed');
  assert.equal(serial.business_id, biz.id);
  assert.equal(serial.created_by, 'self-signup');

  const owner = db.prepare("SELECT * FROM staff_contacts WHERE business_id = ? AND role = 'owner'").get(biz.id);
  assert.equal(owner.name, CLINIC.owner);
  assert.equal(owner.phone, CLINIC.phone);

  const hours = db.prepare('SELECT COUNT(*) c FROM business_hours WHERE business_id = ?').get(biz.id).c;
  assert.equal(hours, 7, 'أسبوع دوام كامل');

  const channel = db.prepare("SELECT * FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(biz.id);
  assert.equal(channel.status, 'off', 'القناة تبدأ مقفولة لحد ما يربطها');

  const event = db.prepare("SELECT * FROM channel_events WHERE business_id = ? AND kind = 'signup'").get(biz.id);
  assert.ok(event, 'التسجيل نفسه مسجّل في سجل العيادة');
});

test('نفس رقم الواتساب ما بيفتحش عيادة ثانية', () => {
  const db = fresh();
  signup.provision(db, Object.assign({ source: 'signup' }, CLINIC));
  assert.throws(
    () => signup.provision(db, Object.assign({}, CLINIC, { name: 'عيادة ثانية', email: 'x@y.sa' })),
    (err) => err.code === 'phone_taken'
  );
  assert.equal(db.prepare('SELECT COUNT(*) c FROM businesses').get().c, 1);
});

test('البيانات الناقصة بترجع بسبب واضح', () => {
  const db = fresh();
  const bad = (patch, code) => assert.throws(
    () => signup.provision(db, Object.assign({}, CLINIC, patch)),
    (err) => err.code === code
  );
  bad({ name: '  ' }, 'name');
  bad({ phone: '1234' }, 'phone');
  bad({ email: 'rima@' }, 'email');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM businesses').get().c, 0, 'ما انفتح ولا حساب');
});

test('السيريال المتفعّل بيوقف عند حدّه: التفعيل بالسيريال ما بيقبل سيريال مستخدم', () => {
  const db = fresh();
  db.prepare("INSERT INTO serials (serial, plan_key, status) VALUES ('BS-123456', 'growth', 'unused')").run();
  const out = signup.provision(db, Object.assign({ source: 'activate', serial: 'BS-123456' }, CLINIC));
  assert.equal(out.planKey, 'growth', 'الخطة بتيجي من السيريال');
  assert.throws(
    () => signup.provision(db, Object.assign({}, CLINIC, { serial: 'BS-123456', phone: '+966 55 000 1111', email: 'b@c.sa' })),
    (err) => err.code === 'used'
  );
  assert.throws(
    () => signup.provision(db, Object.assign({}, CLINIC, { serial: 'BS-000000', phone: '+966 55 000 2222', email: 'c@d.sa' })),
    (err) => err.code === 'missing'
  );
  assert.equal(db.prepare('SELECT COUNT(*) c FROM businesses').get().c, 1);
});

test('الصفحة بتفتح، والتسجيل بيدخّل العيادة على طول، والسيريال بيبان مرة واحدة', async (t) => {
  const db = fresh();
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  try {
    const page = await request(port, '/signup');
    assert.equal(page.status, 200);
    assert.match(page.body, /name="phone"/);
    assert.match(page.body, /افتح الحساب/);

    const posted = await request(port, '/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ name: CLINIC.name, owner: CLINIC.owner, phone: CLINIC.phone, email: CLINIC.email, city: 'جدة', vertical: 'clinic', password: 'Rima-2026-clinic', password2: 'Rima-2026-clinic' }),
    });
    assert.equal(posted.status, 302);
    assert.equal(posted.headers.location, '/signup/done');
    const cookie = String(posted.headers['set-cookie'] || '');
    assert.match(cookie, /connect\.sid/);

    const biz = db.prepare('SELECT * FROM businesses WHERE name = ?').get(CLINIC.name);
    assert.ok(biz, 'الحساب اتعمل');

    const done = await request(port, '/signup/done', { headers: { cookie: cookie.split(';')[0] } });
    assert.equal(done.status, 200);
    assert.ok(done.body.includes(biz.serial), 'رقم الدخول ظاهر للعيادة');

    // ويدخل برقم العيادة وكلمة السر من صفحة الدخول العادية
    const login = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: biz.serial, password: 'Rima-2026-clinic' }),
    });
    assert.equal(login.status, 302);
    assert.match(String(login.headers.location), /^\/inbox/);

    // ورقم مسجل ما بيفتحش حساب تاني من الموقع
    const again = await request(port, '/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ name: 'عيادة تانية', phone: CLINIC.phone, email: 'z@z.sa', password: 'Another-2026-x', password2: 'Another-2026-x' }),
    });
    assert.equal(again.status, 400);
    assert.match(again.body, /مسجل لعيادة موجودة/);
  } finally {
    server.close();
  }
});
