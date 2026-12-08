'use strict';
// التطبيق على الجوال: المتصفح بيقرا مانيفست، الأيقونات موجودة، فيه صفحة بتشرح
// التثبيت، وصفحة تعريف لما الجوال يفتح التطبيق من غير شبكة.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-app-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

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

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة التطبيق', 'app', 'الرياض', '0112222222', '966112222222', 'Asia/Riyadh', 'SAR', 'BS-778001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', '0112222222', 'owner')").run(biz);
  return biz;
}

test('المانيفست بيقول للمتصفح إن ده تطبيق كامل الشاشة', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const res = await request(port, '/manifest.webmanifest');
  assert.equal(res.status, 200);
  assert.match(String(res.headers['content-type']), /manifest\+json/);
  const m = JSON.parse(res.body);
  assert.equal(m.display, 'standalone');
  assert.equal(m.dir, 'rtl');
  assert.equal(m.lang, 'ar');
  assert.equal(m.start_url, '/inbox');
  assert.equal(m.scope, '/');
  assert.equal(m.theme_color, '#0E7C86');
  assert.ok(m.icons.length >= 3);
  assert.ok(m.icons.some((i) => i.sizes === '192x192'));
  assert.ok(m.icons.some((i) => i.sizes === '512x512'));
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  assert.ok(m.shortcuts.length >= 2);
});

test('الأيقونات وصفحة الانقطاع موجودة وبتتقدم', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  for (const icon of ['icon-192.png', 'icon-512.png', 'icon-512-maskable.png', 'apple-touch-icon.png']) {
    const res = await request(port, '/assets/icons/' + icon);
    assert.equal(res.status, 200, icon);
    assert.match(String(res.headers['content-type']), /image\/png/);
    assert.ok(res.body.length > 1000, icon + ' صغيرة أوي');
  }
  const offline = await request(port, '/assets/offline.html');
  assert.equal(offline.status, 200);
  assert.match(offline.body, /ما فيه اتصال/);
});

test('صفحة التطبيق محتاجة دخول، وبعد الدخول بتشرح التثبيت', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const anon = await request(port, '/app');
  assert.equal(anon.status, 302);
  assert.match(String(anon.headers.location), /inbox\/login/);

  const form = 'serial=BS-778001&phone=0112222222';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  assert.ok(cookie, 'ما في كوكي بعد الدخول');

  const page = await request(port, '/app', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /التطبيق على جوالك/);
  assert.match(page.body, /إضافة إلى الشاشة الرئيسية/);
  // ورأس كل صفحة بيحمّل المانيفست والأيقونة، وإلا المتصفح ما بيعرضش التثبيت
  assert.match(page.body, /rel="manifest" href="\/manifest.webmanifest"/);
  assert.match(page.body, /rel="apple-touch-icon"/);
  assert.match(page.body, /name="theme-color"/);
  assert.match(page.body, /src="\/assets\/install.js"/);
});
