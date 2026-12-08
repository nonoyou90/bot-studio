'use strict';
// The notification centre in English: the labels are English, the line the
// system wrote is read from the English twin stored beside it, and a name the
// clinic typed stays exactly as typed.
//
// The one that made this test necessary: the dictionary has «د» for the minute
// unit, so a doctor called «د. ريم العتيبي» came out on the English screen as
// "m. ريم العتيبي". A notification is the record of what happened, so it is
// isolated before it is printed and never handed to the dictionary.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-notif-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const notifications = require('../src/lib/notifications');

const SERIAL = 'BS-670901';
const PHONE = '0110000901';
const DOCTOR = 'د. ريم العتيبي';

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

const transport = async () => ({ ok: true, status: 200, messageId: 'stub' });

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM notifications').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الإشعارات', 'notif', 'الرياض', 'حي النخيل', ?, '966511000901', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(PHONE, SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, 'owner')")
    .run(biz, DOCTOR, PHONE);

  // One alert the product writes with an English twin, one written before that
  // twin existed, and one whose title is only the doctor's name.
  notifications.emit(db, biz, {
    kind: 'booking',
    title: 'حجز جديد مؤكد',
    titleEn: 'A new confirmed booking',
    body: 'سعد الحربي — تنظيف الأسنان — 2026-12-10 10:00',
    bodyEn: 'سعد الحربي — تنظيف الأسنان — 2026-12-10 10:00',
    href: '/bookings',
    patientName: 'سعد الحربي',
  }, { transport });
  notifications.emit(db, biz, {
    kind: 'system',
    title: 'خطأ في النظام',
    body: 'ما قدرنا نفتح ملف النسخة الاحتياطية.',
    href: '/notifications/inbox?tab=system',
  }, { transport });
  notifications.emit(db, biz, {
    kind: 'system',
    title: DOCTOR,
    body: 'حساب المالك محتاج مراجعة.',
    href: '/notifications/inbox?tab=system',
  }, { transport });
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

test('المركز بالإنجليزي: الليبل إنجليزي، والسطر الإنجليزي بيتقرا، واسم الدكتور زي ما هو', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const page = await request(port, '/notifications/inbox?tab=all', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);

  for (const label of ['The notification centre', 'Mark all as read', 'Unread', 'Done', 'Open']) {
    assert.ok(page.body.includes(label), 'مفيش ليبل إنجليزي: ' + label);
  }
  for (const leftover of ['مركز الإشعارات', 'تحديد الكل كمقروء', 'غير مقروء']) {
    assert.ok(!page.body.includes(leftover), 'ليبل عربي في الواجهة الإنجليزي: ' + leftover);
  }

  // السطر اللي معاه نسخة إنجليزية يتقرا بالإنجليزي، والبيانات اللي جواه زي ما هي
  assert.ok(page.body.includes('A new confirmed booking'), 'العنوان الإنجليزي مش ظاهر');
  assert.ok(page.body.includes('سعد الحربي'), 'اسم المريض مش ظاهر');

  // اللي مالوش نسخة إنجليزية يفضل عربي، ومعزول، ومش متبدّل بكلمات القاموس
  assert.ok(page.body.includes('خطأ في النظام'), 'الإشعار القديم مش ظاهر زي ما هو');

  // واسم الدكتور: حرف بحرف، ومش "m." بتاع وحدة الدقايق
  assert.ok(page.body.includes(DOCTOR), 'اسم الدكتور اتغيّر: ' + page.body.slice(0, 200));
  assert.ok(!page.body.includes('m. ريم'), 'القاموس بدّل «د.» بوحدة الدقايق');
  assert.ok(page.body.includes('\u2068' + DOCTOR + '\u2069'), 'اسم الدكتور مش معزول');
});

test('شاشة الإعدادات بالإنجليزي: اسم الفريق زي ما هو، والليبل إنجليزي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = (await signIn(port)) + '; bs-lang=en';

  const page = await request(port, '/notifications', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);

  for (const label of ['Events and channels', 'Where it is sent', 'The state of the channels',
    'The opening summary', 'Mobile notifications', 'The send and escalation log',
    'Team numbers and verification', 'Save the settings']) {
    assert.ok(page.body.includes(label), 'مفيش ليبل إنجليزي: ' + label);
  }
  assert.ok(page.body.includes(DOCTOR), 'اسم المالك في جدول الفريق اتغيّر');
  assert.ok(!page.body.includes('m. ريم'), 'القاموس بدّل «د.» في جدول الفريق');
});

test('من غير لغة إنجليزية، نفس الإشعارات بتتقري عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/notifications/inbox?tab=all', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="ar" dir="rtl"/);
  assert.ok(page.body.includes('حجز جديد مؤكد'), 'العنوان العربي مش ظاهر');
  assert.ok(!page.body.includes('A new confirmed booking'), 'العنوان الإنجليزي ظهر في الشاشة العربي');
});
