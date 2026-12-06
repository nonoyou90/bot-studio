'use strict';
// The same delivery can arrive more than once. Kapso retries a webhook it does
// not see answered within 10 seconds (10s, then 40s, three attempts), and Meta
// has its own retry behaviour. A repeat must never answer the customer a second
// time, so every inbound message is remembered under two keys and skipped the
// second time it shows up:
//   - Kapso's X-Idempotency-Key, when the delivery carries one, scoped to the
//     message so a batch of messages under one key still processes every one;
//   - a fingerprint of the message itself (number id + message id + timestamp),
//     which still catches a retry that arrives with a fresh delivery id.
// Receipts get a fingerprint too, so a repeated "delivered" does not write the
// same event line twice.

const crypto = require('crypto');

function hash(...parts) {
  return crypto.createHash('sha256')
    .update(parts.map((p) => String(p == null ? '' : p)).join('|'))
    .digest('hex')
    .slice(0, 40);
}

function keysForMessage(message, idempotencyKey) {
  const keys = [];
  const id = String((message && message.messageId) || '').trim();
  if (!id) return keys;
  const idem = String(idempotencyKey || '').trim();
  if (idem) keys.push('idem:' + hash(idem, id));
  keys.push('fp:' + hash('message', message.phoneNumberId, id, message.timestamp));
  return keys;
}

function keyForStatus(status) {
  const id = String((status && status.messageId) || '').trim();
  if (!id) return '';
  return 'fp:' + hash('status', status.phoneNumberId, id, status.status);
}

// The first key that was already recorded, or null when this is all new.
function firstSeen(db, keys) {
  if (!keys || !keys.length) return null;
  const marks = keys.map(() => '?').join(',');
  return db.prepare(
    'SELECT key, kind, created_at FROM webhook_seen WHERE key IN (' + marks + ') ORDER BY id LIMIT 1'
  ).get(...keys) || null;
}

function remember(db, businessId, keys, kind, detail) {
  if (!keys || !keys.length) return;
  const insert = db.prepare('INSERT OR IGNORE INTO webhook_seen (business_id, key, kind, detail) VALUES (?, ?, ?, ?)');
  for (const key of keys) insert.run(businessId || null, key, kind, String(detail || '').slice(0, 200));
  // A duplicate matters for seconds, not for months.
  db.prepare("DELETE FROM webhook_seen WHERE created_at < datetime('now', '-3 days')").run();
}

module.exports = { keysForMessage, keyForStatus, firstSeen, remember, hash };
