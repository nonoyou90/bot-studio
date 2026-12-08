'use strict';
// /app in English: the install screen was written in Arabic only, so an English
// reader got an Arabic page under an English shell. Every line of it now has an
// English twin beside it. The clinic's own name stays as it was written.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-app-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

const SERIAL = 'BS-671202';
const PHONE = '0110001202';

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
    req.end(opts.body || undefined);
  });
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة التطبيق', 'app-en', 'الرياض', 'حي النخيل', ?, '966511000202', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(PHONE, SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'د. ريم العتيبي', ?, 'owner')")
    .run(biz, PHONE);
  return biz;
}

async function signIn(port) {
  const form = 'serial=' + SERIAL + '&phone=' + PHONE;
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  return (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

test('شاشة التطبيق بالإنجليزي: كل سطر إلها توأم إنجليزي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const page = await request(port, '/app', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);
  assert.ok(page.body.includes('The app on your phone'), 'عنوان الكارت مش إنجليزي');
  assert.ok(page.body.includes('On iPhone'), 'خطوات الآيفون مش إنجليزية');
  assert.ok(page.body.includes('On Android'), 'خطوات أندرويد مش إنجليزية');
  assert.ok(page.body.includes('What changes'), 'كارت اللي بيتغير مش إنجليزي');
  assert.ok(page.body.includes('Add to Home Screen'), 'خطوة الشاشة الرئيسية مش إنجليزية');

  // ولا سطر من كلام الشاشة نفسها لسه عربي
  // النص المرئي بس: زر التثبيت في الهيدر شايل نفس الكلمتين في aria-label،
  // وده اسم مخفي مش سطر على الشاشة.
  for (const arabic of ['التطبيق على جوالك</h3>', 'على الآيفون</h3>', 'على أندرويد</h3>', 'اللي بيتغير</h3>', 'أضف التطبيق</button>']) {
    assert.ok(!page.body.includes(arabic), 'سطر لسه عربي: ' + arabic);
  }
  // واسم العيادة زي ما هو، مش مترجم
  assert.ok(page.body.includes('عيادة التطبيق'), 'اسم العيادة اتغيّر');
});

test('ونفس الشاشة بالعربي بتفضل عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/app', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('التطبيق على جوالك'), 'عنوان الكارت العربي مش ظاهر');
  assert.ok(page.body.includes('على الآيفون'), 'خطوات الآيفون العربي مش ظاهرة');
  assert.ok(!page.body.includes('The app on your phone'), 'سطر إنجليزي في الشاشة العربي');
});
