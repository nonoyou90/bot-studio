'use strict';
// Two-step for a staff account, mostly the owner's.
//
// The rules this file holds itself to:
// - nobody is locked out: enrolment is offered, never forced, and ten recovery
//   codes are handed over once at the moment it is turned on;
// - a recovery code works once and is struck off the list;
// - turning it off needs the password (checked by the caller) and a current code,
//   so a stolen session cannot switch it off;
// - the TOTP secret and the recovery codes are the same class of secret as the
//   channel tokens: the secret goes through the same encrypted store, and the
//   codes are stored only as hashes.

const crypto = require('crypto');
const box = require('./crypto');
const totp = require('./totp');

const COLUMNS = [
  ['mfa_secret_cipher', 'TEXT'],
  ['mfa_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['mfa_last_step', 'INTEGER'],
  ['mfa_recovery', 'TEXT'],
  ['mfa_enrolled_at', 'TEXT'],
];

function ensure(db) {
  const have = new Set(db.prepare('PRAGMA table_info(staff_contacts)').all().map((c) => c.name));
  for (const [name, type] of COLUMNS) {
    if (have.has(name)) continue;
    db.prepare('ALTER TABLE staff_contacts ADD COLUMN ' + name + ' ' + type).run();
  }
}

function row(db, staffId) {
  ensure(db);
  return db.prepare('SELECT * FROM staff_contacts WHERE id = ?').get(Number(staffId)) || null;
}

function status(db, staffId) {
  const r = row(db, staffId);
  if (!r) return { enrolled: false, pending: false, enrolledAt: null, recoveryLeft: 0 };
  return {
    enrolled: Boolean(r.mfa_enabled),
    pending: Boolean(r.mfa_secret_cipher) && !r.mfa_enabled,
    enrolledAt: r.mfa_enrolled_at || null,
    recoveryLeft: recoveryHashes(r).length,
  };
}

function recoveryHashes(r) {
  if (!r || !r.mfa_recovery) return [];
  try {
    const list = JSON.parse(r.mfa_recovery);
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch (err) {
    return [];
  }
}

// Step one: a secret, shown once, in the form an authenticator app can scan and
// in the form a person can type. Nothing is enabled until a code comes back.
function begin(db, staffId, accountLabel) {
  ensure(db);
  const r = row(db, staffId);
  if (!r) return null;
  const secret = totp.secret();
  db.prepare('UPDATE staff_contacts SET mfa_secret_cipher = ?, mfa_enabled = 0, mfa_last_step = NULL WHERE id = ?')
    .run(box.encrypt(secret), Number(staffId));
  return { secret, uri: totp.otpauthUri(secret, accountLabel || ('staff-' + staffId)) };
}

function secretOf(r) {
  if (!r || !r.mfa_secret_cipher) return null;
  try {
    return box.decrypt(r.mfa_secret_cipher);
  } catch (err) {
    return null;
  }
}

// Step two: the code proves the app has the secret. Only then is it on, and the
// recovery codes are returned in plain text exactly once.
function confirm(db, staffId, code, count) {
  const r = row(db, staffId);
  if (!r) return { ok: false, reason: 'no_staff' };
  const secret = secretOf(r);
  if (!secret) return { ok: false, reason: 'no_secret' };
  const check = totp.verify(secret, code, Date.now(), r.mfa_last_step);
  if (!check.ok) return { ok: false, reason: 'bad_code' };
  const codes = totp.recoveryCodes(Number(count) || 10);
  db.prepare("UPDATE staff_contacts SET mfa_enabled = 1, mfa_last_step = ?, mfa_recovery = ?, mfa_enrolled_at = datetime('now') WHERE id = ?")
    .run(check.step, JSON.stringify(codes.map((c) => totp.hashRecovery(c))), Number(staffId));
  return { ok: true, recoveryCodes: codes };
}

// A sign-in step: a current code, or a recovery code that is struck off as it is
// used. Either way the same call, so the login screen has one question to ask.
function verify(db, staffId, given) {
  const r = row(db, staffId);
  if (!r || !r.mfa_enabled) return { ok: false, reason: 'not_enrolled' };
  const secret = secretOf(r);
  if (secret) {
    const check = totp.verify(secret, given, Date.now(), r.mfa_last_step);
    if (check.ok) {
      db.prepare('UPDATE staff_contacts SET mfa_last_step = ? WHERE id = ?').run(check.step, Number(staffId));
      return { ok: true, kind: 'totp' };
    }
  }
  const hashes = recoveryHashes(r);
  const wanted = totp.hashRecovery(given);
  const idx = hashes.indexOf(wanted);
  if (idx >= 0) {
    const left = hashes.slice(0, idx).concat(hashes.slice(idx + 1));
    db.prepare('UPDATE staff_contacts SET mfa_recovery = ? WHERE id = ?').run(JSON.stringify(left), Number(staffId));
    return { ok: true, kind: 'recovery', recoveryLeft: left.length };
  }
  return { ok: false, reason: 'bad_code' };
}

// Turning it off is a deliberate act by someone holding the password and a live
// code. The caller checks the password; this checks the code.
function disable(db, staffId, code) {
  const r = row(db, staffId);
  if (!r || !r.mfa_enabled) return { ok: false, reason: 'not_enrolled' };
  const check = verify(db, staffId, code);
  if (!check.ok) return { ok: false, reason: check.reason };
  db.prepare('UPDATE staff_contacts SET mfa_enabled = 0, mfa_secret_cipher = NULL, mfa_recovery = NULL, mfa_last_step = NULL, mfa_enrolled_at = NULL WHERE id = ?')
    .run(Number(staffId));
  return { ok: true };
}

// Ten fresh codes, for someone who has lost the paper. Only from an enrolled,
// signed-in session that has just passed a code check, and only once: the old
// list is replaced, not added to.
function regenerateRecovery(db, staffId, count) {
  const r = row(db, staffId);
  if (!r || !r.mfa_enabled) return { ok: false, reason: 'not_enrolled' };
  const codes = totp.recoveryCodes(Number(count) || 10);
  db.prepare('UPDATE staff_contacts SET mfa_recovery = ? WHERE id = ?')
    .run(JSON.stringify(codes.map((c) => totp.hashRecovery(c))), Number(staffId));
  return { ok: true, recoveryCodes: codes };
}

module.exports = { ensure, status, begin, confirm, verify, disable, regenerateRecovery, COLUMNS };
