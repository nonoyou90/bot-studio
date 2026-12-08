'use strict';
// Keys for the public API. A key is shown once, when it is made, and only its
// hash is kept: the database never holds something that can be replayed.
//
// A key belongs to one clinic and nothing else. Every call it makes is scoped
// to that clinic's own rows, so a key from one clinic cannot read another's
// patients even if someone pastes it into the wrong place.

const crypto = require('crypto');

const PREFIX = 'bsk_';

function hash(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function make(db, businessId, name) {
  const label = String(name || '').trim() || 'مفتاح';
  const secret = PREFIX + crypto.randomBytes(24).toString('hex');
  const info = db.prepare(
    'INSERT INTO api_keys (business_id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, datetime(\'now\'))'
  ).run(Number(businessId), label.slice(0, 60), secret.slice(0, 12), hash(secret));
  return { id: Number(info.lastInsertRowid), name: label, key: secret, prefix: secret.slice(0, 12) };
}

function list(db, businessId) {
  return db.prepare(
    `SELECT id, name, prefix, created_at, last_used_at, revoked_at
       FROM api_keys WHERE business_id = ? ORDER BY (revoked_at IS NOT NULL), id DESC`
  ).all(Number(businessId));
}

function revoke(db, businessId, id) {
  const info = db.prepare(
    'UPDATE api_keys SET revoked_at = datetime(\'now\') WHERE id = ? AND business_id = ? AND revoked_at IS NULL'
  ).run(Number(id), Number(businessId));
  return { ok: info.changes > 0 };
}

// A request with a key: who it is, and which clinic it may read.
function verify(db, rawKey) {
  const key = String(rawKey || '').trim();
  if (!key || key.indexOf(PREFIX) !== 0) return null;
  const row = db.prepare(
    `SELECT k.id, k.business_id, k.name, k.revoked_at, b.name AS business_name, b.timezone, b.currency
       FROM api_keys k JOIN businesses b ON b.id = k.business_id
      WHERE k.key_hash = ?`
  ).get(hash(key));
  if (!row || row.revoked_at) return null;
  db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
  return { keyId: row.id, businessId: row.business_id, keyName: row.name, businessName: row.business_name, timezone: row.timezone, currency: row.currency };
}

function bearer(req) {
  const header = String((req.headers && req.headers.authorization) || '');
  const hit = /^Bearer\s+(.+)$/i.exec(header.trim());
  return hit ? hit[1].trim() : '';
}

module.exports = { PREFIX, make, list, revoke, verify, bearer };
