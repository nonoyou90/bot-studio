'use strict';
// /channels in English: the two places that print a time — the last message
// that came in, and the channel event log — used the Arabic formatter whatever
// the language, so an English screen said «اليوم 12:37 ص». A time is not data
// the clinic wrote: it reads in the page's language, like every other date.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-channels-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const diag = require('../src/lib/wa-diag');

const SERIAL = 'BS-671201';
const PHONE = '0110001201';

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
  db.prepare('DELETE FROM channel_events').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة القنوات', 'chan', 'الرياض', 'حي النخيل', ?, '966511000201', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(PHONE, SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'د. ريم العتيبي', ?, 'owner')")
    .run(biz, PHONE);
  db.prepare("INSERT INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', 'connected')").run(biz);
  db.prepare("INSERT INTO channel_events (business_id, kind, detail) VALUES (?, 'connected', 'the number was linked')").run(biz);
  diag.recordHit(db, {
    businessId: biz, phoneNumberId: '109876543210123', from: '966501234567',
    name: 'سعد الحربي', body: 'السلام عليكم', outcome: 'received',
  });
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

test('شاشة القنوات بالإنجليزي: الوقت بالإنجليزي، والرسالة الواردة زي ما هي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const page = await request(port, '/channels', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);
  assert.ok(page.body.includes('Last message in'), 'سطر الرسالة الواردة مش إنجليزي');
  assert.ok(page.body.includes('Incoming message'), 'نوع الرسالة مش إنجليزي');
  assert.ok(page.body.includes('سعد الحربي'), 'اسم المريض مش ظاهر زي ما هو');

  // الوقت: ولا كلمة عربي، وشكل ساعة إنجليزي
  assert.ok(!page.body.includes('اليوم'), 'الوقت لسه عربي: «اليوم»');
  assert.ok(!/[\u0600-\u06FF]\s*\d/.test(page.body), 'فيه وقت عربي في الصفحة');
  assert.match(page.body, /\d{1,2}:\d{2}/, 'مفيش وقت ظاهر خالص');

  // وسطر أحداث القناة كمان
  assert.ok(page.body.includes('The latest channel events'), 'سطر أحداث القناة مش إنجليزي');
  assert.ok(!page.body.includes('آخر أحداث القناة'), 'عنوان أحداث القناة لسه عربي');
});

test('ونفس الشاشة بالعربي بتفضل عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/channels', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('آخر رسالة وصلت'), 'السطر العربي مش ظاهر');
  assert.ok(page.body.includes('اليوم'), 'الوقت العربي مش ظاهر');
  assert.ok(!page.body.includes('Last message in'), 'سطر إنجليزي في الشاشة العربي');
});
