'use strict';
// The screens agree with each other.
//
// The same number is read from the dashboard, the numbers tab and the decisions
// board over the same period and has to come out identical, and the live
// endpoint has to hand back exactly what the page rendered.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const DB = path.join('/tmp', 'bot-studio-screens-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const metrics = require('../src/lib/metrics');

// The clinic's own day, not UTC's: the app buckets every row by the clinic
// timezone, so a test that asks for "today" in UTC reads yesterday for the
// three hours between Riyadh midnight and UTC midnight.
function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الفحص', 'screens', 'الرياض', 'شارع', '0111111111', '966111111111', 'Asia/Riyadh', 'SAR', 'BS-777001', 'سارة')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. فحص').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');

  const t = today();
  const session = db.prepare(
    'INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone, created_at, status, channel) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  for (let i = 0; i < 6; i += 1) {
    session.run('cs_s' + i, biz, '{}', 'مريض ' + i, '9665000000' + i, t + ' 10:0' + i + ':00', i % 2 ? 'open' : 'needs', 'chat');
  }
  const booking = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (let i = 0; i < 4; i += 1) {
    booking.run(biz, doc, svc, 'مريض ' + i, '9665000000' + i, t + ' 1' + i + ':00', t + ' 1' + i + ':30',
      i < 3 ? 'confirmed' : 'cancelled', 'chat', t + ' 09:0' + i + ':00');
  }
  db.prepare("INSERT INTO handoffs (business_id, session_id, question, status, created_at) VALUES (?, ?, ?, 'open', ?)")
    .run(biz, 'cs_s0', 'تأمنون بوبا؟', t + ' 10:05:00');
  return biz;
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

// the number the page printed for one metric
function printed(html, key) {
  const hit = html.match(new RegExp('data-live="' + key + '"[^>]*>([^<]*)<'));
  return hit ? hit[1].replace(/,/g, '').trim() : null;
}

test('one number, one value, on every screen', async (t) => {
  const businessId = seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const form = 'serial=BS-777001&phone=0111111111';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const get = (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });
  const day = today();
  const range = 'from=' + day + '&to=' + day;

  const dashboard = await get('/dashboard');
  // The conversations figures live on the المحادثات tab; the numbers board is
  // the default tab and counts bookings, not conversations.
  const reports = await get('/reports?tab=chats&' + range);
  const decisions = await get('/reports?tab=decisions&' + range);
  const live = await get('/api/metrics?' + range);
  assert.equal(dashboard.status, 200);
  assert.equal(reports.status, 200);
  assert.equal(decisions.status, 200);
  assert.equal(live.status, 200);

  const payload = JSON.parse(live.body);

  // the same metric, read from three screens and from the live endpoint
  for (const key of ['conversations', 'confirmed']) {
    const onDashboard = printed(dashboard.body, key);
    const onReports = printed(reports.body, key);
    const fromApi = payload.display[key];
    assert.ok(onDashboard != null, 'dashboard prints ' + key);
    assert.ok(onReports != null, 'reports prints ' + key);
    assert.equal(onDashboard, onReports, key + ' matches between dashboard and reports');
    assert.equal(onReports, fromApi, key + ' matches the live endpoint');
  }

  // bookings and cancellations: decisions and reports count the same rows
  const model = metrics.summary(open(DB), businessId, { from: day, to: day, compare: false });
  assert.equal(printed(decisions.body, 'booked'), String(model.kpis.booked));
  assert.equal(printed(decisions.body, 'canceled_pair'), String(model.kpis.canceled_total),
    'the decisions board counts a no-show as a lost slot, same as the numbers tab');
  assert.equal(printed(reports.body, 'canceled_total'), String(model.kpis.canceled_total));
  assert.equal(model.kpis.canceled_total, model.kpis.canceled + model.kpis.no_show);
});

test('the change indicator compares against the period just before', async (t) => {
  const businessId = seed();
  const db = open(DB);
  const day = today();
  const previous = metrics.previousRange(day, day);
  assert.equal(previous.to, new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10));

  const model = metrics.summary(db, businessId, { from: day, to: day });
  assert.ok(model.compare, 'a previous period is there to compare against');
  assert.equal(model.compare.from, previous.from);
  assert.equal(model.compare.kpis.conversations, 0, 'nothing happened the day before');

  const shown = metrics.display(model);
  assert.equal(shown.conversations_delta, 'جديد في هذي الفترة', 'from nothing to something is a new figure');
  assert.equal(shown.conversations_prev, '0');

  // a flat metric says so instead of inventing a percentage
  assert.equal(metrics.deltaText({ kpis: { x: 5 }, compare: { kpis: { x: 5 } } }, 'x'), 'بدون تغيير');
  assert.equal(metrics.deltaText({ kpis: { x: 8 }, compare: { kpis: { x: 4 } } }, 'x'), '▲ 100%');
  assert.equal(metrics.deltaText({ kpis: { x: 2 }, compare: { kpis: { x: 4 } } }, 'x'), '▼ 50%');
});

test('every screen answers 200 with a session', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const form = 'serial=BS-777001&phone=0111111111';
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
    body: form,
  });
  const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');

  const pages = [
    '/dashboard', '/reports', '/reports?tab=decisions', '/inbox', '/waitlist', '/customers', '/bot',
    '/knowledge', '/personas', '/channels', '/automations', '/campaigns', '/billing', '/pages',
    '/search?q=تنظيف', '/assistant', '/api/metrics',
  ];
  for (const page of pages) {
    const res = await request(port, encodeURI(page), { headers: { Cookie: cookie } });
    assert.equal(res.status, 200, page + ' answers 200');
  }
});

// An overlay is a class plus the `hidden` attribute. A class that sets
// `display` beats the attribute, so /knowledge opened with its "new base"
// dialog already covering the page. The guard in base.css is what keeps that
// from happening again on any overlay, and the dialog still ships closed.
test('a hidden overlay stays hidden', async () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'base.css'), 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/, 'base.css must keep [hidden] elements hidden whatever display a class gives them');
  const knowledge = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'knowledge.js'), 'utf8');
  assert.match(knowledge, /class="modal-overlay[^"]*"\s+id="kb-new"\s+hidden/, 'the new-base dialog ships closed');
});

test('a date in a list row reads in Arabic, not as a raw timestamp', () => {
  const { whenAr } = require('../src/views/layout');
  const older = whenAr('2026-01-05 09:00:00', 'Asia/Riyadh');
  assert.match(older, /يناير/);
  assert.match(older, /[0-9]/, 'the day is written in digits');
  assert.doesNotMatch(older, /[\u0660-\u0669]/, 'and in the Western digits the whole product prints');
  assert.doesNotMatch(older, /2026-01-05/, 'no ISO date reaches the row');
});
