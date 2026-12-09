'use strict';
// A phone number or an email typed into a staff record is a claim. This file
// turns a claim into a proof: a 6-digit code, sent on the channel it belongs
// to, checked against a hash, and only then is the target allowed to receive
// anything. No provider configured means no proof and no fake send.

const crypto = require('crypto');
const providers = require('./providers');

const CODE_LENGTH = 6;
const TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const COOLDOWN_SECONDS = 60;

// A code that was never actually delivered (no provider) still has to reach the
// person building this, and only in development. It lives in memory, not in the
// database, so it dies with the process.
const devCodes = new Map();

const CHANNEL_LABEL = { whatsapp: 'واتساب', sms: 'رسائل SMS', email: 'إيميل' };
const STATE_LABEL = { unverified: 'غير مؤكد', pending: 'بانتظار الكود', verified: 'مؤكد' };

function clean(channel, address) {
  const text = String(address == null ? '' : address).trim();
  if (!text) return '';
  if (channel === 'email') {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text.toLowerCase().slice(0, 120) : '';
  }
  const digits = text.replace(/[^\d+]/g, '');
  const bare = digits.replace(/^\+/, '');
  return bare.length >= 8 ? bare.slice(0, 20) : '';
}

function mask(address) {
  const text = String(address || '');
  if (!text) return '';
  if (text.includes('@')) {
    const [name, domain] = text.split('@');
    return name.slice(0, 2) + '•••@' + domain;
  }
  return '•••• ' + text.slice(-4);
}

function hash(salt, code) {
  return crypto.createHash('sha256').update(String(salt) + ':' + String(code)).digest('hex');
}

function newCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(CODE_LENGTH, '0');
}

function iso(now) {
  return new Date(now == null ? Date.now() : now).toISOString();
}

function secondsSince(value, now) {
  const then = new Date(value).getTime();
  if (!Number.isFinite(then)) return Infinity;
  return (new Date(now == null ? Date.now() : now).getTime() - then) / 1000;
}

/* ---------------- targets ---------------- */

function targetRow(db, businessId, targetId) {
  return db.prepare('SELECT * FROM contact_targets WHERE id = ? AND business_id = ?').get(Number(targetId), businessId) || null;
}

function target(db, businessId, staffId, channel) {
  if (staffId == null) return null;
  return db.prepare('SELECT * FROM contact_targets WHERE business_id = ? AND staff_id = ? AND channel = ?')
    .get(businessId, Number(staffId), String(channel)) || null;
}

// The only thing a send may use: a target whose code came back.
function verifiedTarget(db, businessId, staffId, channel) {
  const row = target(db, businessId, staffId, channel);
  return row && row.state === 'verified' ? row : null;
}

function targetsOf(db, businessId, staffId) {
  const rows = db.prepare('SELECT * FROM contact_targets WHERE business_id = ? AND staff_id = ? ORDER BY channel')
    .all(businessId, Number(staffId));
  const map = {};
  for (const row of rows) map[row.channel] = row;
  return map;
}

// Writing an address clears any proof the old one had: the code went to the
// number that used to be there.
function setAddress(db, businessId, staffId, channel, address, options) {
  const opts = options || {};
  const cleanAddress = clean(channel, address);
  const existing = target(db, businessId, staffId, channel);
  if (!cleanAddress) {
    if (existing) {
      db.prepare('DELETE FROM contact_otps WHERE target_id = ?').run(existing.id);
      db.prepare('DELETE FROM contact_targets WHERE id = ?').run(existing.id);
    }
    return { ok: true, removed: true };
  }
  if (existing && existing.address === cleanAddress) return { ok: true, unchanged: true, target: existing };
  if (existing) {
    db.prepare("UPDATE contact_targets SET address = ?, state = 'unverified', verified_at = NULL, updated_at = ? WHERE id = ?")
      .run(cleanAddress, iso(opts.now), existing.id);
    db.prepare('DELETE FROM contact_otps WHERE target_id = ?').run(existing.id);
    return { ok: true, target: targetRow(db, businessId, existing.id) };
  }
  const info = db.prepare('INSERT INTO contact_targets (business_id, staff_id, channel, address, state, updated_at) VALUES (?, ?, ?, ?, \'unverified\', ?)')
    .run(businessId, Number(staffId), String(channel), cleanAddress, iso(opts.now));
  return { ok: true, target: targetRow(db, businessId, info.lastInsertRowid) };
}

// Staff records carry a phone already; it becomes a target the first time the
// clinic opens the verification screen, unverified like anything typed.
function ensureDefaults(db, businessId) {
  const rows = db.prepare('SELECT id, phone FROM staff_contacts WHERE business_id = ? ORDER BY id').all(businessId);
  for (const row of rows) {
    if (!row.phone) continue;
    if (target(db, businessId, row.id, 'whatsapp')) continue;
    setAddress(db, businessId, row.id, 'whatsapp', row.phone);
  }
}

function revoke(db, businessId, targetId) {
  const row = targetRow(db, businessId, targetId);
  if (!row) return { ok: false, error: 'no_target' };
  db.prepare("UPDATE contact_targets SET state = 'unverified', verified_at = NULL, updated_at = ? WHERE id = ?").run(iso(), row.id);
  db.prepare('DELETE FROM contact_otps WHERE target_id = ?').run(row.id);
  return { ok: true, target: targetRow(db, businessId, row.id) };
}

/* ---------------- the code ---------------- */

function latestOtp(db, targetId) {
  return db.prepare('SELECT * FROM contact_otps WHERE target_id = ? ORDER BY id DESC LIMIT 1').get(Number(targetId)) || null;
}

function devKey(businessId, targetId) {
  return String(businessId) + ':' + String(targetId);
}

function lastDevCode(businessId, targetId) {
  const hit = devCodes.get(devKey(businessId, targetId));
  return hit ? hit.code : null;
}

function cooldownLeft(db, targetId, now) {
  const row = latestOtp(db, targetId);
  if (!row) return 0;
  const left = COOLDOWN_SECONDS - secondsSince(row.created_at, now);
  return left > 0 ? Math.ceil(left) : 0;
}

// Issues a code and tries to deliver it. Delivery failing never marks the
// target verified; it leaves a pending code the clinic can see.
async function send(db, businessId, targetId, options) {
  const opts = options || {};
  const now = opts.now == null ? Date.now() : opts.now;
  const row = targetRow(db, businessId, targetId);
  if (!row) return { ok: false, error: 'no_target' };
  const wait = cooldownLeft(db, row.id, now);
  if (wait > 0) return { ok: false, error: 'cooldown', wait };

  const code = newCode();
  const salt = crypto.randomBytes(16).toString('hex');
  const expires = new Date(new Date(now).getTime() + TTL_MINUTES * 60000).toISOString();
  // A new code retires every earlier one for this target.
  db.prepare("UPDATE contact_otps SET used_at = ? WHERE target_id = ? AND used_at IS NULL").run(iso(now), row.id);
  const info = db.prepare(
    'INSERT INTO contact_otps (business_id, target_id, channel, address, salt, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(businessId, row.id, row.channel, row.address, salt, hash(salt, code), expires, iso(now));
  db.prepare("UPDATE contact_targets SET state = 'pending', updated_at = ? WHERE id = ?").run(iso(now), row.id);

  const text = 'كود التحقق لمنصة العيادة: ' + code + '\nصالح ' + TTL_MINUTES + ' دقائق. لا تعطه لأحد.';
  const sendOptions = row.channel === 'whatsapp' ? { kind: 'auth', code } : {};
  const sender = opts.sender || ((channel, address, body) => providers.send(db, businessId, channel, address, body, sendOptions));
  let result;
  try {
    result = await sender(row.channel, row.address, text);
  } catch (err) {
    result = { ok: false, error: String((err && err.message) || 'send_failed') };
  }

  const skipped = Boolean(result && result.skipped);
  const ok = Boolean(result && result.ok);
  logAttempt(db, businessId, row, ok ? 'sent' : (skipped ? 'skipped' : 'failed'), ok ? null : String((result && result.reason) || (result && result.error) || 'send_failed'));

  // Development only: the code reaches the person building this, clearly
  // labelled, because there is no provider to carry it.
  let dev = null;
  if (!ok && providers.dev()) {
    dev = code;
    devCodes.set(devKey(businessId, row.id), { code, at: iso(now) });
    // The code itself is never logged, not even in development: a six-digit code
    // is not something a scrubber can tell apart from a count, and a log line
    // outlives the minute the code was valid for. The dev screen shows it.
  }

  return {
    ok: true, delivered: ok, dev, wait: 0, otpId: info.lastInsertRowid,
    target: targetRow(db, businessId, row.id),
    reason: ok ? null : String((result && result.reason) || (result && result.error) || 'send_failed'),
  };
}

function logAttempt(db, businessId, row, status, reason) {
  try {
    db.prepare(
      "INSERT INTO notification_log (business_id, notification_id, channel, status, reason, detail, day) VALUES (?, NULL, ?, ?, ?, ?, date('now'))"
    ).run(businessId, row.channel, status, reason ? String(reason).slice(0, 60) : null, mask(row.address));
  } catch (err) {
    // The log is evidence, not the send itself; a log failure must not hide the result.
  }
}

function check(db, businessId, targetId, code, options) {
  const opts = options || {};
  const now = opts.now == null ? Date.now() : opts.now;
  const row = targetRow(db, businessId, targetId);
  if (!row) return { ok: false, error: 'no_target' };
  const otp = latestOtp(db, row.id);
  if (!otp || otp.used_at) return { ok: false, error: 'no_code' };
  if (new Date(otp.expires_at).getTime() <= new Date(now).getTime()) {
    db.prepare('UPDATE contact_otps SET used_at = ? WHERE id = ?').run(iso(now), otp.id);
    db.prepare("UPDATE contact_targets SET state = 'unverified', updated_at = ? WHERE id = ?").run(iso(now), row.id);
    return { ok: false, error: 'expired' };
  }
  if (Number(otp.attempts) >= MAX_ATTEMPTS) return { ok: false, error: 'too_many' };
  const typed = String(code || '').replace(/\D/g, '');
  if (!typed || hash(otp.salt, typed) !== otp.code_hash) {
    db.prepare('UPDATE contact_otps SET attempts = attempts + 1 WHERE id = ?').run(otp.id);
    const left = MAX_ATTEMPTS - (Number(otp.attempts) + 1);
    return { ok: false, error: left > 0 ? 'wrong' : 'too_many', left: Math.max(0, left) };
  }
  db.prepare('UPDATE contact_otps SET used_at = ? WHERE id = ?').run(iso(now), otp.id);
  db.prepare("UPDATE contact_targets SET state = 'verified', verified_at = ?, updated_at = ? WHERE id = ?").run(iso(now), iso(now), row.id);
  devCodes.delete(devKey(businessId, row.id));
  return { ok: true, target: targetRow(db, businessId, row.id) };
}

/* ---------------- the screen's view ---------------- */

function summary(db, businessId) {
  const rows = db.prepare('SELECT * FROM contact_targets WHERE business_id = ?').all(businessId);
  const out = { verified: 0, pending: 0, unverified: 0, total: rows.length };
  for (const row of rows) out[row.state] = (out[row.state] || 0) + 1;
  return out;
}

function label(reason) {
  return {
    cooldown: 'انتظر قبل ما تطلب كود جديد',
    expired: 'انتهى الكود، اطلب واحد جديد',
    wrong: 'الكود غلط',
    too_many: 'محاولات كثيرة، اطلب كود جديد',
    no_code: 'ما فيه كود مطلوب لهذا الرقم',
    no_target: 'الرقم غير مسجل',
  }[reason] || 'ما ضبط';
}

module.exports = {
  CODE_LENGTH, TTL_MINUTES, MAX_ATTEMPTS, COOLDOWN_SECONDS,
  CHANNEL_LABEL, STATE_LABEL,
  clean, mask, label,
  target, targetRow, verifiedTarget, targetsOf, setAddress, ensureDefaults, revoke,
  send, check, summary, cooldownLeft, lastDevCode, latestOtp,
};
