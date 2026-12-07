'use strict';
// A waitlist offer is a message the clinic starts, not an answer.
//
// WhatsApp takes free text for 24 hours after the patient's own last message
// and refuses it after that. An offer that never arrives is a slot that sits
// idle while the patient waits for a message that is not coming, so outside the
// window the offer goes out on the clinic's approved template.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const bot = require('../src/lib/bot');
const booking = require('../src/lib/booking');
const waitlist = require('../src/lib/waitlist');
const notifications = require('../src/lib/notifications');
const whatsapp = require('../src/lib/whatsapp');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);
const PATIENT = '966500000321';

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي', '0112345678', '966501234567', ?, 'SAR', 'BS-930001', 'سارة')`
  ).run(TZ).lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd += 1) hours.run(doctor, wd, '09:00', '21:00');
  channels.save(db, biz, 'whatsapp', {
    phone_number_id: 'PN-' + biz,
    access_token: 'EAAG-test',
    verify_token: 'v-' + biz,
    status: 'connected',
  });
  return { db, biz, svc, doctor };
}

function stub() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.D' + calls.length }] }) };
  };
  return { calls, fetchImpl };
}

function template(db, businessId, name) {
  notifications.settings(db, businessId);
  db.prepare('UPDATE notification_settings SET wa_template_reminder = ? WHERE business_id = ?')
    .run(name === undefined ? 'appointment_reminder' : name, businessId);
}

// A cancelled booking frees a slot, and the queue takes it from there.
function offersFor(db, biz, svc, doctor) {
  const made = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'صاحب الموعد', patientPhone: '0503333333', date: tomorrow, time: '10:00',
  });
  const out = booking.cancelBooking(db, made.booking.id, biz, { noWaitlist: true });
  const freed = waitlist.recoverSlot(db, biz, out.booking);
  assert.strictEqual(freed.ok, true);
  assert.strictEqual(freed.offers.length, 1);
  return freed.offers;
}

test('مريض ما راسلنا من أمس: العرض يوصل على قالب معتمد', async () => {
  const { db, biz, svc, doctor } = fixture();
  template(db, biz);
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: PATIENT, serviceId: svc, doctorId: doctor, source: 'staff' });
  const offers = offersFor(db, biz, svc, doctor);
  const s = stub();

  const out = await waitlist.deliver(db, offers, { fetchImpl: s.fetchImpl });
  assert.strictEqual(out[0].sent.ok, true);
  assert.strictEqual(s.calls.length, 1);
  const body = JSON.parse(s.calls[0].init.body);
  assert.equal(body.type, 'template', 'free text would have been refused');
  assert.equal(body.template.name, 'appointment_reminder');
  const params = body.template.components[0].parameters.map((p) => p.text);
  assert.strictEqual(params[0], 'منتظر');
  assert.strictEqual(params[1], 'عيادة الابتسامة');
  assert.strictEqual(params[2], 'تنظيف الأسنان');
  assert.strictEqual(params[3], tomorrow);
  assert.strictEqual(params[4], '10:00');

  // The clinic still sees the whole offer in the thread.
  const bodies = db.prepare('SELECT body FROM chat_messages').all().map((m) => m.body);
  assert.ok(bodies.some((b) => b.includes('موعد فاضي')));
});

test('مريض ما راسلنا وما فيه قالب: ما ينرسل، والخطأ يبين', async () => {
  const { db, biz, svc, doctor } = fixture();
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: PATIENT, serviceId: svc, doctorId: doctor, source: 'staff' });
  const offers = offersFor(db, biz, svc, doctor);
  const s = stub();

  const out = await waitlist.deliver(db, offers, { fetchImpl: s.fetchImpl });
  assert.strictEqual(out[0].sent.ok, false);
  assert.strictEqual(out[0].sent.error, 'no_template');
  assert.strictEqual(s.calls.length, 0, 'nothing was handed to Meta to be rejected');
});

test('مريض راسلنا اليوم: العرض يوصل نص عادي', async () => {
  const { db, biz, svc, doctor } = fixture();
  template(db, biz);
  const thread = whatsapp.sessionForPhone(db, biz, PATIENT, 'منتظر');
  bot.addMessage(db, thread.id, 'user', 'أبغى موعد بكرة');
  waitlist.addEntry(db, biz, { name: 'منتظر', phone: PATIENT, serviceId: svc, doctorId: doctor, source: 'chat' });
  const offers = offersFor(db, biz, svc, doctor);
  const s = stub();

  const out = await waitlist.deliver(db, offers, { fetchImpl: s.fetchImpl });
  assert.strictEqual(out[0].sent.ok, true);
  const body = JSON.parse(s.calls[0].init.body);
  assert.equal(body.type, 'text');
  assert.match(body.text.body, /موعد فاضي/);
});
