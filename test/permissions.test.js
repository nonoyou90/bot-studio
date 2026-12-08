'use strict';
// Three real levels, applied at the route and not only on the screen: the owner,
// reception, and staff. Each one is checked by actually logging in as that person
// and pressing the button they should or should not be able to press.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const DB = path.join('/tmp', 'bot-studio-perms-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const permissions = require('../src/lib/permissions');
const app = require('../server');

const OWNER_PHONE = '0111111111';
const RECEPTION_PHONE = '0500000011';
const STAFF_PHONE = '0500000022';

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الصلاحيات', 'perms', 'الرياض', 'شارع', ?, ?, 'Asia/Riyadh', 'SAR', 'BS-990001', 'سارة')`
  ).run(OWNER_PHONE, '966111111111').lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', ?, 'owner')").run(biz, OWNER_PHONE);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'سالم', ?, 'reception')").run(biz, RECEPTION_PHONE);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'ريم', ?, 'staff')").run(biz, STAFF_PHONE);
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '00:00', '23:59');
  const booking = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'مريض', '966500000001', ?, ?, 'pending', 'chat')`
  );
  const ids = [];
  for (const time of ['10:00', '11:00', '12:00', '13:00']) {
    ids.push(booking.run(biz, doc, svc, today() + ' ' + time, today() + ' ' + time.replace(/:00$/, ':30')).lastInsertRowid);
  }
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone) VALUES ('cs_p1', ?, '{}', 'مريض', '966500000001')").run(biz);
  return { biz, ids };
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

function form(fields) {
  return Object.entries(fields).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
}

async function login(port, phone) {
  const body = form({ serial: 'BS-990001', phone });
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

/* ---------------- the table itself ---------------- */

test('the three levels answer the same way everywhere', () => {
  const owner = { role: 'owner' };
  const reception = { role: 'reception' };
  const staff = { role: 'staff' };

  for (const action of ['read', 'edit', 'cancel', 'manage']) {
    assert.equal(permissions.can(owner, action, 'bookings'), true, 'owner ' + action);
  }
  assert.equal(permissions.can(reception, 'cancel', 'bookings'), true);
  assert.equal(permissions.can(reception, 'manage', 'settings'), false);
  assert.equal(permissions.can(reception, 'read', 'money'), false);
  assert.equal(permissions.can(staff, 'edit', 'bookings'), true);
  assert.equal(permissions.can(staff, 'cancel', 'bookings'), false);
  assert.equal(permissions.can(staff, 'manage', 'bot'), false);
  assert.equal(permissions.can(staff, 'read', 'money'), false);
});

test('a session with no level is the lowest level, never the owner', () => {
  assert.equal(permissions.roleOf({ isOwner: false }), 'staff');
  assert.equal(permissions.roleOf({ role: 'reception' }), 'reception');
  assert.equal(permissions.roleOf({ isAdmin: true }), 'owner');
});

test('a role this build does not know becomes staff, and the row is not left empty', () => {
  const file = path.join('/tmp', 'bot-studio-rolemig-' + process.pid + '-' + Date.now() + '.db');
  fs.rmSync(file, { force: true });
  let db = open(file);
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة', 'mig', 'الرياض', '0500000000', '966500000000', 'Asia/Riyadh', 'SAR', 'BS-880001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'قديم', '0500000009', 'supervisor')").run(biz);
  db.close();
  db = open(file); // reopening runs the migration
  const row = db.prepare('SELECT role FROM staff_contacts WHERE phone = ?').get('0500000009');
  assert.equal(row.role, 'staff');
  db.close();
  fs.rmSync(file, { force: true });
});

/* ---------------- the routes ---------------- */

test('each level can press only what it may press', async (t) => {
  const { ids } = seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const owner = await login(port, OWNER_PHONE);
  const reception = await login(port, RECEPTION_PHONE);
  const staff = await login(port, STAFF_PHONE);

  // confirming a booking: all three may, it is the desk's daily work
  for (const [who, session] of [['owner', owner], ['reception', reception], ['staff', staff]]) {
    const res = await session.post('/bookings/' + ids[0] + '/confirm', { back: '/bookings' });
    assert.notEqual(res.status, 403, who + ' may confirm');
  }

  // cancelling: staff may not
  assert.notEqual((await owner.post('/bookings/' + ids[1] + '/cancel', { back: '/bookings' })).status, 403);
  assert.notEqual((await reception.post('/bookings/' + ids[1] + '/cancel', { back: '/bookings' })).status, 403);
  const staffCancel = await staff.post('/bookings/' + ids[2] + '/cancel', { back: '/bookings' });
  assert.equal(staffCancel.status, 403);
  assert.match(staffCancel.body, /ما عندك صلاحية/);

  // the clinic's own setup: owner only
  assert.notEqual((await owner.post('/clinic/hours', { doctor_id: '1' })).status, 403);
  assert.equal((await reception.post('/clinic/hours', { doctor_id: '1' })).status, 403);
  assert.equal((await staff.post('/clinic/hours', { doctor_id: '1' })).status, 403);

  // the money: reception does not even read it
  assert.notEqual((await owner.get('/billing')).status, 403);
  assert.equal((await reception.get('/billing')).status, 403);

  // the bot's settings: owner only
  assert.equal((await reception.post('/bot/save', {})).status, 403);
  assert.notEqual((await owner.post('/bot/save', {})).status, 403);
});

test('reception answers patients, staff answers patients, nobody is locked out of the inbox', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  for (const phone of [OWNER_PHONE, RECEPTION_PHONE, STAFF_PHONE]) {
    const session = await login(port, phone);
    const inbox = await session.get('/inbox');
    assert.equal(inbox.status, 200, phone + ' opens the inbox');
    const reply = await session.post('/inbox/c/cs_p1/reply', { body: 'تمام' });
    assert.notEqual(reply.status, 403, phone + ' may reply');
  }
});

test('the bookings screen hides the buttons the person cannot use', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const owner = await login(port, OWNER_PHONE);
  const staff = await login(port, STAFF_PHONE);
  const ownerPage = await owner.get('/bookings');
  const staffPage = await staff.get('/bookings');
  assert.equal(ownerPage.status, 200);
  assert.equal(staffPage.status, 200);
  assert.match(ownerPage.body, /\/bookings\/\d+\/cancel/, 'the owner sees the cancel form');
  assert.doesNotMatch(staffPage.body, /\/bookings\/\d+\/cancel/, 'staff does not see a cancel form');
});

// The read side is a route question, not only a screen question. A staff login
// holds the bookings and the conversations; the patient record, the bot, the
// waitlist, the reports and the clinic's setup are closed to it, and the HTML of
// a closed page never reaches the browser.
test('a level cannot read a page it may not see, and the page carries no data', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const staff = await login(port, STAFF_PHONE);
  const reception = await login(port, RECEPTION_PHONE);
  const owner = await login(port, OWNER_PHONE);

  // closed to staff, open to reception
  for (const page of ['/customers', '/knowledge', '/waitlist', '/bot', '/personas', '/assistant']) {
    const res = await staff.get(page);
    assert.equal(res.status, 403, 'staff is refused ' + page);
    assert.doesNotMatch(res.body, /966500000001/, page + ' carries no patient number');
    assert.notEqual((await reception.get(page)).status, 403, 'reception may read ' + page);
  }

  // the reports are the clinic's numbers: staff does not read them
  assert.equal((await staff.get('/reports')).status, 403);
  // import rewrites the patient list: neither staff nor reception
  assert.equal((await staff.get('/import')).status, 403);
  assert.equal((await reception.get('/import')).status, 403);
  // the owner reads everything
  for (const page of ['/customers', '/knowledge', '/reports', '/billing', '/waitlist']) {
    assert.equal((await owner.get(page)).status, 200, 'the owner reads ' + page);
  }
});

test('every GET page of the clinic is in the table or deliberately public', () => {
  const { policyFor } = permissions;
  const guarded = ['/customers', '/customers/1', '/knowledge', '/knowledge/2', '/personas', '/assistant',
    '/bot', '/waitlist', '/reports', '/reports?tab=decisions', '/billing', '/channels', '/automations',
    '/campaigns', '/api-keys', '/import', '/clinic/hours', '/clinic/team', '/clinic/revenue', '/clinic/settings'];
  for (const page of guarded) {
    assert.ok(policyFor('GET', page.split('?')[0]), page + ' has a read rule');
  }
  // the desk's own pages stay open to every level
  for (const page of ['/inbox', '/bookings', '/dashboard', '/search', '/pages', '/notifications']) {
    const policy = policyFor('GET', page);
    if (policy) assert.ok(['chats', 'bookings'].includes(policy.area), page + ' stays inside the desk');
  }
});
