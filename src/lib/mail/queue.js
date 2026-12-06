'use strict';
// Mail that has to go out later.
//
// A reminder is a promise about a time that has not come yet, so it cannot live
// in a setTimeout: that promise dies with the process. Every queued message is a
// row with a due_at, and the sweep sends whatever is due and still queued. A
// booking made today therefore gets its reminder tomorrow even if the process was
// down all night: the row waits, and the first sweep after boot catches up.

const mail = require('./index');

const MAX_ATTEMPTS = 3;

function schedule(db, businessId, kind, dedupeKey, recipient, payload, dueAt) {
  db.prepare(
    `INSERT OR IGNORE INTO mail_queue (business_id, kind, dedupe_key, recipient, payload, due_at, state)
     VALUES (?, ?, ?, ?, ?, ?, 'queued')`
  ).run(businessId == null ? null : Number(businessId), String(kind), String(dedupeKey),
    String(recipient || ''), JSON.stringify(payload || {}), String(dueAt));
  return db.prepare('SELECT * FROM mail_queue WHERE dedupe_key = ?').get(String(dedupeKey)) || null;
}

// The booking changed or went away: so does its reminder.
function cancel(db, dedupeKey) {
  const info = db.prepare("DELETE FROM mail_queue WHERE dedupe_key = ? AND state = 'queued'").run(String(dedupeKey));
  return info.changes > 0;
}

function due(db, nowIso) {
  return db.prepare("SELECT * FROM mail_queue WHERE state = 'queued' AND due_at <= ? ORDER BY due_at LIMIT 50")
    .all(String(nowIso));
}

function markSent(db, id) {
  db.prepare("UPDATE mail_queue SET state = 'sent', sent_at = datetime('now'), attempts = attempts + 1 WHERE id = ?")
    .run(Number(id));
}

function markFailed(db, id, error) {
  const row = db.prepare('SELECT attempts FROM mail_queue WHERE id = ?').get(Number(id));
  const attempts = Number((row && row.attempts) || 0) + 1;
  const state = attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
  db.prepare('UPDATE mail_queue SET attempts = ?, last_error = ?, state = ? WHERE id = ?')
    .run(attempts, String(error || 'unknown').slice(0, 500), state, Number(id));
  return state;
}

async function sweep(db, opts) {
  const o = opts || {};
  const now = o.now || new Date().toISOString();
  const rows = due(db, now);
  const out = { picked: rows.length, sent: 0, failed: 0, skipped: 0 };
  for (const r of rows) {
    let payload = {};
    try {
      payload = JSON.parse(r.payload || '{}');
    } catch (err) {
      payload = {};
    }
    // The clinic is read at send time, not at queue time: a name or an address
    // changed this morning must not go out stale tomorrow.
    if (!payload.business) {
      const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(r.business_id));
      if (biz) payload.business = { name: biz.name, address: biz.address, city: biz.city, phone: biz.phone };
    }
    let result;
    try {
      result = await mail.send(db, r.business_id, r.kind, r.recipient, payload);
    } catch (err) {
      result = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    if (result && result.ok) {
      markSent(db, r.id);
      out.sent += 1;
    } else if (result && result.error === 'no_sender') {
      // Nothing is configured, and nothing will be until someone connects it.
      // Leave the row queued so it goes out once a sender exists, but do not
      // burn attempts on it.
      out.skipped += 1;
    } else {
      markFailed(db, r.id, (result && result.error) || 'unknown');
      out.failed += 1;
    }
  }
  return out;
}

// Runs on boot and then on a timer. The boot run is the catch-up.
function start(db, opts) {
  const o = opts || {};
  const intervalMs = Number(o.intervalMs || 60000);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await sweep(db, o.now ? { now: o.now() } : {});
    } catch (err) {
      if (o.onError) o.onError(err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  const first = Promise.resolve().then(tick);
  return { timer, first, stop: () => clearInterval(timer), tick };
}

function pending(db, businessId) {
  return db.prepare("SELECT * FROM mail_queue WHERE business_id = ? AND state = 'queued' ORDER BY due_at")
    .all(Number(businessId));
}

module.exports = { schedule, cancel, due, sweep, start, pending, markSent, markFailed, MAX_ATTEMPTS };
