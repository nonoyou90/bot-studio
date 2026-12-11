'use strict';
// A clinic that cannot add a doctor can never take a booking: the bot has nobody
// to book with. So the team screen owns the doctors: add, edit, and stop taking
// bookings without losing the history.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-docs-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');

const OWNER = '0111111111';
const RECEPTION = '0500000011';

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الأطباء', 'docs', 'الرياض', 'شارع', ?, '966111111111', 'Asia/Riyadh', 'SAR', 'BS-990077', 'سارة')`
  ).run(OWNER).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', ?, 'owner')").run(biz, OWNER);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'سالم', ?, 'reception')").run(biz, RECEPTION);
  const hours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(biz, weekday, '09:00', '21:00');
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)').run(biz, 'تنظيف', 200, 30);
  return { db, biz };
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
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
const form = (fields) => Object.entries(fields).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');

async function login(port, phone) {
  const body = form({ serial: 'BS-990077', phone });
  const res = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  const cookie = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  return {
    cookie,
    post: (urlPath, fields) => {
      const payload = form(fields || {});
      return request(port, urlPath, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(payload) },
        body: payload,
      });
    },
    get: (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } }),
  };
}

test('الطبيب يتضاف من لوحة العيادة، وساعاته تنسخ دوام العيادة', async () => {
  const { db, biz } = seed();
  const server = await listen();
  const port = server.address().port;
  try {
    const owner = await login(port, OWNER);
    const res = await owner.post('/clinic/team/doctors/new', { name: 'د. نورة', specialty: 'تقويم' });
    assert.strictEqual(res.status, 302);
    assert.match(decodeURIComponent(res.headers.location), /يستقبل الحجز/);
    const doc = db.prepare('SELECT * FROM doctors WHERE business_id = ?').get(biz);
    assert.ok(doc, 'الطبيب ما انضاف');
    assert.strictEqual(doc.name, 'د. نورة');
    assert.strictEqual(doc.active, 1);
    const hours = db.prepare('SELECT * FROM doctor_hours WHERE doctor_id = ?').all(doc.id);
    assert.strictEqual(hours.length, 7, 'ساعات الطبيب ما انسخت من دوام العيادة');
    assert.ok(hours.every((row) => row.start_time === '09:00' && row.end_time === '21:00'));
  } finally { server.close(); }
});

test('الاستقبال ما يقدر يضيف طبيب', async () => {
  const { db, biz } = seed();
  const server = await listen();
  const port = server.address().port;
  try {
    const reception = await login(port, RECEPTION);
    const res = await reception.post('/clinic/team/doctors/new', { name: 'د. دخيل' });
    assert.strictEqual(res.status, 403, 'الاستقبال قدر يضيف طبيب');
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM doctors WHERE business_id = ?').get(biz).c, 0);
  } finally { server.close(); }
});

test('تعديل الطبيب يحفظ الاسم والتخصص', async () => {
  const { db, biz } = seed();
  const server = await listen();
  const port = server.address().port;
  try {
    const owner = await login(port, OWNER);
    await owner.post('/clinic/team/doctors/new', { name: 'د. نورة' });
    const doc = db.prepare('SELECT * FROM doctors WHERE business_id = ?').get(biz);
    const res = await owner.post('/clinic/team/doctors/' + doc.id, { name: 'د. نورة العتيبي', specialty: 'أطفال' });
    assert.strictEqual(res.status, 302);
    const after = db.prepare('SELECT * FROM doctors WHERE id = ?').get(doc.id);
    assert.strictEqual(after.name, 'د. نورة العتيبي');
    assert.strictEqual(after.specialty, 'أطفال');
  } finally { server.close(); }
});

test('إيقاف الطبيب يوقفه عن الحجز ويبقي حجوزاته', async () => {
  const { db, biz } = seed();
  const server = await listen();
  const port = server.address().port;
  try {
    const owner = await login(port, OWNER);
    await owner.post('/clinic/team/doctors/new', { name: 'د. نورة' });
    const doc = db.prepare('SELECT * FROM doctors WHERE business_id = ?').get(biz);
    const svc = db.prepare('SELECT id FROM services WHERE business_id = ?').get(biz).id;
    const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    db.prepare(`INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
      VALUES (?, ?, ?, 'منى', '966500000222', ?, ?, 'confirmed', 'chat')`).run(biz, doc.id, svc, day + ' 10:00', day + ' 10:30');
    const res = await owner.post('/clinic/team/doctors/' + doc.id + '/active', { active: '0' });
    assert.strictEqual(res.status, 302);
    assert.match(decodeURIComponent(res.headers.location), /حجوزاته السابقة باقية/);
    assert.strictEqual(db.prepare('SELECT active FROM doctors WHERE id = ?').get(doc.id).active, 0);
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(biz).c, 1, 'الحجز انمسح');
    // The bot stops offering him, and says so instead of booking a stopped doctor.
    const session = whatsapp.sessionForPhone(db, biz, '966500000333', 'هيا');
    const said = (bot.handleMessage(db, session.id, 'أبغى أحجز تنظيف').replies || []).join(' ');
    assert.match(said, /ما فيه أطباء/, said);
  } finally { server.close(); }
});

test('يوم بلا حجز في الطريق ما يقول «نكمل الحجز»', () => {
  const { db, biz } = seed();
  db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة');
  const doc = db.prepare('SELECT id FROM doctors WHERE business_id = ?').get(biz).id;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');
  const session = whatsapp.sessionForPhone(db, biz, '966500000444', 'هيا');
  // «بكرة» after a handoff: no booking was in progress.
  const said = (bot.handleMessage(db, session.id, 'بكرة').replies || []).join('\n');
  assert.ok(!/نكمل الحجز/.test(said), 'قال إنه يكمل حجز ما بدأ: ' + said);
  assert.match(said, /أي خدمة تبغى/, 'ما بدأ الحجز من أوله: ' + said);
  assert.match(said, /تنظيف/, 'ما عرض الخدمات');
});
