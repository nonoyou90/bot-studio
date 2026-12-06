'use strict';
// What a clinic has connected to the outside world, and nothing else.
//
// One row per (clinic, kind, provider). The secret column holds an encrypted
// blob: OAuth tokens for a calendar, the SMTP password for mail. It is decrypted
// only by the code that is about to call the provider, and it is never part of
// the object a page or a log receives.

const crypto = require('./crypto');

const KINDS = ['calendar', 'email'];

function empty(kind, provider) {
  return { kind, provider, status: 'off', account: null, meta: {}, last_error: null, last_checked_at: null };
}

function metaOf(row) {
  try {
    return JSON.parse((row && row.meta) || '{}') || {};
  } catch (err) {
    return {};
  }
}

// What a page is allowed to see: state, account, settings, the last error. No
// secret, ever, and no ciphertext either.
function view(row, kind, provider) {
  if (!row) return empty(kind, provider);
  return {
    kind: row.kind,
    provider: row.provider,
    status: row.status,
    account: row.account,
    meta: metaOf(row),
    last_error: row.last_error,
    last_checked_at: row.last_checked_at,
    updated_at: row.updated_at,
  };
}

function row(db, businessId, kind, provider) {
  return db.prepare('SELECT * FROM integrations WHERE business_id = ? AND kind = ? AND provider = ?')
    .get(Number(businessId), String(kind), String(provider)) || null;
}

// The row the provider code needs: same as view(), plus the decrypted secret.
function connectable(db, businessId, kind, provider) {
  const found = row(db, businessId, kind, provider);
  if (!found) return null;
  const out = view(found, kind, provider);
  out.id = found.id;
  out.business_id = found.business_id;
  try {
    out.secret = found.secret ? JSON.parse(crypto.decrypt(found.secret)) : {};
  } catch (err) {
    out.secret = {};
    out.status = 'error';
    out.last_error = 'المفتاح المشفّر ما ينفتح على هذا الجهاز. أعد ربط الحساب.';
  }
  return out;
}

// The connected provider for a kind, if there is exactly one.
function active(db, businessId, kind) {
  const found = db.prepare(
    "SELECT * FROM integrations WHERE business_id = ? AND kind = ? AND status = 'connected' ORDER BY id LIMIT 1"
  ).get(Number(businessId), String(kind)) || null;
  return found ? connectable(db, businessId, kind, found.provider) : null;
}

// The row for a kind that is meant to be in use, whether or not its last attempt
// worked. A failed test must not make the integration disappear: a clinic whose
// SMTP is down for an hour should still have its sender tried again, and its
// screen should say "failing", not "not configured".
function current(db, businessId, kind) {
  const found = db.prepare(
    `SELECT * FROM integrations
      WHERE business_id = ? AND kind = ? AND status IN ('connected', 'error')
      ORDER BY CASE status WHEN 'connected' THEN 0 ELSE 1 END, id LIMIT 1`
  ).get(Number(businessId), String(kind)) || null;
  return found ? connectable(db, businessId, kind, found.provider) : null;
}

function save(db, businessId, kind, provider, fields) {
  const f = fields || {};
  const secret = f.secret == null ? null : crypto.encrypt(JSON.stringify(f.secret));
  const meta = f.meta == null ? null : JSON.stringify(f.meta);
  const existing = row(db, businessId, kind, provider);
  if (existing) {
    db.prepare(
      `UPDATE integrations
          SET status = COALESCE(?, status), account = COALESCE(?, account),
              secret = COALESCE(?, secret), meta = COALESCE(?, meta),
              last_error = ?, last_checked_at = COALESCE(?, last_checked_at),
              updated_at = datetime('now')
        WHERE id = ?`
    ).run(f.status == null ? null : String(f.status), f.account == null ? null : String(f.account),
      secret, meta, f.last_error == null ? null : String(f.last_error).slice(0, 300),
      f.last_checked_at == null ? null : String(f.last_checked_at), existing.id);
    return view(row(db, businessId, kind, provider), kind, provider);
  }
  db.prepare(
    `INSERT INTO integrations (business_id, kind, provider, status, account, secret, meta, last_error, last_checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(Number(businessId), String(kind), String(provider), String(f.status || 'off'),
    f.account == null ? null : String(f.account), secret, meta,
    f.last_error == null ? null : String(f.last_error).slice(0, 300),
    f.last_checked_at == null ? null : String(f.last_checked_at));
  return view(row(db, businessId, kind, provider), kind, provider);
}

function setStatus(db, businessId, kind, provider, status, error) {
  db.prepare(
    `UPDATE integrations SET status = ?, last_error = ?, last_checked_at = datetime('now'), updated_at = datetime('now')
      WHERE business_id = ? AND kind = ? AND provider = ?`
  ).run(String(status), error == null ? null : String(error).slice(0, 300), Number(businessId), String(kind), String(provider));
}

// Disconnecting removes the secret with the row: nothing to leak afterwards.
function remove(db, businessId, kind, provider) {
  db.prepare('DELETE FROM integrations WHERE business_id = ? AND kind = ? AND provider = ?')
    .run(Number(businessId), String(kind), String(provider));
}

function list(db, businessId) {
  return db.prepare('SELECT * FROM integrations WHERE business_id = ? ORDER BY kind, provider')
    .all(Number(businessId)).map((r) => view(r, r.kind, r.provider));
}

module.exports = { KINDS, view, empty, row, connectable, active, current, save, setStatus, remove, list };
