'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// لينك المريض: صفحة واحدة بلينك موقّع تلغي الموعد أو تأجّله من غير تسجيل دخول.
//
// اللي بيتأكد منه هنا: إن الرابط ما يفتحش موعد حد تاني، وإن الإلغاء والتأجيل
// بيمشوا من نفس الباب اللي بيمشي منه الاستقبال (حدث مسجّل وإشعار للعيادة)، وإن
// اللينك ما يتبنيش على عنوان محلي ما حد يقدر يفتحه، وإن كل تغيير POST مش GET.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-manage-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.PUBLIC_BASE = '';

const { open } = require('../src/db');
const app = require('../server');
const manage = require('../src/lib/manage');
const booking = require('../src/lib/booking');
const bot = require('../src/lib/bot');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

function seed(db) {
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة اللينك', 'link', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960301', 'سارة')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'أسنان').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  const row = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, 'محمد سامي', '0551234567', ?, ?, 'confirmed')`
  ).run(biz, doctor, service, tomorrow + ' 10:00', tomorrow + ' 10:30').lastInsertRowid;
  return { biz, service, doctor, bookingId: row };
}

function memory() {
  const db = open(':memory:');
  const f = seed(db);
  return Object.assign({ db }, f);
}

// A booking the patient can still change: tomorrow, well inside opening hours.
function futureBooking(db, f, time) {
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(f.bookingId);
}

test('الرمز موقّع: تعديل الرقم جوه الرابط ما يفتحش موعد حد تاني', () => {
  const token = manage.token({ id: 7, business_id: 3 });
  assert.deepStrictEqual(manage.ids(token), { businessId: 3, bookingId: 7 });
  const other = manage.token({ id: 8, business_id: 3 });
  assert.notStrictEqual(token, other, 'كل موعد له رمزه');
  assert.strictEqual(manage.ids(other.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))), null, 'توقيع مبدّل = مرفوض');
  const forged = Buffer.from('b3.9', 'utf8').toString('base64url') + '.' + token.split('.')[1];
  assert.strictEqual(manage.ids(forged), null, 'رقم محجوز بتوقيع موعد تاني = مرفوض');
  assert.strictEqual(manage.ids(''), null);
  assert.strictEqual(manage.ids('abc'), null);
});

test('اللينك ما يتبنيش على عنوان محلي: الرسالة تفضل زي ما هي', () => {
  const f = memory();
  const row = futureBooking(f.db, f);
  assert.strictEqual(manage.baseFor(f.db, f.biz), '', 'مفيش عنوان عام، مفيش لينك');
  assert.strictEqual(manage.link(f.db, row), '');
  assert.strictEqual(manage.line(f.db, row), '');
  const msg = bot.bookingSummary(f.db, { name: 'عيادة اللينك', city: 'الرياض' }, row, { name: 'تنظيف الأسنان', price: 200 }, { name: 'د. نورة' });
  assert.ok(!/https?:\/\//.test(msg), 'ما فيه لينك محلي في رسالة الواتساب');
  f.db.close();
});

test('اللينك يتبني على العنوان العام وبيوصل في رسالة التأكيد', () => {
  const f = memory();
  f.db.prepare("INSERT INTO channels (business_id, kind, public_base) VALUES (?, 'whatsapp', 'https://clinic.example/')")
    .run(f.biz);
  const row = futureBooking(f.db, f);
  const url = manage.link(f.db, row);
  assert.match(url, /^https:\/\/clinic\.example\/a\/[\w-]+\.[\w-]+$/, 'العنوان العام بدون سلاش زيادة');
  assert.strictEqual(manage.find(f.db, url.split('/a/')[1]).id, row.id, 'اللينك بيفتح نفس الموعد');
  const line = manage.line(f.db, row);
  assert.ok(line.includes(url));
  const msg = bot.bookingSummary(f.db, { name: 'عيادة اللينك', city: 'الرياض' }, row, { name: 'تنظيف الأسنان', price: 200 }, { name: 'د. نورة' });
  assert.ok(msg.includes(url), 'اللينك في رسالة التأكيد');
  assert.match(msg, /تقدر تلغي أو تأجل موعدك/, 'وبجملة تقول إنه بيلغي ويأجل');
  const confirm = booking.confirmMessage(f.db, row);
  assert.ok(confirm.includes(url), 'وفي رسالة تثبيت الحجز المعلّق كمان');
  f.db.close();
});

async function serve(fn) {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM channels').run();
  const f = seed(db);
  db.close();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    return await fn({ base, f });
  } finally {
    server.close();
  }
}

function post(base, url, body) {
  return fetch(base + url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
    body: body || '',
    redirect: 'manual',
  });
}

test('الصفحة بتعرض الموعد: التاريخ والخدمة والطبيب ورقم الحجز', async () => {
  await serve(async ({ base, f }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const page = await fetch(base + '/a/' + token);
    const html = await page.text();
    assert.strictEqual(page.status, 200);
    assert.match(html, /عيادة اللينك/);
    assert.match(html, /تنظيف الأسنان/);
    assert.match(html, /د\. نورة/);
    assert.match(html, /محمد سامي/);
    assert.match(html, new RegExp('>' + f.bookingId + '<'), 'رقم الحجز');
    assert.match(html, /غيّر الموعد/);
    assert.match(html, /ألغِ الموعد/);
    assert.match(html, /noindex/, 'صفحة خاصة ما تتأرشف');
  });
});

test('رابط غلط أو معدّل بيرجع 404 من غير ما يقول فيه موعد ولا لأ', async () => {
  await serve(async ({ base, f }) => {
    const good = manage.token({ id: f.bookingId, business_id: f.biz });
    const bad = await fetch(base + '/a/' + good.slice(0, -2) + 'xx');
    assert.strictEqual(bad.status, 404);
    const body = await bad.text();
    assert.match(body, /الرابط غير صالح/);
    assert.ok(!body.includes('تنظيف الأسنان'), 'ما فيه أي بيانات موعد');
    const other = await fetch(base + '/a/' + manage.token({ id: 9999, business_id: f.biz }));
    assert.strictEqual(other.status, 404, 'موعد مش موجود = نفس الرد');
  });
});

test('الإلغاء: POST بس، والموعد يتلغي ويتسجل الحدث وتوصل العيادة', async () => {
  await serve(async ({ base, f }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    // فتح صفحة الإلغاء ما بيلغيش حاجة: مجرد ما يتفتح اللينك ما بيصير شي.
    const confirmPage = await fetch(base + '/a/' + token + '/cancel');
    assert.strictEqual(confirmPage.status, 200);
    assert.match(await confirmPage.text(), /نعم، ألغِ الموعد/);

    const db = open(DB);
    assert.strictEqual(db.prepare('SELECT status FROM bookings WHERE id = ?').get(f.bookingId).status, 'confirmed', 'ما اتلغاش من مجرد الفتح');
    db.close();

    const res = await post(base, '/a/' + token + '/cancel');
    assert.strictEqual(res.status, 303);
    assert.match(res.headers.get('location') || '', /done=cancelled/);

    const after = open(DB);
    const row = after.prepare('SELECT * FROM bookings WHERE id = ?').get(f.bookingId);
    assert.strictEqual(row.status, 'cancelled');
    const event = after.prepare("SELECT * FROM booking_events WHERE booking_id = ? AND kind = 'cancelled' ORDER BY id DESC").get(f.bookingId);
    assert.ok(event, 'الحدث مسجّل');
    assert.strictEqual(event.actor, 'المريض من رابط التأكيد', 'الحدث بيقول مين لغى');
    const note = after.prepare("SELECT * FROM notifications WHERE business_id = ? AND kind = 'cancellation' ORDER BY id DESC").get(f.biz);
    assert.ok(note, 'العيادة وصلها إشعار إلغاء');
    after.close();

    const page = await fetch(base + '/a/' + token);
    const html = await page.text();
    assert.match(html, /هذا الموعد ملغي/);
    assert.ok(!html.includes('ألغِ الموعد'), 'ما فيه زر إلغاء تاني');
    const flash = await (await fetch(base + '/a/' + token + '?done=cancelled')).text();
    assert.match(flash, /تم إلغاء موعدك/, 'اللي رجّع من الإلغاء بيشوف تأكيد');

    // إعادة الإرسال ما بتعملش إلغاء تاني ولا بتضرب خطأ.
    const again = await post(base, '/a/' + token + '/cancel');
    assert.strictEqual(again.status, 303);
    const final = open(DB);
    assert.strictEqual(final.prepare('SELECT status FROM bookings WHERE id = ?').get(f.bookingId).status, 'cancelled');
    final.close();
  });
});

test('التأجيل: المريض يختار وقت فاضي، والموعد ينتقل ويتسجل', async () => {
  await serve(async ({ base, f }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const page = await fetch(base + '/a/' + token + '/move');
    const html = await page.text();
    assert.strictEqual(page.status, 200);
    assert.match(html, /اختر وقت ثاني/);
    assert.ok(!html.includes('value="10:00"'), 'وقته الحالي مش معروض كوقت فاضي');
    assert.match(html, /value="11:00"/, 'في أوقات فاضية معروضة');
    // The value stays 24-hour for the server; what the patient reads is a clock.
    assert.ok(!/value="11:00" required>\s*<span>11:00<\/span>/.test(html), 'الوقت مش ساعة خام');
    assert.match(html, /<span>11:00 ص<\/span>/, 'الوقت اللي يقراه المريض بصيغة ساعة');
    // The day chip used to print «الخميس10 ديسمبر»: the weekday sat in a <b> with
    // nothing between it and the number.
    assert.ok(!/<\/b>\d/.test(html), 'ما فيه يوم ملزوق في رقمه');
    assert.match(html, /<\/b> \d/, 'بين اليوم ورقمه مسافة');

    const res = await post(base, '/a/' + token + '/move', 'date=' + encodeURIComponent(tomorrow) + '&time=11%3A00');
    assert.strictEqual(res.status, 303);
    assert.match(res.headers.get('location') || '', /done=moved/);

    const after = open(DB);
    const row = after.prepare('SELECT * FROM bookings WHERE id = ?').get(f.bookingId);
    assert.strictEqual(row.start_at, tomorrow + ' 11:00', 'الموعد انتقل');
    assert.strictEqual(row.end_at, tomorrow + ' 11:30');
    const event = after.prepare("SELECT * FROM booking_events WHERE booking_id = ? AND kind = 'rescheduled' ORDER BY id DESC").get(f.bookingId);
    assert.ok(event, 'نقل الموعد مسجّل');
    assert.ok(event.detail.includes('10:00') && event.detail.includes('11:00'), 'الحدث فيه الوقت القديم والجديد');
    after.close();

    const shown = await fetch(base + '/a/' + token);
    const shownHtml = await shown.text();
    assert.match(shownHtml, /11:00/, 'الصفحة بتعرض الوقت الجديد');
    const flash = await (await fetch(base + '/a/' + token + '?done=moved')).text();
    assert.match(flash, /تم تغيير موعدك/, 'اللي رجع من التأجيل بيشوف تأكيد');
  });
});

test('التأجيل لوقت انحجز قبله: رسالة مفهومة والموعد ما يتغيّرش', async () => {
  await serve(async ({ base, f }) => {
    const db = open(DB);
    db.prepare(
      `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
       VALUES (?, ?, ?, 'مريض تاني', '0500000009', ?, ?, 'confirmed')`
    ).run(f.biz, f.doctor, f.service, tomorrow + ' 11:00', tomorrow + ' 11:30');
    db.close();
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const res = await post(base, '/a/' + token + '/move', 'date=' + encodeURIComponent(tomorrow) + '&time=11%3A00');
    assert.strictEqual(res.status, 303);
    const location = decodeURIComponent(res.headers.get('location') || '');
    assert.match(location, /err=/, 'رجّع برسالة خطأ');
    assert.match(location, /انحجز/, 'وبيقول إن الوقت انحجز');
    const after = open(DB);
    assert.strictEqual(after.prepare('SELECT start_at FROM bookings WHERE id = ?').get(f.bookingId).start_at, tomorrow + ' 10:00');
    after.close();
  });
});

test('مهلة التغيير: لو العيادة حددتها، اللينك ما بيغيّرش حاجة', async () => {
  await serve(async ({ base, f }) => {
    const db = open(DB);
    db.prepare('UPDATE businesses SET change_cutoff_minutes = 10080 WHERE id = ?').run(f.biz);
    db.close();
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const page = await fetch(base + '/a/' + token);
    const html = await page.text();
    assert.match(html, /ما بقي وقت كافي لتغيير الموعد/);
    assert.ok(!html.includes('ألغِ الموعد'), 'ما فيه زر إلغاء');
    const res = await post(base, '/a/' + token + '/cancel');
    assert.strictEqual(res.status, 303);
    const after = open(DB);
    assert.strictEqual(after.prepare('SELECT status FROM bookings WHERE id = ?').get(f.bookingId).status, 'confirmed', 'الإلغاء ما اتنفذش');
    after.close();
  });
});

test('موعد مضى: الصفحة بتقول مضى وما بتعرضش تغيير', async () => {
  await serve(async ({ base, f }) => {
    const db = open(DB);
    db.prepare("UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ?")
      .run(addDays(today, -3) + ' 10:00', addDays(today, -3) + ' 10:30', f.bookingId);
    db.close();
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const page = await fetch(base + '/a/' + token);
    const html = await page.text();
    assert.match(html, /هذا الموعد مضى/);
    assert.ok(!html.includes('غيّر الموعد'), 'ما فيه زر تأجيل');
    const move = await fetch(base + '/a/' + token + '/move', { redirect: 'manual' });
    assert.strictEqual(move.status, 303, 'صفحة التأجيل بترجع للموعد');
  });
});

test('رسالة واتساب بعد التغيير: تتبعت جوه نافذة ال24 ساعة وبتتسجل في المحادثة', async () => {
  const f = memory();
  f.db.prepare("INSERT INTO chat_sessions (id, business_id, customer_phone) VALUES ('s1', ?, '0551234567')").run(f.biz);
  f.db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES ('s1', 'user', 'أبغى موعد')").run();
  const row = futureBooking(f.db, f);
  const calls = [];
  const send = async (db, bizId, phone, body) => { calls.push({ phone, body }); return { ok: true }; };
  const text = booking.changeMessage(f.db, row, 'cancelled');
  assert.match(text, /تم إلغاء موعدك/);
  assert.match(text, /تنظيف الأسنان/);
  const out = await booking.tellPatient(f.db, row, text, { send });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(calls.length, 1, 'اتبعثت مرة واحدة');
  assert.strictEqual(calls[0].phone, '0551234567');
  const stored = f.db.prepare("SELECT body FROM chat_messages WHERE session_id = 's1' AND role = 'bot'").get();
  assert.strictEqual(stored.body, text, 'الرسالة مسجلة في المحادثة');
  const moved = booking.changeMessage(f.db, row, 'moved');
  assert.match(moved, /تم تغيير موعدك/);
  f.db.close();
});

test('النافذة مقفولة: ما فيه محاولة إرسال ولا قالب', async () => {
  const f = memory();
  f.db.prepare("INSERT INTO chat_sessions (id, business_id, customer_phone) VALUES ('s2', ?, '0551234567')").run(f.biz);
  f.db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES ('s2', 'user', 'قديم')").run();
  f.db.prepare("UPDATE chat_messages SET created_at = datetime('now', '-3 days')").run();
  const row = futureBooking(f.db, f);
  let calls = 0;
  const out = await booking.tellPatient(f.db, row, 'تم إلغاء موعدك ✓', { send: async () => { calls += 1; return { ok: true }; } });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'outside_window');
  assert.strictEqual(calls, 0, 'ما حاولنا نرسل');
  f.db.close();
});
