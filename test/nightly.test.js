'use strict';
// The one message a clinic gets when it opens.
//
// Three numbers, once a day, at the first appointment: what came in overnight,
// what is waiting to be confirmed, who is waiting on a person. Nothing at all
// when the night was quiet, and the screen says why when it cannot be sent.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const notifications = require('../src/lib/notifications');
const nightly = require('../src/lib/nightly');
const { nowParts, weekdayOf } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;

function clinic(db, opts) {
  const o = opts || {};
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', ?, 'SAR', 'BS-100001', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(id, 'د. نورة').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '21:00');
  if (o.owner !== false) {
    db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)')
      .run(id, 'أم عبدالله', '966501234567', 'owner');
  }
  return { id, doctor, service };
}

function stub() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.N' + calls.length }] }) };
  };
  return { calls, fetchImpl };
}

function connect(db, businessId) {
  channels.save(db, businessId, 'whatsapp', {
    phone_number_id: 'PN-' + businessId,
    access_token: 'EAAG-test',
    verify_token: 'v-' + businessId,
    status: 'connected',
  });
}

function nightTemplate(db, businessId, name) {
  notifications.settings(db, businessId);
  db.prepare('UPDATE notification_settings SET wa_template_night = ? WHERE business_id = ?')
    .run(name === undefined ? 'opening_summary' : name, businessId);
}

// A night with one conversation, one booking waiting to be confirmed, and one
// patient waiting on a person.
function busyNight(db, businessId, doctor, service) {
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, created_at, updated_at, status) VALUES (?, ?, '{}', ?, ?, 'open')")
    .run('cs_night', businessId, today + ' 02:00:00', today + ' 02:10:00');
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, created_at, updated_at, status) VALUES (?, ?, '{}', ?, ?, 'needs')")
    .run('cs_needs', businessId, today + ' 03:00:00', today + ' 03:10:00');
  db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
     VALUES (?, ?, ?, 'مريض الليل', '966500000111', ?, ?, 'pending', 'chat', ?)`
  ).run(businessId, doctor, service, today + ' 18:00', today + ' 18:30', today + ' 02:30:00');
}

function opening(parts) {
  const p = parts || { time: '09:00', minutes: 9 * 60 };
  return { date: today, weekday: weekdayOf(today), time: p.time, minutes: p.minutes };
}

test('عند أول موعد: رسالة وحدة بالأرقام الثلاثة، مرة واحدة في اليوم', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  connect(db, biz.id);
  nightTemplate(db, biz.id);
  busyNight(db, biz.id, biz.doctor, biz.service);
  const s = stub();

  const out = await nightly.runDue(db, { parts: opening(), fetchImpl: s.fetchImpl });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].status, 'sent');
  assert.strictEqual(s.calls.length, 1);

  const body = JSON.parse(s.calls[0].init.body);
  assert.equal(body.type, 'template');
  assert.equal(body.template.name, 'opening_summary');
  const params = body.template.components[0].parameters.map((p) => p.text);
  assert.deepStrictEqual(params, ['عيادة الابتسامة', '2', '1', '1']);

  const again = await nightly.runDue(db, { parts: opening({ time: '09:05', minutes: 9 * 60 + 5 }), fetchImpl: s.fetchImpl });
  assert.strictEqual(again.length, 0, 'one message a day');
  assert.strictEqual(s.calls.length, 1);
});

test('ليلة ما صار فيها شي: ما ينرسل ولا رسالة', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  connect(db, biz.id);
  nightTemplate(db, biz.id);
  const s = stub();

  const out = await nightly.runDue(db, { parts: opening(), fetchImpl: s.fetchImpl });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].status, 'skipped_empty');
  assert.strictEqual(s.calls.length, 0);
});

test('قبل ما تفتح العيادة ما يصير شي', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  connect(db, biz.id);
  nightTemplate(db, biz.id);
  busyNight(db, biz.id, biz.doctor, biz.service);
  const s = stub();

  const out = await nightly.runDue(db, { parts: opening({ time: '08:30', minutes: 8 * 60 + 30 }), fetchImpl: s.fetchImpl });
  assert.strictEqual(out.length, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM nightly_digests').get().c, 0);
});

test('ما فيه رقم مالك: ما ينرسل، والشاشة تقول ليش', async () => {
  const db = open(':memory:');
  const biz = clinic(db, { owner: false });
  connect(db, biz.id);
  nightTemplate(db, biz.id);
  busyNight(db, biz.id, biz.doctor, biz.service);
  const s = stub();

  const out = await nightly.runDue(db, { parts: opening(), fetchImpl: s.fetchImpl });
  assert.strictEqual(out[0].status, 'no_target');
  assert.strictEqual(s.calls.length, 0);

  const state = nightly.state(db, biz.id);
  assert.strictEqual(state.phone, null);
  assert.strictEqual(state.ready, false);
});

test('ما فيه قالب ملخص: ما ينرسل نص حر بداله', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  connect(db, biz.id);
  busyNight(db, biz.id, biz.doctor, biz.service);
  const s = stub();

  const out = await nightly.runDue(db, { parts: opening(), fetchImpl: s.fetchImpl });
  assert.strictEqual(out[0].status, 'no_template');
  assert.strictEqual(s.calls.length, 0);
  assert.strictEqual(nightly.state(db, biz.id).ready, false);
});

test('نص الرسالة يقول الأرقام الثلاثة ويسمّي القائمة', () => {
  const text = nightly.message({ name: 'عيادة الابتسامة' }, { conversations: 4, held: 2, waiting: 3 });
  assert.match(text, /محادثات: 4/);
  assert.match(text, /حجوزات بانتظار التأكيد: 2/);
  assert.match(text, /مرضى بانتظار موظف: 3/);
  assert.match(text, /بوت ستوديو/);
});
