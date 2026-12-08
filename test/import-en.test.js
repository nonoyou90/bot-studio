'use strict';
// استيراد المرضى بالإنجليزي: كل ليبل في الواجهة إنجليزي، وأسماء الأعمدة اللي
// العيادة بتكتبها وأسماء المرضى في الملف تفضل زي ما هي، وسبب الرفض يتقال
// بالإنجليزي عشان اللي بيقرا الملف يعرف يصلّح السطر.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-import-en-' + process.pid + '-' + Date.now() + '.db');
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
    req.end(opts.body || undefined);
  });
}

function post(port, urlPath, form, cookie) {
  return request(port, urlPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(form),
      Cookie: cookie || '',
    },
    body: form,
  });
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM customers').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الاستيراد', 'imp', 'الرياض', '0115555555', '966115555555', 'Asia/Riyadh', 'SAR', 'BS-782001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', '0115555555', 'owner')").run(biz);
  return biz;
}

async function signIn(port) {
  const login = await post(port, '/inbox/login', 'serial=BS-782001&phone=0115555555');
  return (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ') + '; bs-lang=en';
}

const CSV = 'الاسم,الجوال\nمنى الزهراني,0551112233\nخالد الدوسري,0551112233\nسعد,123\n';

test('شاشة الاستيراد بالإنجليزي: الليبلات إنجليزي، والملف زي ما العيادة كتبته', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/import', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);
  for (const label of ['Import patients', 'Import services', 'Choose a CSV file', 'No file chosen yet',
    'Required columns: Name, Mobile.', 'The country of the patients\' numbers', 'Saudi Arabia (+966)',
    'Or paste the rows', 'Preview before adding', 'Export all the clinic data', 'Download the file']) {
    assert.ok(page.body.includes(label), 'مفيش ليبل إنجليزي: ' + label);
  }
  for (const leftover of ['استيراد المرضى', 'اختر ملف CSV', 'دولة أرقام المرضى', 'معاينة قبل الإضافة', 'نزّل الملف']) {
    assert.ok(!page.body.includes(leftover), 'ليبل عربي في الواجهة الإنجليزي: ' + leftover);
  }

  const preview = await post(port, '/import/preview', 'kind=patients&country=SA&text=' + encodeURIComponent(CSV), cookie);
  assert.equal(preview.status, 200);
  for (const label of ['Import preview: patients', 'Nothing written yet', 'The plan before adding',
    'All lines', 'To add', 'Skipped', 'Rejected', 'Line', 'Name', 'Mobile', 'Result', 'Another file']) {
    assert.ok(preview.body.includes(label), 'مفيش ليبل إنجليزي في المعاينة: ' + label);
  }
  // الأسماء اللي في الملف تفضل زي ما هي
  assert.ok(preview.body.includes('منى الزهراني'), 'اسم المريض اتغيّر');
  // وسبب الرفض والتخطي إنجليزي، عشان اللي بيصلّح الملف يفهم
  assert.ok(preview.body.includes('Not a valid mobile'), 'سبب الرفض مش إنجليزي');
  assert.ok(preview.body.includes('The same number appears twice in the file'), 'سبب التخطي مش إنجليزي');
  for (const leftover of ['معاينة استيراد', 'الخطة قبل الإضافة', 'ما انكتب شي بعد', 'ملف تاني']) {
    assert.ok(!preview.body.includes(leftover), 'ليبل عربي في المعاينة: ' + leftover);
  }
});

test('نفس الشاشة بالعربي لما اللغة عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)).replace('bs-lang=en', 'bs-lang=ar');
  const page = await request(port, '/import', { headers: { Cookie: cookie } });
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('استيراد المرضى'), 'الشاشة مش عربي');
  assert.ok(page.body.includes('نزّل الملف'), 'زر التصدير مش عربي');
});
