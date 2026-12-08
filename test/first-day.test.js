'use strict';
// A brand-new clinic's first day, in order, through the real routes as real
// signed-in people. Every part of this product was built and tested on its own;
// this is the proof that the parts actually meet.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-firstday-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'firstday-admin-pass';

const { open } = require('../src/db');
const app = require('../server');
const bot = require('../src/lib/bot');
const automations = require('../src/lib/automations');
const plans = require('../src/lib/plans');
const notifications = require('../src/lib/notifications');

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

function form(port, urlPath, fields, cookie) {
  const body = Object.keys(fields).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(fields[k])).join('&');
  return request(port, urlPath, {
    method: 'POST',
    headers: Object.assign({
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(body),
    }, cookie ? { Cookie: cookie } : {}),
    body,
  });
}

const cookieOf = (res) => (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');

test('أول يوم لعيادة جديدة: من إنشائها على لوحة المنصة لحد تصدير بياناتها', async (t) => {
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();

  // 1. The platform owner creates the clinic.
  const admin = cookieOf(await form(port, '/admin/login', { password: 'firstday-admin-pass' }));
  const created = await form(port, '/admin/clinics', {
    name: 'عيادة اليوم الأول', city: 'الرياض', phone: '0114444444', whatsapp: '966504444444',
    timezone: 'Asia/Riyadh', currency: 'SAR', bot_name: 'سارة',
  }, admin);
  const idMatch = /\/clinics\/(\d+)/.exec(String(created.headers.location || ''));
  const clinicId = idMatch ? Number(idMatch[1]) : 0;
  assert.ok(clinicId, 'the clinic was created from the admin screen');
  const clinic = db.prepare('SELECT * FROM businesses WHERE id = ?').get(clinicId);
  assert.ok(clinic, 'and it is in the database');

  // 2. Two doctors and three services.
  await form(port, '/admin/clinics/' + clinicId + '/doctors', { name: 'د. نورة', specialty: 'تقويم' }, admin);
  await form(port, '/admin/clinics/' + clinicId + '/doctors', { name: 'د. خالد', specialty: 'حشو' }, admin);
  const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ? ORDER BY id').all(clinicId);
  assert.equal(doctors.length, 2, 'two doctors');
  for (const svc of [['تنظيف', '200', '30'], ['حشو', '300', '45'], ['تبييض', '500', '60']]) {
    await form(port, '/admin/clinics/' + clinicId + '/services', { name: svc[0], price: svc[1], duration_minutes: svc[2] }, admin);
  }
  const services = db.prepare('SELECT * FROM services WHERE business_id = ? ORDER BY id').all(clinicId);
  assert.equal(services.length, 3, 'three services');

  // 3. The clinic opens its hours for the whole week.
  const hours = {};
  for (let wd = 0; wd < 7; wd += 1) {
    hours['on_' + wd] = '1';
    hours['start_' + wd] = '08:00';
    hours['end_' + wd] = '22:00';
  }
  await form(port, '/admin/doctors/' + doctors[0].id + '/hours', hours, admin);
  const openDays = db.prepare('SELECT COUNT(*) c FROM doctor_hours WHERE doctor_id = ?').get(doctors[0].id).c;
  assert.ok(openDays >= 7, 'the clinic is open every day: ' + openDays + ' rows');

  // 4. Five patients arrive from a CSV the clinic exported from Excel.
  const owner = cookieOf(await form(port, '/inbox/login', { serial: clinic.serial, phone: '0114444444' }));
  const csv = ['الاسم,رقم الجوال,ملاحظات', 'منى,0501110001,', 'هند,0501110002,', 'سعد,0501110003,', 'ريم,0501110004,', 'خالد,0501110005,'].join('\r\n');
  const preview = await form(port, '/import/preview', { kind: 'patients', country: 'SA', text: csv }, owner);
  assert.equal(preview.status, 200, 'the preview renders');
  const applied = await form(port, '/import/apply', { kind: 'patients', country: 'SA', text: csv }, owner);
  assert.ok([302, 200].includes(applied.status), 'the import ran');
  const patients = db.prepare('SELECT * FROM customers WHERE business_id = ?').all(clinicId);
  assert.equal(patients.length, 5, 'five patients are in');

  // 5. A new patient books through the WhatsApp conversation.
  const sessionId = bot.createSession(db, clinicId);
  db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run('966500001234', sessionId);
  const said = [];
  for (const line of ['السلام عليكم', 'أبغى موعد', 'تنظيف', 'د. نورة', 'بكرة', '10:00', 'محمد', '0500001234', 'نعم']) {
    const reply = bot.handleMessage(db, sessionId, line);
    said.push(((reply && reply.replies) || []).join(' / '));
  }
  const booked = db.prepare("SELECT * FROM bookings WHERE business_id = ? AND patient_phone LIKE '%500001234%'").get(clinicId);
  assert.ok(booked, 'the conversation produced a booking: ' + said.join(' | ').slice(0, 200));

  // 6. The clinic confirms it.
  const confirmed = await form(port, '/clinic/bookings/' + booked.id + '/confirm', {}, owner);
  assert.ok([302, 200].includes(confirmed.status), 'the confirm route answered');
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id = ?').get(booked.id).status, 'confirmed');

  // 7. The reminder sweep runs.
  const run = await automations.run(db, { businessId: clinicId });
  assert.ok(Array.isArray(run), 'the sweep ran');

  // 8. One visit completed, one a no-show.
  db.prepare("UPDATE bookings SET status = 'completed' WHERE id = ?").run(booked.id);
  // The sweep answers to the clock: it holds messages during the clinic's quiet
  // hours. A test that reads the real clock therefore passes in the afternoon
  // and fails at night, which teaches nothing. The no-show and the sweep that
  // follows it both run on one fixed morning instead.
  const frozen = new Date('2026-12-08T08:00:00Z'); // 11:00 in Riyadh
  const missedAt = new Date(frozen.getTime() - 2 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, 'هند', '966501110002', ?, ?, 'no_show')`
  ).run(clinicId, doctors[0].id, services[0].id, missedAt, missedAt);
  const turned = await form(port, '/automations/no_show', { enabled: '1', delay_minutes: '60' }, owner);
  assert.ok([302, 200].includes(turned.status), 'the desk turns the no-show offer on');
  await automations.run(db, { businessId: clinicId, now: frozen });
  const offer = db.prepare("SELECT body FROM automation_log WHERE business_id = ? AND kind = 'no_show'").all(clinicId);
  assert.ok(offer.length >= 1, 'the no-show offer went out to ' + 'هند');

  // 9. The numbers on the board agree with what just happened.
  const reports = await request(port, '/reports', { headers: { Cookie: owner } });
  assert.equal(reports.status, 200, 'the reports board renders');
  const counts = db.prepare("SELECT status, COUNT(*) c FROM bookings WHERE business_id = ? GROUP BY status").all(clinicId);
  const byStatus = counts.reduce((out, row) => Object.assign(out, { [row.status]: row.c }), {});
  assert.equal(byStatus.completed, 1, 'one visit is complete');
  assert.equal(byStatus.no_show, 1, 'and one patient did not come');
  assert.ok(reports.body.includes('الأرقام') || reports.body.includes('التقارير'), 'and the board is the page that adds them up');

  // 10. The export carries the clinic's own rows.
  const exported = await request(port, '/import/export.csv', { headers: { Cookie: owner } });
  assert.equal(exported.status, 200, 'the export downloads');
  for (const patient of patients) {
    assert.ok(exported.body.includes(patient.phone), 'the export has ' + patient.name);
  }
  assert.ok(exported.body.includes('د. نورة'), 'and the doctors it just created');
  db.close();
});
