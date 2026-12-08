'use strict';
// A doctor's week, edited on the doctor's own screen. The clinic's hours are the
// bound: a day the clinic is shut cannot be given to a doctor, and a shift that
// runs past closing is refused with the day named.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-dochours-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const booking = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الساعات', 'dochours', 'الرياض', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-777010', 'سارة')`
  ).run().lastInsertRowid;
  const service = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف', 200, 30)").run(biz).lastInsertRowid;
  const doctor = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. نورة')").run(biz).lastInsertRowid;
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)');
  for (let day = 0; day < 7; day += 1) {
    if (day === 5) bizHours.run(biz, day, 0, '09:00', '21:00'); // الجمعة مقفلة
    else if (day === 6) bizHours.run(biz, day, 1, '10:00', '18:00');
    else bizHours.run(biz, day, 1, '09:00', '21:00');
  }
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let day = 0; day < 5; day += 1) docHours.run(doctor, day, '09:00', '17:00');
  return { db, biz, doctor, service };
}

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
    req.end();
  });
}

async function session(t) {
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const form = 'serial=BS-777010&phone=0111111111';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const post = (urlPath, body) => request(port, urlPath, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  const get = (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });
  return { get, post };
}

function weekForm(doctorId, days) {
  const parts = ['doctor_id=' + doctorId];
  for (const [day, start, end] of days) {
    parts.push('open_' + day + '=1', 'start_' + day + '=' + start, 'end_' + day + '=' + end);
  }
  return parts.join('&');
}

test('شاشة الفريق فيها ساعات لكل طبيب، يوم بيوم', async (t) => {
  const { doctor } = seed();
  const { get } = await session(t);
  const res = await get('/clinic/team');
  assert.equal(res.status, 200);
  assert.ok(res.body.includes('action="/clinic/team/hours"'), 'ما فيه نموذج حفظ');
  assert.ok(res.body.includes('name="doctor_id" value="' + doctor + '"'), 'النموذج ما يشير للطبيب');
  for (let day = 0; day < 7; day += 1) {
    assert.ok(res.body.includes('name="open_' + day + '"'), 'اليوم ' + day + ' ناقص');
  }
});

test('حفظ أيام داخل دوام العيادة يغيّر ساعات الطبيب', async (t) => {
  const { db, doctor } = seed();
  const { post } = await session(t);
  const days = [[0, '10:00', '18:00'], [1, '10:00', '18:00'], [6, '12:00', '16:00']];
  const res = await post('/clinic/team/hours', weekForm(doctor, days));
  assert.equal(res.status, 302);
  assert.ok(String(res.headers.location).startsWith('/clinic/team?ok='), 'ما رجّع نجاح: ' + res.headers.location);
  const rows = db.prepare('SELECT weekday, start_time, end_time FROM doctor_hours WHERE doctor_id = ? ORDER BY weekday').all(doctor);
  assert.deepStrictEqual(rows.map((r) => [r.weekday, r.start_time, r.end_time]), [[0, '10:00', '18:00'], [1, '10:00', '18:00'], [6, '12:00', '16:00']]);
});

test('يوم العيادة مقفول ما ينحفظ، والرد يسمّي اليوم', async (t) => {
  const { db, doctor } = seed();
  const { post } = await session(t);
  const res = await post('/clinic/team/hours', weekForm(doctor, [[0, '10:00', '18:00'], [5, '10:00', '18:00']]));
  assert.equal(res.status, 302);
  const loc = decodeURIComponent(String(res.headers.location));
  assert.ok(loc.startsWith('/clinic/team?err='), 'لازم يرجّع خطأ: ' + loc);
  assert.ok(loc.includes('الجمعة'), 'ما سمّى اليوم: ' + loc);
  const friday = db.prepare('SELECT 1 x FROM doctor_hours WHERE doctor_id = ? AND weekday = 5').get(doctor);
  assert.ok(!friday, 'انحفظ يوم الجمعة والعيادة مقفلة');
});

test('دوام يعدّي إغلاق العيادة ما ينحفظ', async (t) => {
  const { db, doctor } = seed();
  const { post } = await session(t);
  const res = await post('/clinic/team/hours', weekForm(doctor, [[0, '10:00', '23:00']]));
  const loc = decodeURIComponent(String(res.headers.location));
  assert.ok(loc.startsWith('/clinic/team?err='), 'قبل دوام خارج ساعات العيادة: ' + loc);
  const sunday = db.prepare('SELECT start_time, end_time FROM doctor_hours WHERE doctor_id = ? AND weekday = 0').get(doctor);
  assert.deepStrictEqual([sunday.start_time, sunday.end_time], ['09:00', '17:00'], 'تغيّر الدوام رغم الرفض');
});

test('المواعيد بعد الحفظ تجي داخل دوام الطبيب الجديد فقط', async (t) => {
  const { db, biz, doctor } = seed();
  const { post } = await session(t);
  const nextSunday = (() => {
    let day = addDays(nowParts(TZ).date, 1);
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(day + 'T12:00:00Z');
      if (d.getUTCDay() === 0) return day;
      day = addDays(day, 1);
    }
    return day;
  })();
  await post('/clinic/team/hours', weekForm(doctor, [[0, '10:00', '12:00']]));
  const slots = booking.getSlots(db, { businessId: biz, doctorId: doctor, date: nextSunday, durationMinutes: 30, nowOverride: { date: nowParts(TZ).date, time: '06:00' } });
  assert.deepStrictEqual(slots.map((s) => s.time), ['10:00', '10:30', '11:00', '11:30']);
});
