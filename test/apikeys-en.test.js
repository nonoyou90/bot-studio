'use strict';
// /api-keys in English: the last screen in the console that was Arabic only.
// Its chrome follows the language setting like everything else — headings,
// empty states, form labels, the endpoint list and the HMAC explanation — while
// the curl sample stays code and the name inside its JSON body stays as data.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-apikeys-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

const SERIAL = 'BS-671203';
const PHONE = '0110001203';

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
     VALUES ('عيادة المفاتيح', 'keys-en', 'الرياض', 'حي النخيل', ?, '966511000203', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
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

test('شاشة المفاتيح بالإنجليزي: العناوين والنماذج والشرح إنجليزي، والكود يفضل كود', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const page = await request(port, '/api-keys', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);
  assert.ok(page.body.includes('No keys yet'), 'حالة الفاضي مش إنجليزية');
  assert.ok(page.body.includes('Key name'), 'اسم الحقل مش إنجليزي');
  assert.ok(page.body.includes('No webhooks yet'), 'حالة الويب هوك الفاضية مش إنجليزية');
  assert.ok(page.body.includes('Three lines are enough'), 'عنوان الاستخدام مش إنجليزي');
  assert.ok(page.body.includes('The clinic, the date, the time and the currency'), 'وصف ping مش إنجليزي');
  assert.ok(page.body.includes('HMAC-SHA256'), 'شرح التوقيع مش ظاهر');

  // الكود يفضل كود، والاسم في الـ JSON يفضل عربي لأنه بيانات
  assert.ok(page.body.includes('curl -H "Authorization: Bearer bsk_..."'), 'سطر الكود مش ظاهر');
  assert.ok(page.body.includes('"patient_name":"محمد"'), 'الاسم في الـ JSON اتغيّر');

  // ولا عنوان من عناوين الشاشة لسه عربي
  for (const arabic of ['المفاتيح</h3>', 'الويب هوكس</h3>', 'الاستخدام</h3>', 'أنشئ مفتاح</button>', 'ما فيه مفاتيح بعد']) {
    assert.ok(!page.body.includes(arabic), 'سطر لسه عربي: ' + arabic);
  }
  // واسم العيادة زي ما هو
  assert.ok(page.body.includes('عيادة المفاتيح'), 'اسم العيادة اتغيّر');
});

test('ونفس الشاشة بالعربي بتفضل عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/api-keys', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('ما فيه مفاتيح بعد'), 'حالة الفاضي العربي مش ظاهرة');
  assert.ok(page.body.includes('ثلاثة أسطر تكفي'), 'عنوان الاستخدام العربي مش ظاهر');
  assert.ok(!page.body.includes('No keys yet'), 'سطر إنجليزي في الشاشة العربي');
});
