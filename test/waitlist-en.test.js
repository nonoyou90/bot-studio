'use strict';
// /waitlist in English: the whole screen was written in Arabic only — the band,
// the two cards, the add form, the offer settings — so an English console showed
// an Arabic page under an English rail. The chrome reads English now; the
// patient's own name and the notes the clinic typed do not.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-waitlist-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const waitlist = require('../src/lib/waitlist');

const SERIAL = 'BS-671301';
const PHONE = '0110001301';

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
  db.prepare('DELETE FROM waitlist').run();
  db.prepare('DELETE FROM waitlist_offers').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الانتظار', 'wl', 'الرياض', 'حي النخيل', ?, '966511000301', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(PHONE, SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'د. ريم العتيبي', ?, 'owner')")
    .run(biz, PHONE);
  const service = db.prepare(
    "INSERT INTO services (business_id, name, price, active, sort) VALUES (?, 'تنظيف وتلميع', 300, 1, 1)"
  ).run(biz).lastInsertRowid;
  const entry = waitlist.addEntry(db, biz, {
    name: 'نورة العتيبي', phone: '0551234999', serviceId: service,
    preferredDays: 'الأحد أو الثلاثاء', preferredTimes: 'بعد العصر', notes: 'يفضل د. نورة',
  });
  assert.ok(entry.ok, 'the seeded waitlist entry was rejected: ' + JSON.stringify(entry));
  const doc = db.prepare("INSERT INTO doctors (business_id, name, active) VALUES (?, 'د. ريم العتيبي', 1)").run(biz).lastInsertRowid;
  db.prepare(
    `INSERT INTO waitlist_offers (business_id, waitlist_id, patient_name, patient_phone, phone_key, slot_doctor_id, slot_service_id, slot_start_at, slot_end_at, expires_at, state)
     VALUES (?, ?, 'نورة العتيبي', '0551234999', '0551234999', ?, ?, '2026-12-09 10:00:00', '2026-12-09 10:30:00', datetime('now','+9 minutes'), 'sent')`
  ).run(biz, entry.entry.id, doc, service);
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

test('شاشة الانتظار بالإنجليزي: كل الشاشة إنجليزي، واسم المريض زي ما هو', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const page = await request(port, '/waitlist', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);

  // الأشرطة والعناوين
  assert.ok(page.body.includes('On the list'), 'شريط «على القائمة» مش إنجليزي');
  assert.ok(page.body.includes('Open offers'), 'شريط العروض المفتوحة مش إنجليزي');
  assert.ok(page.body.includes('Estimated value'), 'شريط القيمة التقديرية مش إنجليزي');
  assert.ok(page.body.includes('SAR'), 'العملة مش إنجليزي');

  // الكروت والفورم
  assert.ok(page.body.includes('Offer a slot'), 'زر عرض الموعد مش إنجليزي');
  assert.ok(page.body.includes('Patient name'), 'حقل اسم المريض مش إنجليزي');
  assert.ok(page.body.includes('Add to the waitlist'), 'زر الإضافة مش إنجليزي');
  assert.ok(page.body.includes('Offer settings'), 'كارت إعدادات العرض مش إنجليزي');
  assert.ok(page.body.includes('Expire due offers now'), 'زر فحص العروض مش إنجليزي');
  assert.ok(page.body.includes('Confirm'), 'زر تأكيد الحجز مش إنجليزي');
  assert.ok(page.body.includes('Awaiting reply'), 'حالة العرض مش إنجليزي');

  // الموعد المعروض: تاريخ وساعة بالإنجليزي، مفيش يوم عربي
  assert.ok(page.body.includes('9 December'), 'تاريخ الموعد المعروض مش إنجليزي');
  assert.ok(page.body.includes('10:00 AM'), 'ساعة الموعد المعروض مش إنجليزي');
  assert.ok(!page.body.includes('الأربعاء'), 'يوم عربي في الموعد المعروض');

  // بيانات العيادة زي ما هي
  assert.ok(page.body.includes('نورة العتيبي'), 'اسم المريض مش ظاهر زي ما هو');
  assert.ok(page.body.includes('تنظيف وتلميع'), 'اسم الخدمة اتغير');
  assert.ok(page.body.includes('بعد العصر'), 'الملاحظات اللي كتبتها العيادة اتغيرت');

  // ومفيش عنوان عربي فاضل من الشاشة
  assert.ok(!page.body.includes('على القائمة'), 'الشريط لسه عربي');
  assert.ok(!page.body.includes('إعدادات العرض'), 'عنوان الإعدادات لسه عربي');
  assert.ok(!page.body.includes('أضف للقائمة'), 'زر الإضافة لسه عربي');
});

test('ونفس الشاشة بالعربي بتفضل عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/waitlist', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('على القائمة'), 'الشريط العربي مش ظاهر');
  assert.ok(page.body.includes('أضف للقائمة'), 'زر الإضافة العربي مش ظاهر');
  assert.ok(page.body.includes('ريال'), 'العملة العربية مش ظاهرة');
  assert.ok(page.body.includes('الأربعاء'), 'تاريخ الموعد المعروض العربي مش ظاهر');
  assert.ok(!page.body.includes('On the list'), 'شريط إنجليزي في الشاشة العربي');
});

test('رسالة الخطأ بعد إضافة ناقصة بتيجي بالإنجليزي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const form = 'name=نورة&phone=&serviceId=';
  const res = await request(port, '/waitlist/add', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  assert.equal(res.status, 302);
  const where = decodeURIComponent(String(res.headers.location || '').replace(/\+/g, ' '));
  assert.ok(where.includes('Phone number missing or invalid'), 'رسالة الخطأ مش إنجليزي: ' + where);
});
