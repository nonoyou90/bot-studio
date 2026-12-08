'use strict';
// Outgoing webhooks: the clinic's other systems hear about a booking the moment
// it happens, without polling the API.
//
// Two rules make this safe to switch on:
//   1. Every body is signed with the hook's own secret, so the receiver can tell
//      a real call from anything else that found its URL. The signature covers
//      the timestamp too, so a captured body cannot be replayed later.
//   2. A delivery never blocks or breaks the booking. The attempt is logged with
//      its result, and a failing endpoint is the endpoint's problem.

const crypto = require('crypto');
const http = require('http');
const https = require('https');

const EVENTS = ['booking.created', 'booking.cancelled'];

function sign(secret, timestamp, body) {
  return 'sha256=' + crypto.createHmac('sha256', String(secret)).update(timestamp + '.' + body).digest('hex');
}

function list(db, businessId) {
  return db.prepare(
    `SELECT w.id, w.url, w.events, w.active, w.created_at,
            (SELECT status_code FROM webhook_deliveries d WHERE d.webhook_id = w.id ORDER BY d.id DESC LIMIT 1) AS last_status,
            (SELECT created_at FROM webhook_deliveries d WHERE d.webhook_id = w.id ORDER BY d.id DESC LIMIT 1) AS last_at
       FROM webhooks w WHERE w.business_id = ? ORDER BY w.id DESC`
  ).all(Number(businessId));
}

function add(db, businessId, input) {
  const raw = String((input && input.url) || '').trim();
  let url;
  try { url = new URL(raw); } catch (err) { return { ok: false, error: 'bad_url' }; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'bad_url' };
  const picked = (Array.isArray(input.events) ? input.events : [input.events])
    .filter((e) => EVENTS.indexOf(e) !== -1);
  const events = picked.length ? picked.join(',') : EVENTS.join(',');
  const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');
  const info = db.prepare(
    "INSERT INTO webhooks (business_id, url, secret, events, active, created_at) VALUES (?, ?, ?, ?, 1, datetime('now'))"
  ).run(Number(businessId), url.toString(), secret, events);
  return { ok: true, id: Number(info.lastInsertRowid), secret };
}

function remove(db, businessId, id) {
  const info = db.prepare('DELETE FROM webhooks WHERE id = ? AND business_id = ?').run(Number(id), Number(businessId));
  return { ok: info.changes > 0 };
}

function setActive(db, businessId, id, active) {
  db.prepare('UPDATE webhooks SET active = ? WHERE id = ? AND business_id = ?').run(active ? 1 : 0, Number(id), Number(businessId));
}

function record(db, hookId, event, status, error, ms) {
  db.prepare('INSERT INTO webhook_deliveries (webhook_id, event, status_code, error, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))')
    .run(Number(hookId), event, status || null, error || null, ms || null);
  db.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ? AND id NOT IN (SELECT id FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 50)')
    .run(Number(hookId), Number(hookId));
}

function post(url, body, headers, timeoutMs) {
  return new Promise((resolve) => {
    let parsed;
    try { parsed = new URL(url); } catch (err) { resolve({ ok: false, error: 'bad_url' }); return; }
    const lib = parsed.protocol === 'https:' ? https : http;
    const started = Date.now();
    const req = lib.request({
      method: 'POST', hostname: parsed.hostname, port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'BotStudio-Webhooks/1' }, headers),
      timeout: timeoutMs,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, ms: Date.now() - started }));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => resolve({ ok: false, error: err.message || 'error', ms: Date.now() - started }));
    req.write(body);
    req.end();
  });
}

// Deliver one event to every active hook of this clinic that asked for it.
// Resolves when the attempts are over, so a test (or a retry) can wait.
function emit(db, businessId, event, payload) {
  let hooks = [];
  try {
    hooks = db.prepare('SELECT id, url, secret, events FROM webhooks WHERE business_id = ? AND active = 1').all(Number(businessId))
      .filter((h) => String(h.events || '').split(',').map((e) => e.trim()).indexOf(event) !== -1);
  } catch (err) {
    return Promise.resolve([]);
  }
  if (!hooks.length) return Promise.resolve([]);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ event, at: new Date().toISOString(), data: payload || {} });
  return Promise.all(hooks.map(async (hook) => {
    const headers = {
      'X-BotStudio-Event': event,
      'X-BotStudio-Timestamp': timestamp,
      'X-BotStudio-Signature': sign(hook.secret, timestamp, body),
    };
    const out = await post(hook.url, body, headers, 6000);
    try { record(db, hook.id, event, out.status, out.error, out.ms); } catch (err) { /* a log that fails must not fail the booking */ }
    return { hookId: hook.id, ok: Boolean(out.ok), status: out.status, error: out.error };
  }));
}

// Fire and forget: the caller is a booking that has already been saved.
function announce(db, businessId, event, payload) {
  try {
    const job = emit(db, businessId, event, payload);
    if (job && job.catch) job.catch(() => {});
  } catch (err) { /* nothing about a webhook may undo a booking */ }
}

// The two events a booking raises, in the shape the receiver gets them.
function announceBooking(db, businessId, booking, service, doctor, held) {
  announce(db, businessId, 'booking.created', {
    id: booking.id, start_at: booking.start_at, end_at: booking.end_at, status: booking.status,
    patient_name: booking.patient_name, patient_phone: booking.patient_phone,
    service: service ? service.name : null, doctor: doctor ? doctor.name : null,
    source: booking.source, held: Boolean(held),
  });
}

function announceCancelled(db, businessId, row) {
  announce(db, businessId, 'booking.cancelled', {
    id: row.id, start_at: row.start_at, end_at: row.end_at, status: 'cancelled',
    patient_name: row.patient_name, patient_phone: row.patient_phone,
  });
}

module.exports = { EVENTS, sign, list, add, remove, setActive, emit, announce, announceBooking, announceCancelled };
