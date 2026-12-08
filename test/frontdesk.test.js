'use strict';
// حجز جديد من الاستقبال: الموظف بيحجز لمريض على التليفون أو عند المكتب.
// المواعيد المعروضة هي نفس مواعيد البوت من نفس الجدول، والحجز بيتثبت مؤكد
// لأن اللي بيحجز إنسان، مش البوت بعد ساعات العمل.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-frontdesk-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');
const booking = require('../src/lib/booking');
const { addDays, nowParts } = require('../src/lib/time');

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function form(values) {
  return new URLSearchParams(values).toString();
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
    req.end();
  });
}

// A clinic with one service and one doctor, open every day but Friday.
function seed() {
  const db = open(DB);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM serials').run();
  db.exec('PRAGMA foreign_keys = ON');
  const out = signup.provision(db, {
    name: 'عيادة الاستقبال',
    owner: 'د. سارة',
    phone: '+966 55 700 9000',
    email: 'desk@clinic.sa',
    city: 'الرياض',
    vertical: 'clinic',
    source: 'signup',
  });
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(out.businessId, 'تنظيف', 300, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(out.businessId, 'د. نورة', 'أسنان عام').lastInsertRowid;
  for (let weekday = 0; weekday < 7; weekday++) {
    db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)')
      .run(doctor, weekday, '09:00', '17:00');
  }
  return { db, businessId: out.businessId, serviceId: service, doctorId: doctor, serial: out.serial };
}

// The first day after tomorrow that the clinic is open on, so the test does not
// depend on the weekday it happens to run.
function openDay(db, businessId) {
  let date = addDays(nowParts('Asia/Riyadh').date, 1);
  for (let i = 0; i < 8; i += 1) {
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    const row = db.prepare('SELECT is_open FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekday);
    if (row && row.is_open) return date;
    date = addDays(date, 1);
  }
  return date;
}

test('شاشة الحجز بتفتح للموظف وبالأيام المتاحة', async () => {
  const seeded = seed();
  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  try {
    const login = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      body: form({ serial: seeded.serial, phone: '+966 55 700 9000' }),
    });
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
    assert.match(String(login.headers.location), /^\/inbox/);

    const date = openDay(seeded.db, seeded.businessId);
    const page = await request(port, '/bookings/new?doctor_id=' + seeded.doctorId + '&service_id=' + seeded.serviceId + '&date=' + date + '&shown=1', { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(page.body, /بيانات الحجز/);
    assert.match(page.body, /name="patient_name"/);
    assert.match(page.body, /name="time"/, 'المواعيد المتاحة ما ظهرتش');

    const slot = /name="time" value="(\d{2}:\d{2})"/.exec(page.body);
    assert.ok(slot, 'مفيش وقت متاح في اليوم المفتوح');

    const posted = await request(port, '/bookings/new', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie },
      body: form({
        patient_name: 'سعد الحربي',
        patient_phone: '+966 55 111 2233',
        service_id: String(seeded.serviceId),
        doctor_id: String(seeded.doctorId),
        date,
        time: slot[1],
        notes: 'يجي معاها مرافقة',
      }),
    });
    assert.equal(posted.status, 302);
    assert.match(String(posted.headers.location), /^\/bookings\?ok=/);

    const row = seeded.db.prepare('SELECT * FROM bookings WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(seeded.businessId);
    assert.equal(row.patient_name, 'سعد الحربي');
    assert.equal(row.status, 'confirmed', 'حجز الاستقبال مؤكد مش معلّق');
    assert.equal(row.source, 'staff');
    assert.equal(row.notes, 'يجي معاها مرافقة', 'ملاحظة الاستقبال ما اتخزنتش');
    assert.equal(row.start_at, date + ' ' + slot[1]);

    // The same slot twice is refused: the desk cannot double-book.
    const twice = await request(port, '/bookings/new', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie },
      body: form({
        patient_name: 'مريض تاني',
        patient_phone: '+966 55 444 5566',
        service_id: String(seeded.serviceId),
        doctor_id: String(seeded.doctorId),
        date,
        time: slot[1],
      }),
    });
    assert.equal(twice.status, 302);
    assert.match(String(twice.headers.location), /err=/);
    const count = seeded.db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at = ?').get(seeded.businessId, date + ' ' + slot[1]).c;
    assert.equal(count, 1, 'اتحجز مرتين في نفس الوقت');
  } finally {
    server.close();
  }
});

test('الحجز من الاستقبال بيتسجل باسم الموظف اللي حجزه', async () => {
  const seeded = seed();
  const date = openDay(seeded.db, seeded.businessId);
  const slots = booking.getSlots(seeded.db, { businessId: seeded.businessId, doctorId: seeded.doctorId, date, durationMinutes: 30 });
  assert.ok(slots.length, 'مفيش مواعيد في يوم مفتوح');
  const out = booking.createBooking(seeded.db, {
    businessId: seeded.businessId,
    doctorId: seeded.doctorId,
    serviceId: seeded.serviceId,
    patientName: 'منى',
    patientPhone: '+966 55 222 3344',
    date,
    time: slots[0].time,
    source: 'staff',
    actorName: 'ريم الاستقبال',
  });
  assert.equal(out.ok, true);
  const event = seeded.db.prepare("SELECT * FROM booking_events WHERE booking_id = ? ORDER BY id LIMIT 1").get(out.booking.id);
  assert.ok(event, 'ما فيه سطر في سجل الحجز');
  assert.equal(event.actor, 'ريم الاستقبال');
  assert.equal(event.actor_kind, 'person');
});
