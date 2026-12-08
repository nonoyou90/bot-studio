'use strict';
// The automations screen and the no-show button, pressed the way a person
// presses them: a real login, a real form post, and the record read back.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-auto-screen-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const automations = require('../src/lib/automations');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);
const SERIAL = 'BS-680001';
const OWNER = '0110000001';
const STAFF = '0110000002';
const OTHER = '0110000003';

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, quiet_start, quiet_end)
     VALUES ('عيادة الأتمتة', 'auto', 'الرياض', 'شارع', ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة', '00:00', '00:00')`
  ).run(OWNER, '966110000001', SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', ?, 'owner')").run(biz, OWNER);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'ريم', ?, 'staff')").run(biz, STAFF);
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doc, wd, '00:00', '23:59');
  const other = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة ثانية', 'auto2', 'جدة', ?, '966110000009', 'Asia/Riyadh', 'SAR', 'BS-680002', 'سارة')`
  ).run(OTHER).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'سالم', ?, 'owner')").run(other, OTHER);
  const otherDoc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(other, 'د. سارة').lastInsertRowid;
  const otherSvc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(other, 'تنظيف', 200, 30).lastInsertRowid;
  for (let wd = 0; wd < 7; wd++) hours.run(otherDoc, wd, '00:00', '23:59');
  return { db, biz, doc, svc, other, otherDoc, otherSvc };
}

function book(db, bizId, docId, svcId, time, phone, status) {
  return db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'هند', ?, ?, ?, ?, 'chat')`
  ).run(bizId, docId, svcId, phone, tomorrow + ' ' + time, tomorrow + ' ' + time.slice(0, 2) + ':30', status || 'confirmed').lastInsertRowid;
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

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function login(port, serial, phone) {
  const body = 'serial=' + encodeURIComponent(serial) + '&phone=' + encodeURIComponent(phone);
  const res = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  const cookie = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  return {
    get: (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } }),
    post: (urlPath, form) => {
      const payload = Object.keys(form).map((k) => k + '=' + encodeURIComponent(form[k])).join('&');
      return request(port, urlPath, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(payload) },
        body: payload,
      });
    },
  };
}

test('شاشة الأتمتة: التذكيرات، المتغيرات، المعاينة، وآخر ما أرسلته', async (t) => {
  const ctx = seed();
  const id = book(ctx.db, ctx.biz, ctx.doc, ctx.svc, '10:00', '966500000777');
  automations.save(ctx.db, ctx.biz, 'reminder', { enabled: '1', lead_minutes: '1440, 120' });
  ctx.db.prepare(
    'INSERT INTO automation_log (business_id, automation_id, kind, target, ref, body, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(ctx.biz, 1, 'reminder', '966500000777', 'booking:' + id + ':1440', 'تذكير تجريبي', 'sent');

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const owner = await login(port, SERIAL, OWNER);
  const res = await owner.get('/automations');
  assert.equal(res.status, 200);
  assert.match(res.body, /lead_minutes/, 'the lead-times field is on the page');
  assert.match(res.body, /value="120, 1440"/, 'the saved leads are shown in their own order');
  assert.match(res.body, /\{\{doctor\}\}/, 'the placeholder list names the doctor');
  assert.match(res.body, /class="auto-msg"/, 'the sample message is rendered');
  assert.match(res.body, /معاينة قبل الحفظ/, 'the preview button is there');
  assert.match(res.body, /آخر ما أرسلته/, 'the card carries its own history');
  assert.match(res.body, /تذكير تجريبي/, 'and the history shows the last body');

  await owner.post('/automations/reminder', { enabled: '1', kind: 'reminder', lead_minutes: '2880, 60', template: '' });
  const row = ctx.db.prepare("SELECT * FROM automations WHERE business_id = ? AND kind = 'reminder'").get(ctx.biz);
  assert.equal(row.lead_minutes, '2880,60');
  assert.deepEqual(automations.leadsOf(row), [60, 2880]);
});

test('زر «لم يحضر»: يسجّل الحالة والسطر، وموظف عيادة ثانية ما يقدر', async (t) => {
  const ctx = seed();
  const mine = book(ctx.db, ctx.biz, ctx.doc, ctx.svc, '11:00', '966500000888');
  const theirs = book(ctx.db, ctx.other, ctx.otherDoc, ctx.otherSvc, '11:00', '966500000999');

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const staff = await login(port, SERIAL, STAFF);
  const ok = await staff.post('/bookings/' + mine + '/no-show', { back: '/bookings/' + mine });
  assert.equal(ok.status, 302);
  assert.equal(ctx.db.prepare('SELECT status FROM bookings WHERE id = ?').get(mine).status, 'no_show');
  const line = ctx.db.prepare("SELECT * FROM booking_events WHERE booking_id = ? AND kind = 'no_show'").get(mine);
  assert.ok(line, 'the timeline says the patient did not come');
  assert.match(line.actor, /ريم/);

  const refused = await staff.post('/bookings/' + theirs + '/no-show', { back: '/bookings/' + theirs });
  assert.equal(refused.status, 302);
  assert.equal(ctx.db.prepare('SELECT status FROM bookings WHERE id = ?').get(theirs).status, 'confirmed',
    'another clinic booking is untouched');

  const twice = await staff.post('/bookings/' + mine + '/no-show', { back: '/bookings/' + mine });
  assert.equal(twice.status, 302);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM booking_events WHERE booking_id = ? AND kind = 'no_show'").get(mine).c, 1);
});
