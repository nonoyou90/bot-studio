'use strict';
// What each patient number agreed to, and where it can be shown from.
//
// The audit's question is one a clinic gets asked months later: "show me he said
// yes". An opt-out list cannot answer it, because it only records the people who
// said no; everyone else is silence, and silence is not consent. So this records
// the yes as well: what was agreed, when, where it was given (which channel, which
// conversation, which message) and what it covers.
//
// The rows are append-only. A later change adds a row, it does not edit one, so
// the history reads as a history: granted in March, withdrawn in June, granted
// again in July, each with its own evidence.
//
// A number with no row is missing, and it is reported as missing. Nothing here
// treats silence as a yes.

const optout = require('./optout');

const GRANTED = 'granted';
const WITHDRAWN = 'withdrawn';
const MISSING = 'missing';

// What the agreement covers. A service message is the reply to something the
// patient asked for; marketing is a campaign. A booking gives the first, not the
// second.
const SCOPE = { service: 'service', marketing: 'marketing', both: 'both' };

function ensure(db) {
  db.prepare(`CREATE TABLE IF NOT EXISTS consents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL,
    phone_key TEXT NOT NULL,
    state TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'service',
    source TEXT NOT NULL,
    channel TEXT,
    conversation_id TEXT,
    message_id TEXT,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    note TEXT
  )`).run();
  db.prepare('CREATE INDEX IF NOT EXISTS ix_consents_phone ON consents(business_id, phone_key, id)').run();
}

function add(db, row) {
  const r = row || {};
  const k = optout.key(r.phone);
  if (!k) return null;
  const state = r.state === WITHDRAWN ? WITHDRAWN : GRANTED;
  ensure(db);
  const info = db.prepare(`INSERT INTO consents
    (business_id, phone_key, state, scope, source, channel, conversation_id, message_id, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    Number(r.businessId), k, state,
    Object.prototype.hasOwnProperty.call(SCOPE, r.scope) ? r.scope : SCOPE.service,
    String(r.source || 'unknown').slice(0, 40),
    r.channel ? String(r.channel).slice(0, 40) : null,
    r.conversationId ? String(r.conversationId).slice(0, 80) : null,
    r.messageId ? String(r.messageId).slice(0, 80) : null,
    r.note ? String(r.note).slice(0, 200) : null
  );
  return Number(info.lastInsertRowid);
}

function grant(db, row) {
  return add(db, Object.assign({}, row, { state: GRANTED }));
}

function withdraw(db, row) {
  return add(db, Object.assign({}, row, { state: WITHDRAWN }));
}

// A booking is the patient asking to be contacted about that appointment, and the
// booking row is its evidence. It covers service messages, not marketing.
function grantFromBooking(db, row) {
  const r = row || {};
  return grant(db, {
    businessId: r.businessId, phone: r.phone, scope: SCOPE.service, source: 'booking',
    channel: r.channel, messageId: r.messageId,
    note: r.bookingId ? 'booking ' + r.bookingId : null,
  });
}

// The latest row wins. Missing means no row at all, and it is its own answer, not
// a quiet no.
function state(db, businessId, phone) {
  const k = optout.key(phone);
  if (!k) return { state: MISSING, phoneKey: '', scope: null, at: null, source: null, channel: null };
  ensure(db);
  const row = db.prepare('SELECT * FROM consents WHERE business_id = ? AND phone_key = ? ORDER BY id DESC LIMIT 1')
    .get(Number(businessId), k);
  if (!row) return { state: MISSING, phoneKey: k, scope: null, at: null, source: null, channel: null };
  return {
    state: row.state === WITHDRAWN ? WITHDRAWN : GRANTED,
    phoneKey: k,
    scope: row.scope,
    at: row.at,
    source: row.source,
    channel: row.channel,
    conversationId: row.conversation_id,
    messageId: row.message_id,
  };
}

// Whether the patient allows this kind of message. The latest row overall is not
// the answer: a patient who said «لا ترسلون لي عروض» withdrew marketing, and
// reading that as a withdrawal of appointment messages would stop her reminders.
function allows(db, businessId, phone, scope) {
  const k = optout.key(phone);
  if (!k) return false;
  ensure(db);
  const rows = db.prepare('SELECT state, scope FROM consents WHERE business_id = ? AND phone_key = ? ORDER BY id DESC')
    .all(Number(businessId), k);
  const wanted = scope === SCOPE.marketing
    ? [SCOPE.marketing, SCOPE.both]
    : [SCOPE.service, SCOPE.both];
  const row = rows.find((r) => wanted.includes(r.scope));
  return Boolean(row) && row.state !== WITHDRAWN;
}

// A stop message, recorded the same way on every channel: the marketing opt-out
// row and the consent withdrawal that goes with it, in one place.
function recordStop(db, row) {
  const r = row || {};
  if (!r.businessId || !r.phone) return false;
  optout.optOut(db, r.businessId, r.phone, r.note || 'طلب إيقاف من المحادثة');
  withdraw(db, {
    businessId: r.businessId, phone: r.phone, scope: SCOPE.marketing,
    source: 'stop', channel: r.channel || null,
    conversationId: r.conversationId || null, messageId: r.messageId || null,
  });
  return true;
}

function history(db, businessId, phone) {
  const k = optout.key(phone);
  if (!k) return [];
  ensure(db);
  return db.prepare('SELECT * FROM consents WHERE business_id = ? AND phone_key = ? ORDER BY id').all(Number(businessId), k);
}

// One query for a whole list, so a screen can show every patient's answer without
// asking per row.
function statesFor(db, businessId, phones) {
  const out = new Map();
  ensure(db);
  const read = db.prepare('SELECT * FROM consents WHERE business_id = ? AND phone_key = ? ORDER BY id DESC LIMIT 1');
  for (const phone of phones || []) {
    const k = optout.key(phone);
    if (!k) continue;
    const row = read.get(Number(businessId), k);
    out.set(k, row ? (row.state === WITHDRAWN ? WITHDRAWN : GRANTED) : MISSING);
  }
  return out;
}

module.exports = {
  allows, recordStop, GRANTED, WITHDRAWN, MISSING, SCOPE, key: optout.key, add, grant, grantFromBooking, withdraw, state, history, statesFor, ensure };
