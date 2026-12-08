'use strict';
// الحملات بالإنجليزي: كل ليبل في الواجهة يتكتب هنا بالإنجليزي، ونص الرسالة
// واسم الحملة والوسم بيانات العيادة تفضل عربي زي ما هي، ومعزولة عشان الجملة
// الإنجليزي حواليها ما تقلب ترتيبها.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-campaigns-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const campaigns = require('../src/lib/campaigns');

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

const MESSAGE = 'هلا {{name}}، عندنا مواعيد فاضية هذا الأسبوع في {{clinic}}. تحب نحجز لك؟';

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM campaigns').run();
  db.prepare('DELETE FROM customers').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الحملات', 'camp', 'الرياض', '0114444444', '966114444444', 'Asia/Riyadh', 'SAR', 'BS-781001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const customer = db.prepare("INSERT INTO customers (business_id, name, phone, phone_key, tags) VALUES (?, 'سارة العتيبي', '0555555555', '966555555555', 'أطفال')")
    .run(biz).lastInsertRowid;
  assert.ok(customer);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', '0114444444', 'owner')").run(biz);
  const made = campaigns.create(db, biz, { name: 'تذكير الأسنان', message: MESSAGE, tag: 'أطفال' }, 'أم عبدالله');
  assert.ok(made, 'a campaign was created for the test');
  return { biz, campaignId: made.id };
}

async function signIn(port) {
  const form = 'serial=BS-781001&phone=0114444444';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  return (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

const EN = 'bs-lang=en';

test('شاشة الحملات بالإنجليزي: الليبل إنجليزي، ونص الحملة زي ما كتبته العيادة', async (t) => {
  const { campaignId } = seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; ' + EN;

  const page = await request(port, '/campaigns', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);
  for (const label of ['New campaign', 'Campaign name', 'Segment', 'Message text', 'Create campaign',
    'Count them', 'Opt-out list', 'The last 5 campaigns', 'Existing tags:', 'Variables: {{name}} {{clinic}}']) {
    assert.ok(page.body.includes(label), 'مفيش ليبل إنجليزي: ' + label);
  }
  for (const leftover of ['حملة جديدة', 'نص الرسالة', 'قائمة إلغاء الاشتراك', 'إنشاء الحملة', 'آخر 5 حملات', 'احسب العدد']) {
    assert.ok(!page.body.includes(leftover), 'ليبل عربي في الواجهة الإنجليزي: ' + leftover);
  }
  // نص الرسالة زي ما كتبته العيادة، حرف بحرف، ومش متبدّل بكلمات القاموس
  assert.ok(page.body.includes(MESSAGE), 'نص الرسالة اتغيّر: ' + page.body.slice(0, 200));
  assert.ok(!page.body.includes('Empty slots'), 'القاموس بدّل جوه نص الرسالة');
  // اسم الحملة والوسم بيانات: عربي زي ما هو
  assert.ok(page.body.includes('تذكير الأسنان'), 'اسم الحملة مش ظاهر زي ما هو');
  // ومعزول، عشان السطر الإنجليزي ما يقلبش ترتيبه
  assert.ok(page.body.includes('\u2068'), 'بيانات العيادة مش معزولة');

  const detail = await request(port, '/campaigns/' + campaignId, { headers: { Cookie: cookie } });
  assert.equal(detail.status, 200);
  for (const label of ['The message', 'Recipient log', 'Send now', 'Delivered', 'Replied', 'Skipped (opt-out)', 'Template:']) {
    assert.ok(detail.body.includes(label), 'مفيش ليبل إنجليزي في صفحة الحملة: ' + label);
  }
  for (const leftover of ['سجل المستلمين', 'أرسل الآن', 'القالب:']) {
    assert.ok(!detail.body.includes(leftover), 'ليبل عربي في صفحة الحملة: ' + leftover);
  }
  // في صفحة الحملة النص معزول كله (مفيش خانة تعديل)، فبنقارن بعد شيل العزل
  const plain = detail.body.split('\u2068').join('').split('\u2069').join('');
  assert.ok(plain.includes(MESSAGE), 'نص الرسالة في صفحة الحملة اتغيّر');
  assert.ok(!detail.body.includes(MESSAGE), 'نص الرسالة في صفحة الحملة مش معزول');
});

test('ولغة غير مدعومة ما بتقلبش الشاشة إنجليزي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=fr';
  const page = await request(port, '/campaigns', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('حملة جديدة'), 'الشاشة مش عربي');
});
