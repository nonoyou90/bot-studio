'use strict';
// Notifications v2: the device channel, assignment and escalation, mutes,
// self-suppression, and the link that opens the conversation itself.

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

const { open } = require('../src/db');
const notifications = require('../src/lib/notifications');
const push = require('../src/lib/push');

const TZ = 'Asia/Riyadh';

function addClinic(db, name, serial, phone) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(name, serial.toLowerCase(), 'الرياض', phone, phone, TZ, 'SAR', serial, 'سارة').lastInsertRowid;
  const staffId = db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(id, 'الاستقبال', phone).lastInsertRowid;
  prove(db, id, staffId, 'whatsapp', phone);
  prove(db, id, staffId, 'email', 'owner@clinic.com');
  return { id, serial, phone, staffId };
}

// A send only leaves on an address that proved itself; the fixtures start there.
function prove(db, businessId, staffId, channel, address) {
  return db.prepare("INSERT INTO contact_targets (business_id, staff_id, channel, address, state, verified_at) VALUES (?, ?, ?, ?, 'verified', datetime('now'))")
    .run(businessId, staffId, channel, address).lastInsertRowid;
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

function addStaff(db, businessId, name, phone) {
  const staffId = db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(businessId, name, phone).lastInsertRowid;
  if (phone) prove(db, businessId, staffId, 'whatsapp', phone);
  return staffId;
}

let sessionCounter = 0;
function addSession(db, businessId, name) {
  sessionCounter += 1;
  const id = 'cs_test_' + sessionCounter;
  db.prepare('INSERT INTO chat_sessions (id, business_id, customer_name, customer_phone) VALUES (?, ?, ?, ?)')
    .run(id, businessId, name, '0551110000');
  return id;
}

function subscribeDevice(db, businessId, staffId, endpoint) {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const sub = {
    endpoint,
    keys: {
      p256dh: ua.getPublicKey().toString('base64url'),
      auth: crypto.randomBytes(16).toString('base64url'),
    },
  };
  push.save(db, businessId, staffId, sub, 'test device');
  return { sub, ua };
}

// A device's push service, standing in for FCM.
function stubPushService() {
  const seen = [];
  const real = global.fetch;
  global.fetch = async (url, options) => {
    seen.push({ url, headers: options.headers, body: options.body });
    return { ok: true, status: 201, text: async () => '' };
  };
  return {
    seen,
    restore() { global.fetch = real; },
  };
}

const handoff = (sessionId, extra) => Object.assign({
  kind: 'handoff',
  title: 'مريض يحتاج تدخل',
  body: 'سارة تسأل عن التبييض',
  entityType: 'session',
  entityId: sessionId,
  sessionId,
  href: '/inbox/c/' + sessionId,
}, extra || {});

/* ---------------- 1. push ---------------- */

test('a device subscription is stored once, then removed when it unsubscribes', () => {
  const { db, a } = fixture();
  const { sub } = subscribeDevice(db, a.id, null, 'https://fcm.googleapis.com/fcm/send/device-one');

  assert.equal(push.devices(db, a.id).length, 1);
  // subscribing again from the same device updates the row, it does not stack
  push.save(db, a.id, null, sub, 'test device again');
  assert.equal(push.devices(db, a.id).length, 1);

  const out = push.remove(db, sub.endpoint);
  assert.equal(out.removed, 1);
  assert.equal(push.devices(db, a.id).length, 0);
});

test('a broken subscription is refused instead of stored', () => {
  const { db, a } = fixture();
  const bad = push.save(db, a.id, null, { endpoint: 'http://insecure', keys: { p256dh: 'x', auth: 'y' } });
  assert.equal(bad.ok, false);
  assert.equal(push.devices(db, a.id).length, 0);
});

test('the VAPID keys are minted on first boot and then reused', () => {
  const { db } = fixture();
  const first = push.keys(db);
  const second = push.keys(db);
  assert.equal(first.publicKey, second.publicKey);
  assert.equal(Buffer.from(first.publicKey, 'base64url').length, 65);
  assert.match(first.privateKey, /BEGIN PRIVATE KEY/);
  // the pair really is a pair: a token signed with it verifies with the public key
  const token = push.vapidToken('https://fcm.googleapis.com/fcm/send/abc', first, Date.now());
  const [head, body, signature] = token.split('.');
  assert.equal(JSON.parse(Buffer.from(head, 'base64url').toString()).alg, 'ES256');
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(claims.exp > Date.now() / 1000);
  const publicKey = crypto.createPublicKey(crypto.createPublicKey(first.privateKey).export({ type: 'spki', format: 'pem' }));
  const ok = crypto.verify('sha256', Buffer.from(head + '.' + body), { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'));
  assert.equal(ok, true);
});

test('the payload is encrypted to the device and only the device can read it', () => {
  const { db, a } = fixture();
  const { sub, ua } = subscribeDevice(db, a.id, null, 'https://fcm.googleapis.com/fcm/send/device-two');
  const payload = JSON.stringify({ title: 'مريض يحتاج تدخل', url: 'https://clinic.example.com/inbox/c/3' });
  const body = push.encrypt(payload, sub.keys.p256dh, sub.keys.auth);
  assert.ok(body.length > 21 + 65);
  assert.equal(push.decrypt(body, ua, sub.keys.p256dh, sub.keys.auth), payload);
  // a different device key cannot open it
  const other = crypto.createECDH('prime256v1');
  other.generateKeys();
  assert.throws(() => push.decrypt(body, other, sub.keys.p256dh, sub.keys.auth));
});

test('an event reaches the device with a deep link, and the send is logged', async () => {
  const { db, a } = fixture();
  const { sub, ua } = subscribeDevice(db, a.id, null, 'https://fcm.googleapis.com/fcm/send/device-three');
  notifications.saveSettings(db, a.id, { base_url: 'https://clinic.example.com' });
  const session = addSession(db, a.id, 'سارة القرني');
  const service = stubPushService();
  try {
    const out = notifications.emit(db, a.id, handoff(session), { transport: fakeTransport() });
    const logged = await out.push;
    assert.ok(logged, 'a push log row came back');
    assert.equal(logged.channel, 'push');
    assert.equal(logged.status, 'sent');

    assert.equal(service.seen.length, 1);
    assert.match(String(service.seen[0].headers.Authorization), /^vapid t=.+, k=.+$/);
    assert.equal(service.seen[0].headers['Content-Encoding'], 'aes128gcm');
    const plain = JSON.parse(push.decrypt(service.seen[0].body, ua, sub.keys.p256dh, sub.keys.auth));
    assert.equal(plain.title, 'مريض يحتاج تدخل');
    assert.equal(plain.url, 'https://clinic.example.com/inbox/c/' + session);
  } finally {
    service.restore();
  }
});

test('a device the push service says is gone is dropped', async () => {
  const { db, a } = fixture();
  subscribeDevice(db, a.id, null, 'https://fcm.googleapis.com/fcm/send/device-gone');
  const real = global.fetch;
  global.fetch = async () => ({ ok: false, status: 410, text: async () => 'gone' });
  try {
    const out = await push.send(db, a.id, null, { title: 'x', url: '/notifications' });
    assert.equal(out.ok, false);
    assert.equal(out.results[0].error, 'gone');
    assert.equal(push.devices(db, a.id).length, 0);
  } finally {
    global.fetch = real;
  }
});

/* ---------------- 2. assignment and escalation ---------------- */

test('a handoff escalates at five minutes and not a minute before', () => {
  const { db, a } = fixture();
  const t = fakeTransport();
  notifications.saveSettings(db, a.id, { whatsapp_optin: '1', notify_phone: '0500000000' });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const session = addSession(db, a.id, 'نورة');
  notifications.emit(db, a.id, handoff(session), { transport: t });

  const early = notifications.escalate(db, a.id, { now: new Date(Date.now() + 2 * 60000), transport: t });
  assert.equal(early.escalated.length, 0);

  const late = notifications.escalate(db, a.id, { now: new Date(Date.now() + 6 * 60000), transport: t });
  assert.equal(late.escalated.length, 1);

  const row = db.prepare('SELECT * FROM notifications WHERE session_id = ?').get(session);
  assert.ok(row.escalated_at);
  const record = db.prepare('SELECT * FROM notification_escalations WHERE notification_id = ?').get(row.id);
  assert.equal(record.to_name, 'الاستقبال'); // the clinic's own number is the owner
  assert.equal(record.status, 'sent');
  assert.equal(record.reason, 'no_ack_5m');
  // the owner heard it on their own number
  assert.ok(t.calls.some((call) => call.channel === 'whatsapp' && call.phone === '0112345678'));
});

test('an acknowledged handoff does not escalate', () => {
  const { db, a } = fixture();
  const t = fakeTransport();
  const session = addSession(db, a.id, 'سعد');
  const out = notifications.emit(db, a.id, handoff(session), { transport: t });
  notifications.markRead(db, a.id, out.notification.id, 'الاستقبال');
  const later = notifications.escalate(db, a.id, { now: new Date(Date.now() + 30 * 60000), transport: t });
  assert.equal(later.escalated.length, 0);
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(out.notification.id);
  assert.ok(row.ack_at, 'reading it acknowledges it');
});

test('a notification goes to the staff member who owns the conversation', () => {
  const { db, a } = fixture();
  const nora = addStaff(db, a.id, 'نورة', '0501111111');
  const sara = addStaff(db, a.id, 'سارة', '0502222222');
  const session = addSession(db, a.id, 'لمى');
  notifications.assign(db, a.id, session, nora);

  const out = notifications.emit(db, a.id, handoff(session), { transport: fakeTransport() });
  assert.equal(out.notification.assignee_staff_id, nora);
  assert.equal(out.notification.assignee_name, 'نورة');

  // only the owner of the conversation counts it as theirs
  assert.equal(notifications.unread(db, a.id, { staffId: nora }), 1);
  assert.equal(notifications.unread(db, a.id, { staffId: sara }), 0);
});

/* ---------------- 3. mute ---------------- */

test('a muted conversation sends nothing, and the event still shows in the panel', () => {
  const { db, a } = fixture();
  const t = fakeTransport();
  notifications.saveSettings(db, a.id, { whatsapp_optin: '1', notify_phone: '0500000000' });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const session = addSession(db, a.id, 'منى');

  const first = notifications.emit(db, a.id, handoff(session), { transport: t });
  assert.equal(first.sent.filter((row) => row.status === 'sent').length, 1);
  const before = t.calls.length;

  notifications.mute(db, a.id, session, null, 'hour', 'الاستقبال');
  const muted = notifications.emit(db, a.id, handoff(session, { title: 'مريض يحتاج تدخل (2)' }), { transport: t });
  assert.equal(muted.notification.muted, 1);
  assert.equal(t.calls.length, before, 'nothing left the building');
  assert.ok(muted.sent.some((row) => row.reason === 'muted'));

  const rows = notifications.list(db, a.id);
  assert.ok(rows.some((row) => row.id === muted.notification.id), 'the event is still in the panel');
});

test('unmuting brings the notifications back', () => {
  const { db, a } = fixture();
  const t = fakeTransport();
  notifications.saveSettings(db, a.id, { whatsapp_optin: '1', notify_phone: '0500000000' });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const session = addSession(db, a.id, 'ريم');

  notifications.mute(db, a.id, session, null, 'hour', 'الاستقبال');
  assert.equal(notifications.isMuted(db, a.id, session, null).muted, true);
  const blocked = notifications.emit(db, a.id, handoff(session), { transport: t });
  assert.equal(blocked.notification.muted, 1);

  notifications.unmute(db, a.id, session, null);
  assert.equal(notifications.isMuted(db, a.id, session, null).muted, false);
  const open = notifications.emit(db, a.id, handoff(session, { title: 'بعد فك الكتم' }), { transport: t });
  assert.equal(open.notification.muted, 0);
  assert.equal(t.calls.filter((call) => call.text.includes('بعد فك الكتم')).length, 1);
});

test('a mute that runs out stops suppressing on its own', () => {
  const { db, a } = fixture();
  const session = addSession(db, a.id, 'نوف');
  notifications.mute(db, a.id, session, null, 'hour', 'الاستقبال', new Date(Date.now() - 2 * 3600 * 1000));
  // that mute was set two hours ago for one hour, so it is over
  assert.equal(notifications.isMuted(db, a.id, session, null).muted, false);
});

/* ---------------- 4. no self notifications ---------------- */

test('the staff member who acted is not notified about their own action', () => {
  const { db, a } = fixture();
  const nora = addStaff(db, a.id, 'نورة', '0501111111');
  const session = addSession(db, a.id, 'سعد');
  notifications.assign(db, a.id, session, nora);

  const out = notifications.emit(db, a.id, handoff(session), { transport: fakeTransport(), actorStaffId: nora });
  assert.equal(out.skipped, 'self');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE business_id = ?').get(a.id).c, 0);
});

test('an action on a shared conversation is hidden from the person who did it', () => {
  const { db, a } = fixture();
  const nora = addStaff(db, a.id, 'نورة', '0501111111');
  const session = addSession(db, a.id, 'عبدالله'); // nobody owns it: the whole clinic hears
  const out = notifications.emit(db, a.id, {
    kind: 'cancellation', title: 'إلغاء موعد', sessionId: session, href: '/waitlist',
  }, { transport: fakeTransport(), actorStaffId: nora });

  assert.equal(out.ok, true);
  assert.equal(notifications.unread(db, a.id, { staffId: nora }), 0, 'she cancelled it, she does not need telling');
  assert.equal(notifications.unread(db, a.id, { staffId: 999 }), 1, 'the rest of the clinic still sees it');
});

/* ---------------- 5. the link inside the message ---------------- */

test('the WhatsApp message carries a link to the conversation itself', () => {
  const { db, a } = fixture();
  const t = fakeTransport();
  notifications.saveSettings(db, a.id, { whatsapp_optin: '1', notify_phone: '0500000000', base_url: 'https://clinic.example.com/' });
  notifications.savePrefs(db, a.id, { inapp_handoff: '1', whatsapp_handoff: '1' });
  const session = addSession(db, a.id, 'خالد');

  notifications.emit(db, a.id, handoff(session), { transport: t });
  const sent = t.calls.find((call) => call.channel === 'whatsapp');
  assert.ok(sent, 'a whatsapp message went out');
  assert.ok(sent.text.includes('https://clinic.example.com/inbox/c/' + session), sent.text);
  assert.ok(sent.text.includes('افتح المحادثة'));
});

test('a notification with no page of its own still links somewhere real', () => {
  const { db, a } = fixture();
  const st = notifications.settings(db, a.id);
  const link = notifications.linkFor(st, { href: '/waitlist' });
  assert.match(link, /^http:\/\/localhost:3000\/waitlist$/);
  assert.equal(notifications.linkLabel('/waitlist'), 'افتح قائمة الانتظار');
  assert.equal(notifications.linkFor(st, { href: null }), null);
});
