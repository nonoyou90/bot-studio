'use strict';
// الواجهة الإنجليزية: الزائر يختار اللغة، فتتحول إطار الصفحة والأبواب والعناوين،
// والبيانات اللي كتبتها العيادة تفضل زي ما هي.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-i18n-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const { nowParts } = require('../src/lib/time');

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
    if (opts.body) req.end(); else req.end();
  });
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة اللغة', 'lang', 'الرياض', '0113333333', '966113333333', 'Asia/Riyadh', 'SAR', 'BS-779001', 'سارة')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');
  const today = nowParts('Asia/Riyadh').date;
  db.prepare(`INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
    VALUES (?, ?, ?, 'محمد سامي', '0551234567', ?, ?, 'confirmed', 'chat')`)
    .run(biz, doc, svc, today + ' 10:00', today + ' 10:30');
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', '0113333333', 'owner')").run(biz);
  return biz;
}

async function signIn(port) {
  const form = 'serial=BS-779001&phone=0113333333';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  return (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

test('عربي بالافتراضي، وإنجليزي لما الشخص يختار', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const ar = await request(port, '/bookings', { headers: { Cookie: cookie } });
  assert.equal(ar.status, 200);
  assert.match(ar.body, /<html lang="ar" dir="rtl"/);
  assert.match(ar.body, /الحجوزات/);
  assert.doesNotMatch(ar.body, />Patient</);

  // the switch itself
  const body = 'lang=en';
  const post = await request(port, '/lang', {
    method: 'POST',
    headers: {
      Cookie: cookie, Referer: 'http://127.0.0.1:' + port + '/bookings',
      'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body),
    },
    body,
  });
  assert.equal(post.status, 302);
  assert.equal(post.headers.location, '/bookings');
  const langCookie = (post.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  assert.match(langCookie, /bs-lang=en/);

  const en = await request(port, '/bookings', { headers: { Cookie: cookie + '; ' + langCookie } });
  assert.equal(en.status, 200);
  assert.match(en.body, /<html lang="en" dir="ltr"/);
  assert.match(en.body, />Patient</);
  assert.match(en.body, />Bookings</);
  // التاريخ والوقت والعملة بالإنجليزي، زي ما القارئ الإنجليزي بيقراهم
  assert.match(en.body, /SAR/);
  assert.doesNotMatch(en.body, /ر\.س/);
  assert.match(en.body, /(AM|PM)/);
  assert.match(en.body, /\d{1,2}:\d{2} (AM|PM)/);
  // بيانات العيادة تفضل زي ما هي
  assert.match(en.body, /محمد سامي/);
  assert.match(en.body, /تنظيف الأسنان/);

  // والرجوع للعربي
  const backBody = 'lang=ar';
  const back = await request(port, '/lang', {
    method: 'POST',
    headers: {
      Cookie: cookie + '; ' + langCookie, Referer: 'http://127.0.0.1:' + port + '/bookings',
      'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(backBody),
    },
    body: backBody,
  });
  assert.equal(back.status, 302);
  const arCookie = (back.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const ar2 = await request(port, '/bookings', { headers: { Cookie: cookie + '; ' + arCookie } });
  assert.match(ar2.body, /<html lang="ar" dir="rtl"/);
});

test('لغة غير مدعومة ما بتتخزّنش', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);
  const body = 'lang=fr';
  const post = await request(port, '/lang', {
    method: 'POST',
    headers: {
      Cookie: cookie, Referer: 'http://127.0.0.1:' + port + '/bookings',
      'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body),
    },
    body,
  });
  assert.equal(post.status, 302);
  const c = (post.headers['set-cookie'] || []).map((x) => x.split(';')[0]).join('; ');
  assert.match(c, /bs-lang=ar/);
});
