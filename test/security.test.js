'use strict';
// The floor the app stands on: one clinic cannot reach another's thread, a
// password guess costs time, a cross-site POST is refused, the response headers
// are there, and content a patient typed is never turned into markup.
//
// Each test names the bug it would catch if it failed, because these are the
// findings of the audit, pinned so they cannot come back.

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const security = require('../src/lib/security');
const staff = require('../src/lib/staff');

/* ---------------- secrets and origin ---------------- */

test('a password is compared in constant time, and a length difference is a no', () => {
  assert.equal(security.safeEqual('admin123', 'admin123'), true);
  assert.equal(security.safeEqual('admin123', 'admin124'), false);
  assert.equal(security.safeEqual('admin123', 'admin1234'), false);
  assert.equal(security.safeEqual('', 'x'), false);
});

test('a POST from another origin is refused, a same-origin one is allowed', () => {
  const req = (method, headers) => ({ method, get: (name) => headers[String(name).toLowerCase()] || '' });
  assert.equal(security.originAllowed(req('POST', { host: 'app.example', origin: 'https://evil.example' })), false);
  assert.equal(security.originAllowed(req('POST', { host: 'app.example', origin: 'https://app.example' })), true);
  assert.equal(security.originAllowed(req('POST', { host: 'app.example', referer: 'https://evil.example/x' })), false);
  // A webhook and a curl post carry no Origin at all: they are allowed here and
  // then have to pass their own signature check.
  assert.equal(security.originAllowed(req('POST', { host: 'app.example' })), true);
  // Reads are never blocked by this.
  assert.equal(security.originAllowed(req('GET', { host: 'app.example', origin: 'https://evil.example' })), true);
});

test('the limiter stops a password guess after the allowed number of tries', () => {
  const limit = security.limiter({ windowMs: 60000, max: 3 });
  const calls = [];
  const next = () => calls.push('next');
  const req = { ip: '10.0.0.9', get: () => '' };
  const fakeRes = () => {
    const state = { code: 200, headers: {} };
    const res = {
      state,
      status(code) { state.code = code; return res; },
      set(name, value) { state.headers[name] = value; return res; },
      type() { return res; },
      send() { return state; },
    };
    return res;
  };
  for (let i = 0; i < 3; i++) limit(req, fakeRes(), next);
  assert.equal(calls.length, 3, 'the allowed attempts pass');
  const blockedRes = fakeRes();
  const blocked = limit(req, blockedRes, next);
  assert.equal(calls.length, 3, 'the next one does not reach the route');
  assert.equal(blocked.code, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
});

test('the weak-settings list names the defaults without printing any secret', () => {
  const weak = security.weakSettings({});
  assert.ok(weak.some((line) => /SESSION_SECRET/.test(line)));
  assert.ok(weak.some((line) => /ADMIN_PASSWORD/.test(line)));
  assert.ok(weak.some((line) => /CHANNEL_KEY/.test(line)));
  const clean = security.weakSettings({
    SESSION_SECRET: 'a-long-random-value', ADMIN_PASSWORD: 'another-one', CHANNEL_KEY: 'k', PUBLIC_BASE: 'https://x.example',
  });
  assert.deepEqual(clean, []);
  // Nothing in the warnings is ever the value of a secret.
  assert.ok(!weak.join(' ').includes('admin123'));
});

/* ---------------- the route floor, over real HTTP ---------------- */

const DB = path.join(os.tmpdir(), 'botstudio-security-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

let seeded = null;

// One clinic A and one clinic B, each with a conversation, created once for the
// whole file so every test reads the same rows.
function seed() {
  if (seeded) return seeded;
  const { getDb } = require('../src/store');
  const db = getDb();
  const biz = (serial, name, slug) => db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const a = biz('BS-900001', 'Clinic A', 'clinic-a');
  const b = biz('BS-900002', 'Clinic B', 'clinic-b');
  const bot = require('../src/lib/bot');
  const session = (businessId, phone) => {
    const id = bot.createSession(db, businessId);
    db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = ?, customer_name = 'Patient', status = 'open' WHERE id = ?")
      .run(phone, id);
    return id;
  };
  seeded = { db, a, b, sessionA: session(a, '966500000001'), sessionB: session(b, '966500000002') };
  return seeded;
}

function app() {
  const express2 = express();
  express2.disable('x-powered-by');
  express2.use(security.headers);
  express2.use(security.requireSameOrigin);
  express2.use(express.urlencoded({ extended: true }));
  // A session shim: the tests say who is logged in, the routes read it the same
  // way they read express-session's.
  express2.use((req, res, next) => {
    req.session = Object.assign({}, req.headers['x-test-session'] ? JSON.parse(req.headers['x-test-session']) : {});
    next();
  });
  express2.use('/inbox', require('../src/routes/inbox'));
  express2.use('/admin', require('../src/routes/admin'));
  return express2;
}

async function withServer(fn) {
  const server = http.createServer(app());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    await fn({ base });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('a clinic cannot mark another clinic\'s conversation done', async () => {
  const { db, a, sessionA, sessionB } = seed();
  await withServer(async ({ base }) => {
    const asClinicA = JSON.stringify({ staffBusinessId: a, staffName: 'A' });
    const res = await fetch(base + '/inbox/c/' + sessionB + '/done', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-test-session': asClinicA },
      body: '',
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    assert.match(String(res.headers.get('location')), /^\/inbox/);
    const untouched = db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionB);
    assert.equal(untouched.status, 'open', 'the other clinic\'s thread is untouched');

    // The same call on its own thread does work.
    await fetch(base + '/inbox/c/' + sessionA + '/done', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-test-session': asClinicA },
      body: '',
      redirect: 'manual',
    });
    assert.equal(db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionA).status, 'done');
  });
});

test('a clinic cannot reply into another clinic\'s conversation', async () => {
  const { db, a, sessionB } = seed();
  await withServer(async ({ base }) => {
    const res = await fetch(base + '/inbox/c/' + sessionB + '/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-test-session': JSON.stringify({ staffBusinessId: a }) },
      body: 'text=' + encodeURIComponent('رسالة من عيادة ثانية'),
      redirect: 'manual',
    });
    assert.equal(res.status, 302);
    const written = db.prepare("SELECT COUNT(*) AS c FROM chat_messages WHERE session_id = ? AND role = 'staff'").get(sessionB).c;
    assert.equal(written, 0, 'nothing was written into the other clinic\'s thread');
  });
});

test('every response carries the security headers', async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(base + '/inbox/login');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'same-origin');
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /default-src 'self'/);
    assert.equal(res.headers.get('x-powered-by'), null, 'the server does not advertise itself');
  });
});

test('a cross-origin form post never reaches a route', async () => {
  const { sessionB, b } = seed();
  await withServer(async ({ base }) => {
    const res = await fetch(base + '/inbox/c/' + sessionB + '/done', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example',
        'x-test-session': JSON.stringify({ staffBusinessId: b }),
      },
      body: '',
      redirect: 'manual',
    });
    assert.equal(res.status, 403);
  });
});

test('the owner login is rate limited and does not accept a wrong password', async () => {
  await withServer(async ({ base }) => {
    let last = null;
    for (let i = 0; i < 11; i++) {
      last = await fetch(base + '/admin/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'password=wrong',
        redirect: 'manual',
      });
    }
    assert.equal(last.status, 429, 'the eleventh try is refused');
  });
});

test('a message a patient typed is rendered as text, never as markup', async () => {
  const { db, a, sessionA } = seed();
  db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES (?, 'user', ?)")
    .run(sessionA, '<script>alert(1)</script><img src=x onerror=alert(2)>');
  await withServer(async ({ base }) => {
    const res = await fetch(base + '/inbox/c/' + sessionA, {
      headers: { 'x-test-session': JSON.stringify({ staffBusinessId: a, staffName: 'A' }) },
    });
    const html = await res.text();
    assert.ok(!html.includes('<script>alert(1)</script>'), 'the script tag is escaped');
    assert.ok(!html.includes('onerror=alert(2)>'), 'the attribute is escaped');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'and the text is still readable');
  });
});

test('a field name from the browser cannot reach the SQL', () => {
  const { db, a } = seed();
  const crm = require('../src/lib/crm');
  const customer = db.prepare("INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, 'أصل', '966500000009', '966500000009')").run(a);
  const id = customer.lastInsertRowid;
  crm.updateCustomer(db, id, a, { name: 'اسم جديد', 'name = (SELECT 1)': 'x', bogus: 'y' });
  const row = db.prepare('SELECT name FROM customers WHERE id = ?').get(id);
  assert.equal(row.name, 'اسم جديد', 'the allowed field was written');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM customers').get().c, 1, 'the table is intact');
});

test('the session cookie is httpOnly, sameSite, and secure only over https', () => {
  const plain = security.sessionCookie({ get: () => '', protocol: 'http' });
  assert.equal(plain.httpOnly, true);
  assert.equal(plain.sameSite, 'lax');
  assert.equal(plain.secure, false);
  const tunnel = security.sessionCookie({ get: (n) => (n === 'x-forwarded-proto' ? 'https' : ''), protocol: 'http' });
  assert.equal(tunnel.secure, true, 'behind the tunnel the cookie is secure');
});

test('the thread guard is one function, so no route can forget it', () => {
  const { db, a, b, sessionB } = seed();
  const scopeA = { isAdmin: false, businessId: a };
  const adminScope = { isAdmin: true, businessId: null };
  assert.equal(staff.sessionInScope(db, scopeA, sessionB), null, 'another clinic sees nothing');
  assert.ok(staff.sessionInScope(db, adminScope, sessionB), 'the platform owner may look');
  assert.equal(staff.sessionInScope(db, scopeA, 'not-a-session'), null);
});
