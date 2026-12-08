'use strict';
// Every registered route, opened as the wrong clinic.
//
// Two clinics with distinct markers. One session, belonging to the second
// clinic, walks the whole route table with the first clinic's ids in every
// parameter. Nothing of the first clinic may appear in any answer, no route may
// crash on a foreign id, and a route that is not on the public list is swept
// without anybody having to remember to add it.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const DB = path.join('/tmp', 'bot-studio-isolation-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

const A = { name: 'عيادة ألفا', slug: 'alpha', serial: 'BS-660001', phone: '0116600001', whatsapp: '966566000001', patient: 'ماركر-ألفا', patientPhone: '966500000901' };
const B = { name: 'عيادة بيتا', slug: 'beta', serial: 'BS-660002', phone: '0116600002', whatsapp: '966566000002', patient: 'ماركر-بيتا', patientPhone: '966500000902' };

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
}

function seedClinic(db, c) {
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(c.name, c.slug, c.phone, c.whatsapp, c.serial).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, 'owner')").run(biz, 'المالك', c.phone);
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. ' + c.slug).lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف ' + c.slug, 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doctor, weekday, '00:00', '23:59');

  const session = 'cs_' + c.slug;
  db.prepare('INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone) VALUES (?, ?, ?, ?, ?)')
    .run(session, biz, '{}', c.patient, c.patientPhone);
  db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES (?, 'user', ?)").run(session, 'رسالة ' + c.patient);

  const booking = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 'chat')`
  ).run(biz, doctor, service, c.patient, c.patientPhone, today() + ' 10:00', today() + ' 10:30').lastInsertRowid;

  const customer = db.prepare('INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, ?, ?, ?)')
    .run(biz, c.patient, c.patientPhone, c.patientPhone).lastInsertRowid;
  db.prepare("INSERT INTO waitlist (business_id, patient_name, patient_phone, phone_key, state) VALUES (?, ?, ?, ?, 'waiting')")
    .run(biz, c.patient, c.patientPhone, c.patientPhone);
  db.prepare("INSERT INTO notifications (business_id, kind, title, body, day, at_local) VALUES (?, 'booking', ?, ?, ?, ?)")
    .run(biz, 'تنبيه ' + c.patient, 'جسم ' + c.patient, today(), today() + ' 10:00');
  const kb = db.prepare('INSERT INTO knowledge_bases (business_id, name) VALUES (?, ?)').run(biz, 'قاعدة ' + c.patient).lastInsertRowid;
  db.prepare("INSERT INTO knowledge_entries (knowledge_base_id, question, answer) VALUES (?, ?, 'جواب')").run(kb, 'سؤال ' + c.patient);
  const campaign = db.prepare("INSERT INTO campaigns (business_id, name, message) VALUES (?, ?, 'نص')").run(biz, 'حملة ' + c.patient).lastInsertRowid;
  const persona = db.prepare('INSERT INTO personas (business_id, name) VALUES (?, ?)').run(biz, 'شخصية ' + c.patient).lastInsertRowid;
  const invoice = db.prepare("INSERT INTO invoices (business_id, number, plan_key, amount) VALUES (?, ?, 'basic', 299)")
    .run(biz, 'INV-' + c.slug).lastInsertRowid;
  db.prepare("INSERT INTO tickets (code, business_id, subject) VALUES (?, ?, ?)").run('TK-' + c.slug, biz, 'طلب ' + c.patient);

  return { biz, doctor, service, session, booking, customer, kb, campaign, persona, invoice, slug: c.slug };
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

async function login(port, clinic) {
  const body = 'serial=' + encodeURIComponent(clinic.serial) + '&phone=' + encodeURIComponent(clinic.phone);
  const res = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

// The registered route table, read from the running app: a new route cannot be
// added without this test seeing it.
function registered() {
  function prefixOf(layer) {
    let src = (layer.regexp && layer.regexp.source) || '';
    if (!src || src === '^\\/?$') return '';
    src = src.replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '');
    return src.replace(/\\\//g, '/');
  }
  const out = [];
  (function walk(stack, prefix) {
    for (const layer of stack) {
      if (layer.route) {
        for (const [method, on] of Object.entries(layer.route.methods)) if (on) out.push(method.toUpperCase() + ' ' + (prefix + layer.route.path));
      } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
        walk(layer.handle.stack, prefix + prefixOf(layer));
      }
    }
  })(app._router.stack, '');
  return [...new Set(out)];
}

// Pages that are public on purpose: no session, no clinic.
const PUBLIC = [
  '/', '/about', '/faq', '/how', '/pricing', '/privacy', '/terms', '/start', '/what',
  '/demo/', '/portal/', '/admin/login', '/inbox/login', '/favicon.ico', '/activate/',
  '/reset/:token', '/signup/', '/signup/done', '/api/push/key', '/sw.js', '/webhook/whatsapp', '/leads',
];

function fill(route, a) {
  const p = route;
  if (p === '/chat') return '/chat?b=' + a.slug;
  if (p.startsWith('/inbox/c/')) return '/inbox/c/' + a.session;
  if (p.startsWith('/api/sessions/')) return '/api/sessions/' + a.session;
  if (p.startsWith('/customers/')) return '/customers/' + a.customer;
  if (p.startsWith('/knowledge/')) return '/knowledge/' + a.kb;
  if (p.startsWith('/campaigns/')) return '/campaigns/' + a.campaign;
  if (p.startsWith('/personas/')) return '/personas/' + a.persona + '/edit';
  if (p.startsWith('/billing/invoice/')) return '/billing/invoice/' + a.invoice;
  if (p.startsWith('/businesses/')) return '/businesses/' + a.biz;
  if (p.startsWith('/admin/clinics/')) return '/admin/clinics/' + a.biz;
  if (p.includes(':')) return p.replace(/:[a-zA-Z]+/g, 'x');
  return p;
}

test('every route that is not public is swept as the wrong clinic', async (t) => {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const a = seedClinic(db, A);
  seedClinic(db, B);

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const cookie = await login(port, B);
  assert.ok(cookie, 'the second clinic can sign in');

  const routes = registered().filter((r) => r.startsWith('GET ')).map((r) => r.slice(4));
  const markers = [A.name, A.serial, A.patient, A.patientPhone];
  const swept = [];
  const leaks = [];
  const crashes = [];

  for (const route of routes) {
    if (PUBLIC.includes(route)) continue;
    const target = fill(route, a);
    const res = await request(port, target, { headers: { Cookie: cookie } });
    swept.push(target);
    if (res.status >= 500) crashes.push(target + ' -> ' + res.status);
    const hit = markers.find((marker) => res.body.includes(marker));
    if (hit) leaks.push(target + ' leaked ' + hit);
  }

  assert.ok(swept.length >= 40, 'the sweep covers the app: ' + swept.length + ' routes');
  assert.deepEqual(leaks, [], 'no route hands one clinic another clinic\'s rows');
  assert.deepEqual(crashes, [], 'no route crashes on a foreign id');
  assert.ok(routes.every((r) => PUBLIC.includes(r) || swept.some((s) => s.startsWith(fill(r, a).split('?')[0]))),
    'every registered route is either public or swept');
});

test('a write aimed at another clinic changes nothing there', async (t) => {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const a = seedClinic(db, A);
  seedClinic(db, B);

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const cookie = await login(port, B);
  const post = (urlPath, fields) => {
    const body = Object.entries(fields || {}).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
    return request(port, urlPath, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
      body,
    });
  };

  await post('/bookings/' + a.booking + '/confirm', { back: '/bookings' });
  await post('/bookings/' + a.booking + '/cancel', { back: '/bookings' });
  await post('/bookings/' + a.booking + '/notice', { back: '/bookings' });
  await post('/inbox/c/' + a.session + '/reply', { body: 'رد غريب' });
  await post('/customers/' + a.customer, { name: 'اسم غريب' });

  const booking = db.prepare('SELECT status FROM bookings WHERE id = ?').get(a.booking);
  assert.equal(booking.status, 'pending', 'the first clinic\'s booking is untouched');
  const customer = db.prepare('SELECT name FROM customers WHERE id = ?').get(a.customer);
  assert.equal(customer.name, A.patient, 'the first clinic\'s patient file is untouched');
  const replies = db.prepare("SELECT count(*) c FROM chat_messages WHERE session_id = ? AND role = 'staff'").get(a.session).c;
  assert.equal(replies, 0, 'no message was written into the other clinic\'s conversation');
});
