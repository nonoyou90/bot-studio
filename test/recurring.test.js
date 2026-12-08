'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// المواعيد المتكررة: نفس الوقت كل عدد أيام، وكل زيارة حجز حقيقي.
//
// اللي بيتأكد منه: الأيام بتتحسب صح، والتعارض في يوم واحد ما بيوقفش الباقي
// وبيترجع في skipped، وإلغاء السلسلة بيلغي كل زيارة لوحدها وبسجلها، والحجز
// العادي ما بيبقاش له series_id.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const start = addDays(today, 1);
const NOW = { date: today, time: '07:00' };

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة التكرار', 'series', 'الرياض', '0111111111', '966500000001', 'Asia/Riyadh', 'SAR', 'BS-970101')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'أسنان').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  return { db, biz, service, doctor };
}

test('أربع زيارات كل أسبوعين: نفس الوقت، ونفس السلسلة', () => {
  const { db, biz, service, doctor } = fixture();
  const out = booking.createSeries(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'محمد', patientPhone: '0551234567',
    date: start, time: '10:00', everyDays: 14, count: 4, nowOverride: NOW,
  });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.created.length, 4);
  assert.strictEqual(out.skipped.length, 0);
  const dates = out.created.map((row) => row.start_at);
  assert.deepStrictEqual(dates, [
    start + ' 10:00',
    addDays(start, 14) + ' 10:00',
    addDays(start, 28) + ' 10:00',
    addDays(start, 42) + ' 10:00',
  ]);
  const ids = new Set(out.created.map((row) => row.series_id));
  assert.strictEqual(ids.size, 1, 'كلهم سلسلة واحدة');
  assert.ok([...ids][0].startsWith('sr_'));
  assert.strictEqual(booking.seriesOf(db, biz, out.seriesId).length, 4);
  db.close();
});

test('يوم فيه تعارض: بيتسجل في skipped والباقي بيتعمل', () => {
  const { db, biz, service, doctor } = fixture();
  // زيارة تالتة مشغولة عند الدكتور قبل ما نعمل السلسلة
  booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'مريض تاني',
    patientPhone: '0500000002', date: addDays(start, 14), time: '10:00', nowOverride: NOW,
  });
  const out = booking.createSeries(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'محمد', patientPhone: '0551234567',
    date: start, time: '10:00', everyDays: 14, count: 3, nowOverride: NOW,
  });
  assert.strictEqual(out.created.length, 2, 'الزيارتين الفاضيين اتعملوا');
  assert.strictEqual(out.skipped.length, 1);
  assert.strictEqual(out.skipped[0].date, addDays(start, 14));
  assert.ok(['slot_unavailable', 'slot_taken'].includes(out.skipped[0].error));
  assert.strictEqual(out.ok, true, 'السلسلة ناجحة جزئيًا');
  db.close();
});

test('إلغاء السلسلة: كل زيارة تتلغي لوحدها وبسجلها', () => {
  const { db, biz, service, doctor } = fixture();
  const out = booking.createSeries(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'محمد', patientPhone: '0551234567',
    date: start, time: '10:00', everyDays: 7, count: 3, nowOverride: NOW,
  });
  const result = booking.cancelSeries(db, biz, out.seriesId, { by: 'الاستقبال' });
  assert.strictEqual(result.count, 3);
  const rows = booking.seriesOf(db, biz, out.seriesId);
  assert.ok(rows.every((row) => row.status === 'cancelled'), 'كلهم ملغيين');
  const events = db.prepare("SELECT * FROM booking_events WHERE business_id = ? AND kind = 'cancelled'").all(biz);
  assert.strictEqual(events.length, 3, 'لكل زيارة حدث إلغاء');
  assert.ok(events.every((row) => String(row.detail || '').includes('سلسلة')), 'الحدث بيقول إنه إلغاء سلسلة');
  db.close();
});

test('الحجز العادي ما له سلسلة', () => {
  const { db, biz, service, doctor } = fixture();
  const one = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'محمد',
    patientPhone: '0551234567', date: start, time: '11:00', nowOverride: NOW,
  });
  assert.strictEqual(one.ok, true);
  assert.ok(!one.booking.series_id, 'ما فيه سلسلة');
  db.close();
});

// الشاشة نفسها: الاستقبال يفتح «حجز متكرر» ويحجز سلسلة من الفورم.
const http = require('node:http');
const path = require('node:path');
const DB = path.join('/tmp', 'bot-studio-series-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
const app = require('../server');
const { open: openFile } = require('../src/db');

test('شاشة الحجز المتكرر: بتفتح، والفورم بيعمل السلسلة', async () => {
  const db = openFile(DB);
  // Deleting a clinic leaves its hours and bookings behind, and the next clinic
  // takes the free id: without this, a Friday-closed week from an earlier test
  // becomes this clinic's week and the series has nowhere to land.
  db.prepare('DELETE FROM bookings').run();
  db.prepare('DELETE FROM business_hours').run();
  db.prepare('DELETE FROM doctor_hours').run();
  db.prepare('DELETE FROM services').run();
  db.prepare('DELETE FROM doctors').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الشاشة', 'screen', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-980101', 'سارة')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'أسنان').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) {
    hours.run(doctor, wd, '09:00', '17:00');
    bizHours.run(biz, wd, 1, '09:00', '17:00');
  }
  db.close();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const login = await fetch(base + '/inbox/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
      body: 'serial=BS-980101&phone=' + encodeURIComponent('0112345678'),
      redirect: 'manual',
    });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie, 'دخلنا');

    const page = await fetch(base + '/bookings/series', { headers: { Cookie: cookie } });
    const html = await page.text();
    assert.strictEqual(page.status, 200);
    assert.match(html, /سلسلة مواعيد/);
    assert.match(html, /name="every"/, 'في خانة كل كم يوم');
    assert.match(html, /name="count"/, 'وخانة عدد الزيارات');

    const date = addDays(nowParts(TZ).date, 2);
    const post = await fetch(base + '/bookings/series', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, Cookie: cookie },
      body: 'doctor_id=' + doctor + '&service_id=' + service
        + '&patient_name=' + encodeURIComponent('محمد') + '&patient_phone=0551234567'
        + '&date=' + date + '&time=10%3A00&every=7&count=2',
      redirect: 'manual',
    });
    assert.strictEqual(post.status, 302);
    assert.match(decodeURIComponent(post.headers.get('location') || ''), /اتحجز 2 زيارة/);

    const after = openFile(DB);
    const rows = after.prepare('SELECT * FROM bookings WHERE business_id = ? AND series_id IS NOT NULL').all(biz);
    assert.strictEqual(rows.length, 2, 'زيارتين اتحجزوا من الشاشة');
    after.close();
  } finally {
    server.close();
  }
});
