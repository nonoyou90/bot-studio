'use strict';
// Phase 4B: campaigns — real segments, real counts, opt-out, one message per
// patient per day, quiet hours, and results that match what happened.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const campaigns = require('../src/lib/campaigns');
const optout = require('../src/lib/optout');
const consent = require('../src/lib/consent');

function clinic(db, name, slug, serial, quiet) {
  const q = quiet || ['03:00', '03:01'];
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, quiet_start, quiet_end)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة', ?, ?)`
  ).run(name, slug, serial, q[0], q[1]).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  return { id, doctor, service };
}

function patient(db, businessId, name, phone, tags) {
  const id = db.prepare('INSERT INTO customers (business_id, name, phone, phone_key, tags) VALUES (?, ?, ?, ?, ?)')
    .run(businessId, name, phone, String(phone).replace(/\D/g, ''), tags || null).lastInsertRowid;
  // A campaign only goes out to someone whose 24-hour window is open, so the
  // fixture has the patient write in first. Without this the send is refused for
  // the window, and the test would be measuring the wrong refusal.
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_phone) VALUES (?, ?, '{}', ?)")
    .run('cs_' + id, businessId, phone);
  // Stamped an hour back so it opens the window without reading as a reply to a
  // campaign that has not been sent yet.
  db.prepare("INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, 'user', 'أبغى موعد', datetime('now', '-1 hour'))").run('cs_' + id);
  // A marketing campaign needs a yes that covers marketing, so the fixture has one.
  consent.grant(db, { businessId, phone, scope: 'both', source: 'staff', channel: 'console', note: 'fixture' });
  return id;
}

let slot = 0;
function booking(db, c, phone, daysAgo, opts) {
  const o = opts || {};
  const ms = Date.now() - daysAgo * 86400000 + (slot += 7) * 60000;
  const start = new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  return db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(c.id, c.doctor, o.serviceId || c.service, 'مريض', phone, start, start, o.status || 'confirmed').lastInsertRowid;
}

test('a tag segment counts exactly what the database has', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910001');
  patient(db, c.id, 'سارة', '0550000001', 'أطفال');
  patient(db, c.id, 'نورة', '0550000002', 'أطفال, تقويم');
  patient(db, c.id, 'عبدالله', '0550000003', 'تقويم');
  patient(db, c.id, 'محمد', '0550000004', null);
  const seg = campaigns.segment(db, c.id, { tag: 'أطفال' });
  assert.equal(seg.count, 2);
  assert.deepEqual(seg.rows.map((r) => r.name).sort(), ['سارة', 'نورة'].sort());
  const dbCount = db.prepare("SELECT COUNT(*) c FROM customers WHERE business_id = ? AND tags LIKE '%أطفال%'").get(c.id).c;
  assert.equal(seg.count, dbCount);
});

test('a no-visit segment uses the real last booking date', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910002');
  patient(db, c.id, 'قديمة', '0550000011', null);
  patient(db, c.id, 'حديثة', '0550000012', null);
  booking(db, c, '0550000011', 120);
  booking(db, c, '0550000012', 5);
  const seg = campaigns.segment(db, c.id, { noVisitDays: 90 });
  assert.equal(seg.count, 1);
  assert.equal(seg.rows[0].name, 'قديمة');
  const fresh = campaigns.segment(db, c.id, { noVisitDays: 3 });
  assert.equal(fresh.count, 2);
});

test('segments work by service and by cancellation history', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910003');
  const other = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(c.id, 'تبييض', 800, 60).lastInsertRowid;
  patient(db, c.id, 'أ', '0550000021', null);
  patient(db, c.id, 'ب', '0550000022', null);
  booking(db, c, '0550000021', 10, { serviceId: other });
  booking(db, c, '0550000022', 10, { serviceId: c.service });
  const byService = campaigns.segment(db, c.id, { serviceId: other });
  assert.equal(byService.count, 1);
  assert.equal(byService.rows[0].name, 'أ');
  booking(db, c, '0550000022', 30, { status: 'canceled' });
  const byCancel = campaigns.segment(db, c.id, { noShow: true });
  assert.equal(byCancel.count, 1);
  assert.equal(byCancel.rows[0].name, 'ب');
});

test('placeholders are filled for the preview and the send', () => {
  assert.equal(
    campaigns.render('هلا {{name}}، في {{clinic}}', { name: 'سارة', clinic: 'النخيل' }),
    'هلا سارة، في النخيل'
  );
  assert.equal(campaigns.render('هلا {{ name }}', { name: 'نورة' }), 'هلا نورة');
});

test('an opted-out patient is skipped and never messaged', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910004');
  patient(db, c.id, 'سارة', '0550000031', 'أطفال');
  patient(db, c.id, 'نورة', '0550000032', 'أطفال');
  campaigns.optOut(db, c.id, '0550000031', 'طلب العميل');
  const campaign = campaigns.create(db, c.id, { name: 'عرض', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  const out = await campaigns.send(db, c.id, campaign.id, {});
  assert.equal(out.ok, true);
  assert.equal(out.sent, 1);
  assert.equal(out.skipped, 1);
  const rows = campaigns.targets(db, campaign.id);
  const skipped = rows.find((r) => r.status === 'skipped');
  assert.equal(skipped.phone, '0550000031');
  assert.equal(skipped.error, 'opted_out');
  // The patient wrote in (that is what opens the window), and the campaign still
  // put nothing in that thread: skipped means skipped.
  const written = db.prepare(
    "SELECT COUNT(*) c FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id WHERE s.business_id = ? AND s.customer_phone = ? AND m.role = 'bot'"
  ).get(c.id, '0550000031').c;
  assert.equal(written, 0);
});

test('one campaign message per patient per day, the second is capped', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910005');
  patient(db, c.id, 'سارة', '0550000041', 'أطفال');
  const first = campaigns.create(db, c.id, { name: 'الأولى', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  const second = campaigns.create(db, c.id, { name: 'الثانية', message: 'مرة ثانية {{name}}', tag: 'أطفال' }, 'المالك');
  const out1 = await campaigns.send(db, c.id, first.id, {});
  assert.equal(out1.sent, 1);
  const out2 = await campaigns.send(db, c.id, second.id, {});
  assert.equal(out2.sent, 0);
  assert.equal(out2.skipped, 1);
  const row = campaigns.targets(db, second.id)[0];
  assert.equal(row.error, 'daily_cap');
});

test('quiet hours stop the whole send and nothing is marked', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910006', ['00:00', '23:59']);
  patient(db, c.id, 'سارة', '0550000051', 'أطفال');
  const campaign = campaigns.create(db, c.id, { name: 'ليلية', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  const out = await campaigns.send(db, c.id, campaign.id, {});
  assert.equal(out.ok, false);
  assert.equal(out.error, 'quiet_hours');
  assert.equal(campaigns.targets(db, campaign.id).length, 0);
  assert.equal(campaigns.get(db, c.id, campaign.id).status, 'draft');
});

test('stop words are recognised and recorded as an opt-out', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910007');
  patient(db, c.id, 'سارة', '0550000061', null);
  assert.equal(optout.isStopMessage('الغاء'), true);
  assert.equal(optout.isStopMessage('إلغاء الاشتراك'), true);
  assert.equal(optout.isStopMessage('أبي موعد بكرة'), false);
  assert.equal(campaigns.isOptedOut(db, c.id, '0550000061'), false);
  campaigns.optOut(db, c.id, '+966550000061', 'طلب العميل من واتساب');
  assert.equal(campaigns.isOptedOut(db, c.id, '0550000061'), true);
  assert.equal(campaigns.optOuts(db, c.id).length, 1);
  assert.equal(campaigns.segment(db, c.id, {}).rows[0].optedOut, true);
  campaigns.optIn(db, c.id, '0550000061');
  assert.equal(campaigns.isOptedOut(db, c.id, '0550000061'), false);
});

test('results count sent, replied and opted out from the real log', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910008');
  patient(db, c.id, 'سارة', '0550000071', 'أطفال');
  patient(db, c.id, 'نورة', '0550000072', 'أطفال');
  const campaign = campaigns.create(db, c.id, { name: 'عرض', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  await campaigns.send(db, c.id, campaign.id, {});
  const session = db.prepare('SELECT * FROM chat_sessions WHERE business_id = ? AND customer_phone = ?').get(c.id, '0550000071');
  assert.ok(session, 'the campaign wrote into the patient thread');
  db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES (?, 'user', 'أبغى موعد')").run(session.id);
  const out = campaigns.results(db, c.id, campaign.id);
  assert.equal(out.counts.sent, 2);
  assert.equal(out.counts.replied, 1);
  assert.equal(out.rows.length, 2);
});

test('a campaign belongs to one clinic only', async () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910009');
  const b = clinic(db, 'عيادة الياسمين', 'yasmin', 'BS-910010');
  patient(db, a.id, 'سارة', '0550000081', 'أطفال');
  patient(db, b.id, 'هند', '0550000082', 'أطفال');
  const campaign = campaigns.create(db, a.id, { name: 'عرض', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  assert.equal(campaigns.get(db, b.id, campaign.id), null);
  assert.equal(campaigns.results(db, b.id, campaign.id), null);
  const out = await campaigns.send(db, b.id, campaign.id, {});
  assert.equal(out.ok, false);
  assert.equal(campaigns.targets(db, campaign.id).length, 0);
  assert.equal(campaigns.list(db, b.id).length, 0);
});

test('scheduled campaigns go out when due, not before', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-910011');
  patient(db, c.id, 'سارة', '0550000091', 'أطفال');
  const past = campaigns.create(db, c.id, { name: 'ماضية', message: 'هلا {{name}}', tag: 'أطفال', scheduled_at: '2020-01-01 09:00' }, 'المالك');
  const future = campaigns.create(db, c.id, { name: 'جاية', message: 'هلا {{name}}', tag: 'أطفال', scheduled_at: '2099-01-01 09:00' }, 'المالك');
  assert.equal(campaigns.get(db, c.id, past.id).status, 'scheduled');
  const due = await campaigns.runDue(db);
  assert.equal(due.campaigns, 1);
  assert.equal(due.sent, 1);
  assert.equal(campaigns.get(db, c.id, past.id).status, 'sent');
  assert.equal(campaigns.get(db, c.id, future.id).status, 'scheduled');
});
