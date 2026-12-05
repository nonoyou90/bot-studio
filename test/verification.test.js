'use strict';
// A number or an inbox is a claim until a code comes back from it. These tests
// hold the proof to its rules: the code expires, attempts run out, a resend
// waits, a new code kills the old one, an unproven address receives nothing,
// and a missing provider is recorded as skipped instead of pretended.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const verify = require('../src/lib/verify');
const providers = require('../src/lib/providers');
const notifications = require('../src/lib/notifications');

const TZ = 'Asia/Riyadh';
const T0 = Date.parse('2026-12-05T09:00:00Z');
const MINUTE = 60000;

function clinic() {
  const db = open(':memory:');
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('عيادة الابتسامة', 'bs-1', 'الرياض', '0112345678', '0112345678', TZ, 'SAR', 'BS-100001', 'سارة').lastInsertRowid;
  const staffId = db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)')
    .run(id, 'أم عبدالله', '0112345678', 'owner').lastInsertRowid;
  return { db, id, staffId };
}

function recorder() {
  const calls = [];
  const sender = (channel, address, text) => {
    calls.push({ channel, address, text });
    return { ok: true };
  };
  return { calls, sender };
}

function codeFrom(text) {
  const match = String(text).match(/(\d{6})/);
  return match ? match[1] : null;
}

function wrongCode(real) {
  return real === '000000' ? '111111' : '000000';
}

function targetFor(db, id, staffId, channel, address) {
  return verify.setAddress(db, id, staffId, channel, address).target;
}

test('a code is six digits, stored hashed, and dies after ten minutes', async () => {
  const { db, id, staffId } = clinic();
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  const rec = recorder();
  const out = await verify.send(db, id, t.id, { now: T0, sender: rec.sender });
  assert.equal(out.ok, true);
  assert.equal(out.delivered, true);
  const code = codeFrom(rec.calls[0].text);
  assert.match(code, /^\d{6}$/);
  assert.equal(rec.calls[0].channel, 'whatsapp');
  assert.equal(rec.calls[0].address, '0550000000');

  const stored = db.prepare('SELECT * FROM contact_otps WHERE target_id = ?').get(t.id);
  assert.ok(stored.code_hash && stored.code_hash.length === 64);
  assert.ok(!String(stored.code_hash).includes(code));
  assert.ok(!String(stored.salt).includes(code));

  const late = verify.check(db, id, t.id, code, { now: T0 + 11 * MINUTE });
  assert.equal(late.ok, false);
  assert.equal(late.error, 'expired');
  assert.equal(verify.target(db, id, staffId, 'whatsapp').state, 'unverified');

  // Inside the window the same code still works.
  const second = await verify.send(db, id, t.id, { now: T0 + 61 * 1000, sender: rec.sender });
  assert.equal(second.ok, true);
  const fresh = codeFrom(rec.calls[1].text);
  const ok = verify.check(db, id, t.id, fresh, { now: T0 + 61 * 1000 + 9 * MINUTE });
  assert.equal(ok.ok, true);
  assert.equal(ok.target.state, 'verified');
  assert.ok(ok.target.verified_at);
});

test('five wrong attempts close the code, and the right one after them does not count', async () => {
  const { db, id, staffId } = clinic();
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  const rec = recorder();
  await verify.send(db, id, t.id, { now: T0, sender: rec.sender });
  const code = codeFrom(rec.calls[0].text);

  for (let i = 0; i < 5; i++) {
    const out = verify.check(db, id, t.id, wrongCode(code), { now: T0 + i * 1000 });
    assert.equal(out.ok, false);
    assert.equal(out.error, i === 4 ? 'too_many' : 'wrong');
  }
  const blocked = verify.check(db, id, t.id, code, { now: T0 + 6000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'too_many');
  assert.equal(verify.target(db, id, staffId, 'whatsapp').state, 'pending');
});

test('a resend waits a minute, and the new code retires the old one', async () => {
  const { db, id, staffId } = clinic();
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  const rec = recorder();
  await verify.send(db, id, t.id, { now: T0, sender: rec.sender });
  const first = codeFrom(rec.calls[0].text);

  const early = await verify.send(db, id, t.id, { now: T0 + 30 * 1000, sender: rec.sender });
  assert.equal(early.ok, false);
  assert.equal(early.error, 'cooldown');
  assert.ok(early.wait > 0 && early.wait <= 60);
  assert.equal(rec.calls.length, 1);

  const later = await verify.send(db, id, t.id, { now: T0 + 61 * 1000, sender: rec.sender });
  assert.equal(later.ok, true);
  const second = codeFrom(rec.calls[1].text);

  const stale = verify.check(db, id, t.id, first, { now: T0 + 65 * 1000 });
  assert.equal(stale.ok, false);
  const fresh = verify.check(db, id, t.id, second, { now: T0 + 65 * 1000 });
  assert.equal(fresh.ok, true);
});

test('a new address starts unproven again, and revoking takes the proof away', async () => {
  const { db, id, staffId } = clinic();
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  const rec = recorder();
  await verify.send(db, id, t.id, { now: T0, sender: rec.sender });
  assert.equal(verify.check(db, id, t.id, codeFrom(rec.calls[0].text), { now: T0 }).ok, true);
  assert.equal(verify.target(db, id, staffId, 'whatsapp').state, 'verified');

  // Same address written again keeps its proof.
  const same = verify.setAddress(db, id, staffId, 'whatsapp', '0550000000');
  assert.equal(same.unchanged, true);
  assert.equal(verify.target(db, id, staffId, 'whatsapp').state, 'verified');

  // A different address does not.
  const moved = verify.setAddress(db, id, staffId, 'whatsapp', '0559999999');
  assert.equal(moved.target.state, 'unverified');
  assert.equal(moved.target.verified_at, null);
  assert.equal(verify.verifiedTarget(db, id, staffId, 'whatsapp'), null);

  verify.revoke(db, id, moved.target.id);
  assert.equal(verify.target(db, id, staffId, 'whatsapp').state, 'unverified');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM contact_otps WHERE target_id = ?').get(moved.target.id).c, 0);
});

test('an unproven number receives nothing, and the log says why', () => {
  const { db, id } = clinic();
  notifications.saveSettings(db, id, {
    notify_phone: '0550000000', whatsapp_optin: '1', notify_email: 'owner@clinic.com', email_optin: '1', daily_cap: '10',
  });
  notifications.savePrefs(db, id, { inapp_booking: '1', whatsapp_booking: '1', email_booking: '1', push_booking: '0' });

  const calls = [];
  const transport = {
    whatsapp(db2, businessId, phone, text) { calls.push({ channel: 'whatsapp', phone, text }); return { ok: true }; },
    email(to, subject, text) { calls.push({ channel: 'email', to, subject, text }); return { ok: true }; },
  };
  const out = notifications.emit(db, id, {
    kind: 'booking', title: 'حجز جديد', body: 'نورة حجزت تنظيف الأسنان', patientName: 'نورة',
  }, { now: new Date(T0), transport });

  assert.equal(calls.length, 0);
  assert.deepEqual(out.sent.map((row) => row.status + ':' + row.reason),
    ['skipped:unverified_target', 'skipped:unverified_target']);
  // The event itself is still there for the people inside the platform.
  assert.equal(out.notification.inapp, 1);
  assert.equal(notifications.unread(db, id) >= 1, true);
});

test('with a proven number the same event goes out', () => {
  const { db, id, staffId } = clinic();
  notifications.saveSettings(db, id, { whatsapp_optin: '1', email_optin: '1', daily_cap: '10' });
  notifications.savePrefs(db, id, { inapp_booking: '1', whatsapp_booking: '1', email_booking: '0', push_booking: '0' });
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  const rec = recorder();
  // Prove it the way the app does: a code goes out, the code comes back.
  return verify.send(db, id, t.id, { now: T0, sender: rec.sender }).then((sent) => {
    assert.equal(verify.check(db, id, t.id, codeFrom(rec.calls[0].text), { now: T0 }).ok, true);
    const calls = [];
    const transport = {
      whatsapp(db2, businessId, phone, text) { calls.push({ channel: 'whatsapp', phone, text }); return { ok: true }; },
      email(to, subject, text) { calls.push({ channel: 'email', to, subject, text }); return { ok: true }; },
    };
    const out = notifications.emit(db, id, { kind: 'booking', title: 'حجز جديد' }, { now: new Date(T0), transport });
    assert.equal(out.sent[0].status, 'sent');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].phone, '0550000000');
  });
});

test('no provider means a skipped row, never a fake send', async () => {
  const { db, id, staffId } = clinic();
  notifications.saveSettings(db, id, { whatsapp_optin: '1', daily_cap: '10' });
  notifications.savePrefs(db, id, { inapp_booking: '1', whatsapp_booking: '1', email_booking: '0', push_booking: '0' });
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  // Verified by a code that a real provider carried, so only the provider is missing here.
  const rec = recorder();
  await verify.send(db, id, t.id, { now: T0, sender: rec.sender });
  verify.check(db, id, t.id, codeFrom(rec.calls[0].text), { now: T0 });

  const out = notifications.emit(db, id, { kind: 'booking', title: 'حجز جديد' }, { now: new Date(T0 + MINUTE) });
  assert.equal(out.sent[0].status, 'skipped');
  assert.equal(out.sent[0].reason, 'provider_not_configured');

  const row = db.prepare("SELECT * FROM notification_log WHERE business_id = ? AND channel = 'whatsapp' ORDER BY id DESC LIMIT 1").get(id);
  assert.equal(row.status, 'skipped');
  assert.equal(row.reason, 'provider_not_configured');
});

test('the code itself records a skipped attempt and still proves the number in development', async () => {
  const { db, id, staffId } = clinic();
  const t = targetFor(db, id, staffId, 'whatsapp', '0550000000');
  assert.equal(providers.state(db, id).whatsapp.live, false);
  const out = await verify.send(db, id, t.id, { now: T0 });
  assert.equal(out.ok, true);
  assert.equal(out.delivered, false);
  assert.equal(out.reason, 'provider_not_configured');
  assert.match(String(out.dev), /^\d{6}$/);
  assert.equal(verify.lastDevCode(id, t.id), out.dev);

  const row = db.prepare("SELECT * FROM notification_log WHERE business_id = ? AND status = 'skipped' ORDER BY id DESC LIMIT 1").get(id);
  assert.equal(row.reason, 'provider_not_configured');
  assert.ok(!String(row.detail).includes(out.dev));

  // The dev code is the real code, so it proves the number.
  const checked = verify.check(db, id, t.id, out.dev, { now: T0 + 2000 });
  assert.equal(checked.ok, true);
  assert.equal(verify.target(db, id, staffId, 'whatsapp').state, 'verified');
  assert.equal(verify.lastDevCode(id, t.id), null);
});

test('each channel reports what it is missing, and only the configured ones are live', () => {
  const { db, id } = clinic();
  const state = providers.state(db, id);
  assert.equal(state.email.live, false);
  assert.equal(state.email.reason, 'needs_smtp');
  assert.equal(state.sms.live, false);
  assert.equal(state.sms.reason, 'needs_provider');
  assert.equal(state.whatsapp.live, false);
  assert.equal(state.whatsapp.reason, 'needs_meta');
  assert.equal(state.push.live, false);
  assert.equal(state.push.reason, 'no_devices');
  for (const key of ['email', 'sms', 'whatsapp', 'push']) {
    assert.ok(state[key].missing, key + ' names what is missing');
  }
  assert.equal(providers.reasonLabel('needs_smtp'), 'يحتاج إعداد SMTP');
});

test('staff records seed an unproven target, never a verified one', () => {
  const { db, id, staffId } = clinic();
  verify.ensureDefaults(db, id);
  const row = verify.target(db, id, staffId, 'whatsapp');
  assert.ok(row);
  assert.equal(row.address, '0112345678');
  assert.equal(row.state, 'unverified');
  const sum = verify.summary(db, id);
  assert.equal(sum.verified, 0);
  assert.equal(sum.unverified, 1);
});
