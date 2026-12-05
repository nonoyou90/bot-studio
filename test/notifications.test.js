'use strict';
// Notifications: the event creates a row, the read state moves, the deep link
// points at the thing it is about, and the rules that block a send (preference,
// opt-in, quiet hours, the daily digest) are enforced here, not in the screen.

const test = require('node:test');
const assert = require('node:assert');
const net = require('net');

const { open } = require('../src/db');
const notifications = require('../src/lib/notifications');
const mailer = require('../src/lib/mailer');
const pages = require('../src/lib/botpages');
const { createBooking, cancelBooking } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);

function addClinic(db, name, serial, phone) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(name, serial.toLowerCase(), 'الرياض', phone, phone, TZ, 'SAR', serial, 'سارة').lastInsertRowid;
  const serviceId = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctorId = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)')
    .run(id, 'د. نورة العتيبي').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctorId, wd, '09:00', '12:00');
  const staffId = db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(id, 'الاستقبال', phone).lastInsertRowid;
  // A send needs an address that proved itself, so these fixtures start with
  // the clinic's own number and inbox already verified.
  const prove = db.prepare("INSERT INTO contact_targets (business_id, staff_id, channel, address, state, verified_at) VALUES (?, ?, ?, ?, 'verified', datetime('now'))");
  prove.run(id, staffId, 'whatsapp', phone);
  prove.run(id, staffId, 'email', 'owner@clinic.com');
  return { id, serviceId, doctorId, serial, phone, staffId };
}

function fixture() {
  const db = open(':memory:');
  const a = addClinic(db, 'عيادة الابتسامة', 'BS-100001', '0112345678');
  const b = addClinic(db, 'عيادة لمسة', 'BS-100002', '0122345678');
  return { db, a, b };
}

function fakeTransport() {
  const calls = [];
  return {
    calls,
    whatsapp(db, businessId, phone, text) { calls.push({ channel: 'whatsapp', phone, text }); return { ok: true }; },
    email(to, subject, text) { calls.push({ channel: 'email', to, subject, text }); return { ok: true }; },
  };
}

const at = (iso) => new Date(iso);
const RIYADH_NOON = at('2026-12-05T09:00:00Z');
const RIYADH_LATE = at('2026-12-05T20:30:00Z');

test('an event creates one notification with its patient and service', () => {
  const { db, a, b } = fixture();
  const out = notifications.emit(db, a.id, {
    kind: 'handoff',
    title: 'مريض يحتاج تدخل',
    body: 'نورة تسأل عن التقويم',
    entityType: 'session',
    entityId: 'sess-1',
    href: '/inbox/c/sess-1',
    patientName: 'نورة',
    serviceName: 'تنظيف الأسنان',
  }, { now: RIYADH_NOON });
  assert.equal(out.ok, true);
  const rows = notifications.list(db, a.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'handoff');
  assert.equal(rows[0].patient_name, 'نورة');
  assert.equal(rows[0].service_name, 'تنظيف الأسنان');
  assert.equal(rows[0].day, '2026-12-05');
  assert.equal(rows[0].at_local, '12:00');
  assert.equal(notifications.unread(db, a.id), 1);
  assert.equal(notifications.list(db, b.id).length, 0);
  assert.equal(notifications.unread(db, b.id), 0);
});

test('read state moves one row and then the whole feed', () => {
  const { db, a } = fixture();
  const first = notifications.emit(db, a.id, { kind: 'booking', title: 'حجز جديد' }, { now: RIYADH_NOON });
  notifications.emit(db, a.id, { kind: 'cancellation', title: 'إلغاء' }, { now: RIYADH_NOON });
  assert.equal(notifications.unread(db, a.id), 2);

  const marked = notifications.markRead(db, a.id, first.notification.id, 'سارة');
  assert.ok(marked.read_at);
  assert.equal(marked.read_by, 'سارة');
  assert.equal(notifications.unread(db, a.id), 1);

  assert.equal(notifications.markAllRead(db, a.id, 'سارة'), 1);
  assert.equal(notifications.unread(db, a.id), 0);
  assert.equal(notifications.markAllRead(db, a.id, 'سارة'), 0);
});

test('the deep link keeps the clinic it belongs to', () => {
  const { db, a } = fixture();
  const out = notifications.emit(db, a.id, {
    kind: 'handoff', title: 'يحتاج تدخل', href: '/inbox/c/sess-9', entityType: 'session', entityId: 'sess-9',
  }, { now: RIYADH_NOON });
  assert.equal(out.notification.href, '/inbox/c/sess-9');
  assert.equal(pages.link(out.notification.href, { isAdmin: true, businessId: a.id }), '/inbox/c/sess-9?clinic=' + a.id);
  assert.equal(pages.link(out.notification.href, { isAdmin: false, businessId: a.id }), '/inbox/c/sess-9');
});

test('a channel the clinic turned off is blocked before it leaves', () => {
  const { db, a } = fixture();
  notifications.saveSettings(db, a.id, {
    notify_phone: '0550000000', whatsapp_optin: '1',
    notify_email: 'owner@clinic.com', email_optin: '1', daily_cap: '10',
  });
  notifications.savePrefs(db, a.id, {
    inapp_handoff: '1', whatsapp_handoff: '0', email_handoff: '0',
  });
  const transport = fakeTransport();
  const out = notifications.emit(db, a.id, { kind: 'handoff', title: 'يحتاج تدخل' }, { now: RIYADH_NOON, transport });
  assert.equal(transport.calls.length, 0);
  assert.deepEqual(out.sent.map((row) => row.status + ':' + row.reason), ['blocked:pref_off', 'blocked:pref_off']);

  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1', email_handoff: '0' });
  const second = notifications.emit(db, a.id, { kind: 'handoff', title: 'يحتاج تدخل' }, { now: RIYADH_NOON, transport });
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].channel, 'whatsapp');
  assert.equal(second.sent[0].status, 'sent');
  const log = db.prepare('SELECT * FROM notification_log WHERE business_id = ? ORDER BY id').all(a.id);
  assert.equal(log.filter((row) => row.status === 'sent').length, 1);
  // whatsapp and email only: the device channel has its own column in the table
  assert.equal(log.filter((row) => row.reason === 'pref_off' && row.channel !== 'push').length, 3);
});

test('without an opt-in, the channel stays blocked even when the event wants it', () => {
  const { db, a } = fixture();
  notifications.saveSettings(db, a.id, { notify_phone: '0550000000', whatsapp_optin: '', daily_cap: '10' });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const transport = fakeTransport();
  const out = notifications.emit(db, a.id, { kind: 'handoff', title: 'يحتاج تدخل' }, { now: RIYADH_NOON, transport });
  assert.equal(transport.calls.length, 0);
  assert.equal(out.sent[0].status, 'blocked');
  assert.equal(out.sent[0].reason, 'no_optin');
});

test('quiet hours block the send at the sender, not in the screen', () => {
  const { db, a } = fixture();
  notifications.saveSettings(db, a.id, {
    notify_phone: '0550000000', whatsapp_optin: '1', quiet_from: '22:00', quiet_to: '07:00', daily_cap: '10',
  });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const transport = fakeTransport();

  const late = notifications.emit(db, a.id, { kind: 'handoff', title: 'يحتاج تدخل' }, { now: RIYADH_LATE, transport });
  assert.equal(transport.calls.length, 0);
  assert.equal(late.sent[0].reason, 'quiet_hours');
  assert.equal(notifications.list(db, a.id).length, 1);

  const noon = notifications.emit(db, a.id, { kind: 'handoff', title: 'يحتاج تدخل' }, { now: RIYADH_NOON, transport });
  assert.equal(transport.calls.length, 1);
  assert.equal(noon.sent[0].status, 'sent');
});

test('the digest goes out once a day, and holds the individual messages', () => {
  const { db, a } = fixture();
  notifications.saveSettings(db, a.id, {
    notify_phone: '0550000000', whatsapp_optin: '1', digest_hour: '09', daily_cap: '10',
  });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const transport = fakeTransport();

  const single = notifications.emit(db, a.id, { kind: 'handoff', title: 'يحتاج تدخل' }, { now: RIYADH_NOON, transport });
  assert.equal(single.sent[0].reason, 'digest_mode');
  assert.equal(transport.calls.length, 0);

  const first = notifications.maybeDigest(db, a.id, { now: RIYADH_NOON, transport });
  assert.equal(first.ok, true);
  assert.equal(first.count, 1);
  assert.equal(transport.calls.length, 1);
  assert.match(transport.calls[0].text, /ملخص إشعارات اليوم/);

  const again = notifications.maybeDigest(db, a.id, { now: RIYADH_NOON, transport });
  assert.equal(again.reason, 'already_sent');
  assert.equal(transport.calls.length, 1);

  const other = fixture();
  notifications.saveSettings(other.db, other.a.id, { notify_phone: '0550000000', whatsapp_optin: '1', digest_hour: '20', daily_cap: '10' });
  notifications.savePrefs(other.db, other.a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const early = notifications.maybeDigest(other.db, other.a.id, { now: RIYADH_NOON, transport: fakeTransport() });
  assert.equal(early.reason, 'not_yet');
});

test('the same event twice is one notification', () => {
  const { db, a } = fixture();
  const one = notifications.emit(db, a.id, { kind: 'booking', title: 'حجز جديد' }, { now: RIYADH_NOON, dedupeKey: 'booking:7' });
  const two = notifications.emit(db, a.id, { kind: 'booking', title: 'حجز جديد' }, { now: RIYADH_NOON, dedupeKey: 'booking:7' });
  assert.equal(one.ok, true);
  assert.equal(two.duplicate, true);
  assert.equal(notifications.list(db, a.id).length, 1);
});

test('a confirmed booking and a cancellation each raise their own notification', () => {
  const { db, a } = fixture();
  const created = createBooking(db, {
    businessId: a.id, doctorId: a.doctorId, serviceId: a.serviceId,
    patientName: 'نورة', patientPhone: '0551234567', date: tomorrow, time: '09:00', source: 'chat',
  });
  assert.equal(created.ok, true);
  let rows = notifications.list(db, a.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'booking');
  assert.equal(rows[0].href, '/customers/' + created.customer.id);
  assert.match(rows[0].body, /نورة/);

  const cancelled = cancelBooking(db, created.booking.id, a.id, { noWaitlist: true });
  assert.equal(cancelled.ok, true);
  rows = notifications.list(db, a.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, 'cancellation');
  assert.equal(rows[0].href, '/waitlist');
});

test('the daily cap stops the outbound mail instead of flooding it', () => {
  const { db, a } = fixture();
  notifications.saveSettings(db, a.id, { notify_phone: '0550000000', whatsapp_optin: '1', daily_cap: '1' });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const transport = fakeTransport();
  const one = notifications.emit(db, a.id, { kind: 'handoff', title: 'أول' }, { now: RIYADH_NOON, transport });
  const two = notifications.emit(db, a.id, { kind: 'handoff', title: 'ثاني' }, { now: RIYADH_NOON, transport });
  assert.equal(one.sent[0].status, 'sent');
  assert.equal(two.sent[0].reason, 'daily_cap');
  assert.equal(transport.calls.length, 1);
});

test('the mailer speaks SMTP, and says so plainly when it is not configured', async () => {
  const plain = await mailer.send({ to: 'a@b.co', subject: 'x', text: 'y' }, { env: {} });
  assert.equal(plain.ok, false);
  assert.equal(plain.error, 'not_configured');

  const seen = [];
  const server = net.createServer((socket) => {
    socket.write('220 test.local ESMTP\r\n');
    let inData = false;
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') { inData = false; socket.write('250 queued\r\n'); }
          else seen.push(line);
          continue;
        }
        if (/^EHLO/i.test(line)) socket.write('250-test.local\r\n250 OK\r\n');
        else if (/^MAIL FROM/i.test(line)) socket.write('250 OK\r\n');
        else if (/^RCPT TO/i.test(line)) socket.write('250 OK\r\n');
        else if (/^DATA/i.test(line)) { inData = true; socket.write('354 go ahead\r\n'); }
        else if (/^QUIT/i.test(line)) { socket.write('221 bye\r\n'); socket.end(); }
      }
    });
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const sent = await mailer.send({ to: 'owner@clinic.com', subject: 'إشعار', text: 'حجز جديد عندك' }, {
    env: { MAIL_HOST: '127.0.0.1', MAIL_PORT: String(port), MAIL_FROM: 'clinic@test.local', MAIL_TIMEOUT_MS: 3000 },
  });
  await new Promise((resolve) => server.close(resolve));
  assert.equal(sent.ok, true);
  const joined = seen.join('\n');
  assert.match(joined, /To: <owner@clinic\.com>/);
  const encoded = joined.split('\n').pop();
  assert.equal(Buffer.from(encoded, 'base64').toString('utf8').trim(), 'حجز جديد عندك');
});
