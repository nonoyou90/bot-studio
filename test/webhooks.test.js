'use strict';
// الويب هوكس: العيادة بتوصلها أحداث الحجز على رابطها، بتوقيع تقدر تتأكد منه،
// وفشل الرابط ما بيوقفش الحجز نفسه.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const { open } = require('../src/db');
const webhooks = require('../src/lib/webhooks');
const booking = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const start = addDays(today, 1);
const NOW = { date: today, time: '07:00' };

function receiver() {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      res.statusCode = 200;
      res.end('ok');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, got, url: 'http://127.0.0.1:' + server.address().port + '/hook' }));
  });
}

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة الهوك', 'hooks', 'الرياض', '0111111111', '966500000001', 'Asia/Riyadh', 'SAR', 'BS-990101')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  return { db, biz, service, doctor };
}

test('الحدث بيوصل موقّع، والتوقيع بيتأكد بالسر', async (t) => {
  const { db, biz } = fixture();
  const r = await receiver();
  t.after(() => { r.server.closeAllConnections(); r.server.close(); });
  const hook = webhooks.add(db, biz, { url: r.url, events: ['booking.created'] });
  assert.equal(hook.ok, true);

  const out = await webhooks.emit(db, biz, 'booking.created', { id: 7, patient: 'محمد' });
  assert.equal(out.length, 1);
  assert.equal(out[0].ok, true);
  assert.equal(r.got.length, 1);
  const call = r.got[0];
  assert.equal(call.headers['x-botstudio-event'], 'booking.created');
  const ts = call.headers['x-botstudio-timestamp'];
  const expected = 'sha256=' + crypto.createHmac('sha256', hook.secret).update(ts + '.' + call.body).digest('hex');
  assert.equal(call.headers['x-botstudio-signature'], expected);
  const payload = JSON.parse(call.body);
  assert.equal(payload.event, 'booking.created');
  assert.equal(payload.data.patient, 'محمد');
});

test('الحدث اللي مش مشترك فيه ما بيتبعتش، وعيادة تانية ما بتوصلهاش', async (t) => {
  const { db, biz } = fixture();
  const other = db.prepare(
    `INSERT INTO businesses (name, slug, city, serial) VALUES ('عيادة تانية', 'other2', 'جدة', 'BS-990102')`
  ).run().lastInsertRowid;
  const r = await receiver();
  t.after(() => { r.server.closeAllConnections(); r.server.close(); });
  webhooks.add(db, biz, { url: r.url, events: ['booking.cancelled'] });
  const otherHook = webhooks.add(db, other, { url: r.url, events: ['booking.created'] });
  assert.equal(otherHook.ok, true);

  await webhooks.emit(db, biz, 'booking.created', { id: 1 });
  assert.equal(r.got.length, 0, 'مشترك في الإلغاء بس');
  await webhooks.emit(db, other, 'booking.created', { id: 2 });
  assert.equal(r.got.length, 1, 'هوك العيادة التانية بيوصل لعيادتها');
});

test('الحجز الجديد بيبعت الحدث لوحده', async (t) => {
  const { db, biz, service, doctor } = fixture();
  const r = await receiver();
  t.after(() => { r.server.closeAllConnections(); r.server.close(); });
  webhooks.add(db, biz, { url: r.url, events: ['booking.created'] });
  const out = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'محمد', patientPhone: '0551234567', date: start, time: '10:00', nowOverride: NOW,
  });
  assert.equal(out.ok, true);
  for (let i = 0; i < 40 && r.got.length === 0; i++) await new Promise((res) => setTimeout(res, 50));
  assert.equal(r.got.length, 1);
  const payload = JSON.parse(r.got[0].body);
  assert.equal(payload.event, 'booking.created');
  assert.equal(payload.data.service, 'تنظيف الأسنان');
  assert.equal(payload.data.doctor, 'د. نورة');
});

test('رابط واقع: الحجز بيتم، والفشل بيتسجل', async (t) => {
  const { db, biz, service, doctor } = fixture();
  // a port nothing is listening on
  const dead = webhooks.add(db, biz, { url: 'http://127.0.0.1:9/hook', events: ['booking.created'] });
  assert.equal(dead.ok, true);
  const out = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service,
    patientName: 'سارة', patientPhone: '0559876543', date: start, time: '11:00', nowOverride: NOW,
  });
  assert.equal(out.ok, true, 'الحجز ما بيتأثرش بفشل الهوك');
  for (let i = 0; i < 60; i++) {
    const row = db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ?').get(dead.id);
    if (row) { assert.ok(row.error || row.status_code === null); return; }
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.fail('ما تسجلتش محاولة توصيل');
});

test('رابط مش صالح بيترفض من الأول', () => {
  const { db, biz } = fixture();
  assert.equal(webhooks.add(db, biz, { url: 'javascript:alert(1)' }).ok, false);
  assert.equal(webhooks.add(db, biz, { url: '' }).ok, false);
});
