'use strict';
// الخطوة الثانية عند الدخول: كلمة السر توصل للسؤال، والكود هو اللي يدخّل. وكود
// الاسترجاع ينفع مرة وحدة، عشان الجوال الضايع ما يقفل الحساب.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-mfalogin-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');
const staff = require('../src/lib/staff');
const mfa = require('../src/lib/mfa');
const totp = require('../src/lib/totp');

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
    name: 'عيادة الخطوة الثانية',
    owner: 'د. ريم',
    phone: '+966 55 800 2000',
    email: 'mfa@clinic.sa',
    city: 'الرياض',
    source: 'signup',
  });
  const owner = db.prepare("SELECT id FROM staff_contacts WHERE business_id = ? AND role = 'owner'").get(out.businessId);
  staff.setPassword(db, out.businessId, owner.id, 'Rima-2026-clinic');
  return { db, out, ownerId: owner.id };
}

function post(port, urlPath, values, cookie) {
  const headers = { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port };
  if (cookie) headers.cookie = cookie;
  return request(port, urlPath, { method: 'POST', headers, body: form(values) });
}

test('كلمة السر لوحدها ما تدخّل حساب عليه خطوة ثانية، والكود يدخّل', async () => {
  const { db, out, ownerId } = seed();
  const start = mfa.begin(db, ownerId, out.serial);
  const enrolled = mfa.confirm(db, ownerId, totp.code(start.secret, Date.now()));
  assert.equal(enrolled.ok, true);
  const server = await listen();
  const port = server.address().port;
  try {
    const login = await post(port, '/inbox/login', { serial: out.serial, password: 'Rima-2026-clinic' });
    assert.equal(login.status, 302);
    assert.equal(String(login.headers.location), '/inbox/mfa', 'the password stops at the question');
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
    assert.ok(cookie);

    const question = await request(port, '/inbox/mfa', { headers: { cookie } });
    assert.equal(question.status, 200);
    assert.match(question.body, /name="code"/);
    assert.match(question.body, /recovery=1/, 'the way out is on the same screen');

    const wrong = await post(port, '/inbox/mfa', { code: '000000' }, cookie);
    assert.match(String(wrong.headers.location), /err=/);

    // The code that confirmed enrolment is spent; the next one signs in.
    const good = await post(port, '/inbox/mfa', { code: totp.code(start.secret, Date.now() + 30000) }, cookie);
    assert.equal(String(good.headers.location), '/inbox');
    const cookie2 = String(good.headers['set-cookie'] || '').split(';')[0] || cookie;
    const inside = await request(port, '/inbox', { headers: { cookie: cookie2 } });
    assert.equal(inside.status, 200, 'the console opens after the code');
  } finally {
    server.close();
  }
});

test('كود الاسترجاع يدخّل مرة وحدة، ويقول كم بقي', async () => {
  const { db, out, ownerId } = seed();
  const start = mfa.begin(db, ownerId, out.serial);
  const done = mfa.confirm(db, ownerId, totp.code(start.secret, Date.now()));
  const code = done.recoveryCodes[0];
  const server = await listen();
  const port = server.address().port;
  try {
    const login = await post(port, '/inbox/login', { serial: out.serial, password: 'Rima-2026-clinic' });
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
    const used = await post(port, '/inbox/mfa', { recovery: code }, cookie);
    assert.equal(used.status, 302);
    const where = decodeURIComponent(String(used.headers.location));
    assert.match(where, /^\/inbox\?ok=/);
    assert.match(where, /استرجاع/);
    assert.match(where, /9/, 'it says how many are left');

    // Same code again, a fresh sign-in: refused.
    const again = await post(port, '/inbox/login', { serial: out.serial, password: 'Rima-2026-clinic' });
    const cookie2 = String(again.headers['set-cookie'] || '').split(';')[0];
    const reuse = await post(port, '/inbox/mfa', { recovery: code }, cookie2);
    assert.match(String(reuse.headers.location), /^\/inbox\/mfa\?err=/);
  } finally {
    server.close();
  }
});

test('حساب ما عليه خطوة ثانية يدخل زي ما هو', async () => {
  const { out } = seed();
  const server = await listen();
  const port = server.address().port;
  try {
    const login = await post(port, '/inbox/login', { serial: out.serial, password: 'Rima-2026-clinic' });
    assert.equal(String(login.headers.location), '/inbox', 'no question when nothing is enrolled');
  } finally {
    server.close();
  }
});
