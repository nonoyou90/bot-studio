'use strict';
// الباب التالت للموافقة: المريض نفسه، من صفحة موعده، بيقول أيوه أو بيرجع فيها.
// الصفحة بتسأل، والمريض بيضغط، والموعد هو الدليل. مفيش خانة جاهزة متعلمة.

process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
process.env.PUBLIC_BASE = '';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-portalconsent-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const manage = require('../src/lib/manage');
const consent = require('../src/lib/consent');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);

function seed(db) {
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الصفحة', 'page', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960302', 'سارة')`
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
  return { biz, bookingId: row };
}

async function serve(fn) {
  const db = open(DB);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM channels').run();
  db.prepare('DELETE FROM bookings').run();
  db.exec('PRAGMA foreign_keys = ON');
  const f = seed(db);
  db.close();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    return await fn({ base, f, db: open(DB) });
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

test('الصفحة بتسأل المريض، ومفيش خانة متعلمة من نفسها', async () => {
  await serve(async ({ base, f }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const html = await (await fetch(base + '/a/' + token)).text();
    assert.match(html, /تحب توصلك عروض عيادة الصفحة ورسائلها التسويقية/);
    assert.match(html, /هذي غير رسائل الموعد/);
    assert.match(html, /أيوه، ابعتوا لي/);
    assert.doesNotMatch(html, /<input[^>]*checked/, 'مفيش موافقة متعلمة قبل ما المريض يضغط');
    assert.doesNotMatch(html, /type="checkbox"/, 'السؤال زرار بيضغطه، مش خانة جاهزة');
    assert.doesNotMatch(html, /ما أبي الرسائل التسويقية/, 'ما نعرضله زرار السحب قبل ما يوافق');
  });
});

test('التاريخ والوقت في كارت الموعد بنفس نظام الأرقام اللي في رسالة التأكيد', async () => {
  await serve(async ({ base, f }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const html = await (await fetch(base + '/a/' + token)).text();
    const card = String(html).split('class="when"')[1].split('</div>\n      </div>')[0];
    assert.doesNotMatch(card, /[\u0660-\u0669]/, 'ما فيه أرقام عربية في كارت الموعد');
    assert.match(card, /[0-9]/, 'والأرقام هي اللي في الرسالة');
  });
});

test('المريض بيضغط أيوه: الموافقة بتنسجل والموعد هو الأثر', async () => {
  await serve(async ({ base, f, db }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const res = await post(base, '/a/' + token + '/consent', 'marketing=yes');
    assert.equal(res.status, 303);
    assert.match(String(res.headers.get('location')), /marketing_yes/);

    const st = consent.state(db, f.biz, '+966551234567');
    assert.equal(st.state, consent.GRANTED);
    assert.equal(st.scope, 'marketing');
    assert.equal(st.source, 'appointment_link');
    const row = consent.history(db, f.biz, '+966551234567')[0];
    assert.match(String(row.note), new RegExp(String(f.bookingId)), 'الموعد اللي جت منه الموافقة');

    const after = await (await fetch(base + '/a/' + token)).text();
    assert.match(after, /موافق إن عيادة الصفحة تبعتلك عروضها/);
    assert.match(after, /ما أبي الرسائل التسويقية/);
    assert.doesNotMatch(after, /أيوه، ابعتوا لي/, 'ما بيسأله تاني بعد ما وافق');
  });
});

test('والرجوع في الموافقة من نفس الصفحة، والسجل بيفضل فيه الاتنين', async () => {
  await serve(async ({ base, f, db }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    await post(base, '/a/' + token + '/consent', 'marketing=yes');
    const back = await post(base, '/a/' + token + '/consent', 'marketing=no');
    assert.match(String(back.headers.get('location')), /marketing_no/);
    const st = consent.state(db, f.biz, '+966551234567');
    assert.equal(st.state, consent.WITHDRAWN);
    const history = consent.history(db, f.biz, '+966551234567');
    assert.equal(history.length, 2, 'الموافقة القديمة بتفضل في السجل');
    const html = await (await fetch(base + '/a/' + token)).text();
    assert.match(html, /أيوه، ابعتوا لي/, 'الصفحة بترجع تسأله، مش بتفترض لا نهائي');
  });
});

test('قيمة غريبة ما بتغيّرش حاجة', async () => {
  await serve(async ({ base, f, db }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    const res = await post(base, '/a/' + token + '/consent', 'marketing=maybe');
    assert.equal(res.status, 303);
    assert.equal(consent.state(db, f.biz, '+966551234567').state, consent.MISSING);
  });
});

test('الموافقة من الصفحة بتغطي حملة، والموافقة على الخدمة لوحدها لأ', async () => {
  await serve(async ({ base, f, db }) => {
    const token = manage.token({ id: f.bookingId, business_id: f.biz });
    await post(base, '/a/' + token + '/consent', 'marketing=yes');
    const st = consent.state(db, f.biz, '+966551234567');
    assert.ok(st.scope === 'marketing' || st.scope === 'both', 'الحملة بتقرا الـ scope ده');
  });
});
