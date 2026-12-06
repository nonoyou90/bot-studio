'use strict';
// Calendar sync, proven without a Google account.
//
// The booking code calls the interface, so a provider registered here stands in
// for Google and the test sees exactly what the booking asked it to do. The
// Google provider itself is tested below through its HTTP layer, replaced with a
// capture, which proves the request shape, the refresh, and the token handling.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const { createBooking, cancelBooking, rescheduleBooking } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');
const calendar = require('../src/lib/calendar');
const google = require('../src/lib/calendar/google');
const integrations = require('../src/lib/integrations');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const target = addDays(today, 3);
const NOW = { date: today, time: '07:00' };

function fixture(slug, existing) {
  const db = existing || open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة اختبار', ?, 'الرياض', '0111111111', '966500000000', 'Asia/Riyadh', 'SAR', ?)`
  ).run(slug, 'BS-' + Math.random().toString(36).slice(2, 8)).lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '12:00');
  return { db, biz, service, doctor };
}

function fake(id, sink, behaviour) {
  calendar.setProvider(id, {
    id,
    apply: async (args) => {
      sink.push(args);
      if (behaviour) return behaviour(args);
      return { ok: true, event_id: 'ev-' + args.booking.id };
    },
  });
}

test("two clinics in one database never see each other's calendar", async () => {
  // One database, two tenants, each with its own calendar. This is the shape a
  // real deployment has, and the shape an isolation bug hides in.
  const a = fixture('clinic-a');
  const b = fixture('clinic-b', a.db);
  const sinkA = [];
  const sinkB = [];
  fake('fakeA', sinkA);
  fake('fakeB', sinkB);
  integrations.save(a.db, a.biz, 'calendar', 'fakeA', { status: 'connected', account: 'a@clinic.test', secret: { calendar_id: 'cal-a' } });
  integrations.save(a.db, b.biz, 'calendar', 'fakeB', { status: 'connected', account: 'b@clinic.test', secret: { calendar_id: 'cal-b' } });

  const madeA = createBooking(a.db, {
    businessId: a.biz, doctorId: a.doctor, serviceId: a.service, patientName: 'محمد',
    patientPhone: '0551234567', date: target, time: '10:00', nowOverride: NOW,
  });
  assert.equal(madeA.ok, true);
  await calendar.settled();
  assert.equal(sinkA.length, 1, 'clinic A got its event');
  assert.equal(sinkB.length, 0, "clinic B's calendar was never touched");
  assert.equal(sinkA[0].secret.calendar_id, 'cal-a');
  assert.equal(sinkA[0].booking.id, madeA.booking.id);

  // And the other way round: B's booking goes to B, and A's calendar stays put.
  const madeB = createBooking(a.db, {
    businessId: b.biz, doctorId: b.doctor, serviceId: b.service, patientName: 'سالم',
    patientPhone: '0550000077', date: target, time: '10:00', nowOverride: NOW,
  });
  assert.equal(madeB.ok, true);
  await calendar.settled();
  assert.equal(sinkB.length, 1);
  assert.equal(sinkB[0].secret.calendar_id, 'cal-b');
  assert.equal(sinkA.length, 1, "clinic A's calendar was not written again");
  assert.notEqual(sinkA[0].secret.calendar_id, sinkB[0].secret.calendar_id);

  const row = a.db.prepare('SELECT * FROM bookings WHERE id = ?').get(madeA.booking.id);
  assert.equal(row.calendar_state, 'synced');
  assert.equal(row.calendar_event_id, 'ev-' + madeA.booking.id);
  assert.ok(row.calendar_synced_at);
  const rowB = a.db.prepare('SELECT * FROM bookings WHERE id = ?').get(madeB.booking.id);
  assert.equal(rowB.calendar_event_id, 'ev-' + madeB.booking.id);
});

test('a calendar that fails leaves the booking alone and says why', async () => {
  const { db, biz, service, doctor } = fixture('clinic-c');
  fake('fakeFail', [], async () => ({ ok: false, error: 'google_403: quota exceeded' }));
  integrations.save(db, biz, 'calendar', 'fakeFail', { status: 'connected', secret: { calendar_id: 'cal-c' } });

  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'هند',
    patientPhone: '0550000011', date: target, time: '09:30', nowOverride: NOW,
  });
  assert.equal(made.ok, true, 'the appointment exists regardless of the calendar');
  await calendar.settled();
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(made.booking.id);
  assert.equal(row.status, 'confirmed');
  assert.equal(row.calendar_state, 'failed');
  assert.match(row.calendar_error, /quota/);
});

test('a moved booking updates the same event and a cancelled one removes it', async () => {
  const { db, biz, service, doctor } = fixture('clinic-d');
  const sink = [];
  fake('fakeD', sink);
  integrations.save(db, biz, 'calendar', 'fakeD', { status: 'connected', secret: { calendar_id: 'cal-d' } });
  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'ريم',
    patientPhone: '0550000012', date: target, time: '09:00', nowOverride: NOW,
  });
  await calendar.settled();
  const firstEvent = db.prepare('SELECT calendar_event_id FROM bookings WHERE id = ?').get(made.booking.id).calendar_event_id;

  const moved = rescheduleBooking(db, { businessId: biz, bookingId: made.booking.id, date: target, time: '11:00' });
  assert.equal(moved.ok, true, moved.error);
  await calendar.settled();
  assert.equal(sink.length, 2);
  assert.equal(sink[1].action, 'upsert');
  assert.equal(sink[1].booking.calendar_event_id, firstEvent, 'the same event is moved, not a second one created');

  const cancelled = cancelBooking(db, made.booking.id, biz);
  assert.equal(cancelled.ok, true);
  await calendar.settled();
  assert.equal(sink.length, 3);
  assert.equal(sink[2].action, 'delete');
  assert.equal(sink[2].booking.calendar_event_id, firstEvent);
  assert.equal(db.prepare('SELECT calendar_state FROM bookings WHERE id = ?').get(made.booking.id).calendar_state, 'off');
});

test('a clinic with nothing connected is simply off', async () => {
  const { db, biz, service, doctor } = fixture('clinic-e');
  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'سالم',
    patientPhone: '0550000013', date: target, time: '10:00', nowOverride: NOW,
  });
  assert.equal(made.ok, true);
  await calendar.settled();
  assert.equal(db.prepare('SELECT calendar_state FROM bookings WHERE id = ?').get(made.booking.id).calendar_state, 'off');
});

// ---- the Google provider, through its HTTP layer ---------------------------

function captureHttp(handler) {
  const calls = [];
  google.setRequest(async (options) => {
    calls.push(options);
    return handler(options, calls.length);
  });
  return calls;
}

const BOOKING = {
  id: 7,
  service_name: 'تنظيف الأسنان',
  patient_name: 'محمد سامي',
  patient_phone: '0551234567',
  price_label: '200 SAR',
  start_at: '2026-12-10 10:00',
  end_at: '2026-12-10 10:30',
  calendar_event_id: null,
};

test('the event carries what a clinic needs, in the clinic timezone', async () => {
  const calls = captureHttp(async () => ({ status: 200, text: JSON.stringify({ id: 'g-1' }) }));
  const out = await google.apply({
    secret: { access_token: 'at', expires_at: Date.now() + 3600 * 1000, calendar_id: 'primary' },
    credentials: {},
    booking: BOOKING,
    business: { timezone: 'Asia/Riyadh' },
    action: 'upsert',
  });
  assert.equal(out.ok, true);
  assert.equal(out.event_id, 'g-1');
  const post = calls[0];
  assert.equal(post.method, 'POST');
  assert.match(post.url, /\/calendars\/primary\/events$/);
  assert.equal(post.headers.Authorization, 'Bearer at');
  const body = JSON.parse(post.body);
  assert.match(body.summary, /تنظيف الأسنان/);
  assert.match(body.summary, /محمد سامي/);
  assert.match(body.description, /0551234567/);
  assert.match(body.description, /رقم الحجز: 7/);
  assert.equal(body.start.dateTime, '2026-12-10T10:00:00');
  assert.equal(body.start.timeZone, 'Asia/Riyadh');
});

test('an expired token is refreshed with nobody present', async () => {
  const calls = captureHttp(async (options) => {
    if (options.url.indexOf('oauth2') !== -1) {
      return { status: 200, text: JSON.stringify({ access_token: 'fresh', expires_in: 3600 }) };
    }
    return { status: 200, text: JSON.stringify({ id: 'g-2' }) };
  });
  const out = await google.apply({
    secret: { refresh_token: 'rt', access_token: 'old', expires_at: Date.now() - 1000, calendar_id: 'primary' },
    credentials: { clientId: 'cid', clientSecret: 'cs' },
    booking: BOOKING,
    business: { timezone: 'Asia/Riyadh' },
    action: 'upsert',
  });
  assert.equal(out.ok, true);
  assert.match(calls[0].url, /oauth2\.googleapis\.com\/token/);
  assert.match(String(calls[0].body), /grant_type=refresh_token/);
  assert.equal(calls[1].headers.Authorization, 'Bearer fresh');
  assert.equal(out.secret.access_token, 'fresh', 'the new token goes back to be stored');
  assert.equal(out.secret.refresh_token, 'rt', 'the refresh token is kept, not replaced');
});

test('a revoked or unauthorised token is reported, not retried blindly', async () => {
  captureHttp(async () => ({ status: 401, text: '{"error":"invalid_grant"}' }));
  const out = await google.apply({
    secret: { access_token: 'at', expires_at: Date.now() + 3600 * 1000 },
    credentials: {},
    booking: BOOKING,
    business: { timezone: 'Asia/Riyadh' },
    action: 'upsert',
  });
  assert.equal(out.ok, false);
  assert.match(out.error, /google_unauthorized/);
});

test('deleting an event that is already gone counts as gone', async () => {
  captureHttp(async () => ({ status: 404, text: '{"error":{"code":404}}' }));
  const out = await google.apply({
    secret: { access_token: 'at', expires_at: Date.now() + 3600 * 1000 },
    credentials: {},
    booking: Object.assign({}, BOOKING, { calendar_event_id: 'g-9' }),
    business: { timezone: 'Asia/Riyadh' },
    action: 'delete',
  });
  assert.equal(out.ok, true);
  assert.equal(out.skipped, true);
});

test('the token is never in a row a page can read', () => {
  const { db, biz } = fixture('clinic-f');
  integrations.save(db, biz, 'calendar', 'google', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { refresh_token: 'rt-secret', access_token: 'at-secret', calendar_id: 'primary' },
  });
  const listed = JSON.stringify(integrations.list(db, biz));
  assert.equal(listed.indexOf('rt-secret'), -1);
  assert.equal(listed.indexOf('at-secret'), -1);
  assert.equal(listed.indexOf('refresh_token'), -1);
});

// ---- the service-account route, which needs no review at all ---------------

const crypto = require('node:crypto');
const serviceAccount = require('../src/lib/calendar/google-service');

test('the service account signs its own token, and the signature holds', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  let sentJwt = null;
  const calls = [];
  serviceAccount.setRequest(async (options) => {
    calls.push(options);
    if (options.url.indexOf('oauth2') !== -1) {
      sentJwt = decodeURIComponent(String(options.body).split('assertion=')[1] || '');
      return { status: 200, text: JSON.stringify({ access_token: 'sa-token', expires_in: 3600 }) };
    }
    return { status: 200, text: JSON.stringify({ id: 'sa-event-1' }) };
  });

  const out = await serviceAccount.apply({
    secret: { client_email: 'bot@project.iam.gserviceaccount.com', private_key: pem, calendar_id: 'clinic-cal@group.calendar.google.com' },
    booking: BOOKING,
    business: { timezone: 'Asia/Riyadh' },
    action: 'upsert',
  });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.event_id, 'sa-event-1');

  const parts = sentJwt.split('.');
  assert.equal(parts.length, 3);
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'RS256');
  assert.equal(claims.iss, 'bot@project.iam.gserviceaccount.com');
  assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
  assert.match(claims.scope, /calendar\.events/);
  assert.ok(claims.exp > claims.iat);
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts[0] + '.' + parts[1]);
  assert.equal(verifier.verify(publicKey, Buffer.from(parts[2], 'base64url')), true, 'the signature is genuine');

  const post = calls.find((c) => c.url.indexOf('/events') !== -1);
  assert.match(post.url, /calendars\/clinic-cal%40group\.calendar\.google\.com\/events/);
  assert.equal(post.headers.Authorization, 'Bearer sa-token');
  assert.equal(out.secret.access_token, 'sa-token');
  assert.equal(out.secret.private_key, pem, 'the key is kept, not replaced');
});

test('a booking syncs through the service account route with no OAuth anywhere', async () => {
  const { db, biz, service, doctor } = fixture('clinic-sa');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const calls = [];
  serviceAccount.setRequest(async (options) => {
    calls.push(options);
    if (options.url.indexOf('oauth2') !== -1) return { status: 200, text: JSON.stringify({ access_token: 'sa-token', expires_in: 3600 }) };
    return { status: 200, text: JSON.stringify({ id: 'sa-77' }) };
  });
  integrations.save(db, biz, 'calendar', 'google-service', {
    status: 'connected',
    account: 'clinic-cal@group.calendar.google.com',
    secret: { client_email: 'bot@project.iam.gserviceaccount.com', private_key: pem, calendar_id: 'clinic-cal@group.calendar.google.com' },
  });

  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'محمد',
    patientPhone: '0551234567', date: target, time: '09:00', nowOverride: NOW,
  });
  assert.equal(made.ok, true);
  await calendar.settled();
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(made.booking.id);
  assert.equal(row.calendar_state, 'synced');
  assert.equal(row.calendar_event_id, 'sa-77');
  assert.ok(calls.some((c) => c.url.indexOf('/calendars/') !== -1));
  assert.equal(calls.some((c) => /accounts\.google\.com/.test(c.url)), false, 'no consent screen in this path');
});

test('a service account with a broken key fails loudly and leaves the booking alone', async () => {
  const { db, biz, service, doctor } = fixture('clinic-sa2');
  integrations.save(db, biz, 'calendar', 'google-service', {
    status: 'connected',
    secret: { client_email: 'bot@project.iam.gserviceaccount.com', private_key: 'not a key', calendar_id: 'cal' },
  });
  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'هند',
    patientPhone: '0550000021', date: target, time: '10:00', nowOverride: NOW,
  });
  assert.equal(made.ok, true);
  await calendar.settled();
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(made.booking.id);
  assert.equal(row.calendar_state, 'failed');
  assert.match(row.calendar_error, /service_account_key_unreadable/);
});

test('a calendar whose last test failed is still tried on the next booking', async () => {
  const { db, biz, service, doctor } = fixture('clinic-retry');
  let mode = 'fail';
  const sink = [];
  calendar.setProvider('fakeRetry', {
    id: 'fakeRetry',
    apply: async (args) => {
      sink.push(args);
      return mode === 'fail' ? { ok: false, error: 'google_503: backend error' } : { ok: true, event_id: 'ev-ok' };
    },
    probe: async () => ({ ok: false, error: 'google_503: backend error' }),
  });
  integrations.save(db, biz, 'calendar', 'fakeRetry', { status: 'connected', secret: { calendar_id: 'cal-r' } });

  const probe = await calendar.test(db, biz);
  assert.equal(probe.ok, false);
  assert.equal(integrations.row(db, biz, 'calendar', 'fakeRetry').status, 'error');

  mode = 'ok';
  const made = createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: service, patientName: 'ليان',
    patientPhone: '0550000031', date: target, time: '10:30', nowOverride: NOW,
  });
  assert.equal(made.ok, true);
  await calendar.settled();
  assert.equal(sink.length, 1, 'the booking still reached the calendar after a failed test');
  assert.equal(db.prepare('SELECT calendar_state FROM bookings WHERE id = ?').get(made.booking.id).calendar_state, 'synced');
});
