'use strict';
// One way to send mail, whichever way the clinic wants it sent.
//
// The rest of the product calls send(); it never sees SMTP, never sees a token,
// and never waits on the answer. Everything that happens is written to mail_log,
// so a failure is a visible row, not a silent loss, and the booking or the reset
// it was attached to has already finished by the time the answer comes back.

const integrations = require('../integrations');
const templates = require('./templates');

let injected = null;

// Tests, and any future provider, replace the wire with this.
function setTransport(fn) {
  injected = fn;
}

function transport() {
  return injected || require('./smtp').send;
}

function platformDefault() {
  const env = process.env;
  const host = env.BOTSTUDIO_SMTP_HOST;
  if (!host) return null;
  return {
    source: 'platform',
    host,
    port: Number(env.BOTSTUDIO_SMTP_PORT || 587),
    secure: String(env.BOTSTUDIO_SMTP_SECURE || '') === 'true',
    user: env.BOTSTUDIO_SMTP_USER || null,
    pass: env.BOTSTUDIO_SMTP_PASS || null,
    fromName: env.BOTSTUDIO_SMTP_FROM_NAME || 'Bot Studio',
    fromAddress: env.BOTSTUDIO_SMTP_FROM || env.BOTSTUDIO_SMTP_USER || null,
  };
}

// The clinic's own settings win. The platform default is only a fallback, and
// only when the clinic asked for it or has nothing of its own.
function senderFor(db, businessId) {
  const own = integrations.current(db, businessId, 'email');
  if (own && own.secret && own.secret.host && own.secret.from_address) {
    const m = own.meta || {};
    return {
      source: 'clinic',
      provider: own.provider,
      host: own.secret.host,
      port: Number(own.secret.port || 587),
      secure: String(own.secret.secure || '') === 'true',
      user: own.secret.user || null,
      pass: own.secret.pass || null,
      fromName: own.secret.from_name || m.from_name || own.account || 'Bot Studio',
      fromAddress: own.secret.from_address,
    };
  }
  const fallback = platformDefault();
  if (fallback && own && own.status === 'error') return null;
  return fallback;
}

function log(db, row) {
  try {
    db.prepare(
      `INSERT INTO mail_log (business_id, kind, recipient, subject, sender, state, error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(row.business_id == null ? null : Number(row.business_id), String(row.kind),
      String(row.recipient || ''), row.subject == null ? null : String(row.subject).slice(0, 200),
      row.sender == null ? null : String(row.sender).slice(0, 200), String(row.state),
      row.error == null ? null : String(row.error).slice(0, 500));
  } catch (err) {
    // Logging must not become the reason a caller fails.
  }
}

// Never throws. Returns {ok, error, state} so a caller may show it, but a caller
// that ignores it still behaves exactly as before.
async function send(db, businessId, kind, to, data, opts) {
  const o = opts || {};
  const recipient = String(to || '').trim();
  const base = { business_id: businessId, kind, recipient };
  if (!recipient || recipient.indexOf('@') < 1) {
    log(db, Object.assign({}, base, { state: 'failed', error: 'no_recipient' }));
    return { ok: false, error: 'no_recipient', state: 'failed' };
  }
  let rendered;
  try {
    rendered = templates.render(kind, data || {});
  } catch (err) {
    log(db, Object.assign({}, base, { state: 'failed', error: 'render:' + err.message }));
    return { ok: false, error: 'render:' + err.message, state: 'failed' };
  }
  const sender = o.sender || senderFor(db, businessId);
  if (!sender) {
    log(db, Object.assign({}, base, { subject: rendered.subject, state: 'skipped', error: 'no_sender' }));
    return { ok: false, error: 'no_sender', state: 'skipped' };
  }
  const message = {
    from: { name: sender.fromName, address: sender.fromAddress },
    to: [recipient],
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  };
  try {
    const result = await transport()({ config: sender, message });
    if (result && result.ok) {
      log(db, Object.assign({}, base, { subject: rendered.subject, sender: sender.fromAddress, state: 'sent' }));
      return { ok: true, state: 'sent', provider: sender.source, response: result.response || null };
    }
    const error = (result && result.error) || 'unknown';
    log(db, Object.assign({}, base, { subject: rendered.subject, sender: sender.fromAddress, state: 'failed', error }));
    return { ok: false, state: 'failed', error };
  } catch (err) {
    const error = err && err.message ? err.message : String(err);
    log(db, Object.assign({}, base, { subject: rendered.subject, sender: sender.fromAddress, state: 'failed', error }));
    return { ok: false, state: 'failed', error };
  }
}

// What the settings screen is allowed to claim. Three honest answers, and no
// fourth: nothing set up, set up but never proven, or proven by a real send.
function status(db, businessId) {
  const sender = senderFor(db, businessId);
  if (!sender) return { state: 'not_configured', sender: null, last_error: null };
  const rows = db.prepare(
    'SELECT state, error, created_at FROM mail_log WHERE (business_id = ? OR (business_id IS NULL AND ? IS NULL)) ORDER BY id DESC LIMIT 20'
  ).all(businessId == null ? null : Number(businessId), businessId == null ? null : Number(businessId));
  const lastSent = rows.find((r) => r.state === 'sent') || null;
  const lastAttempt = rows.find((r) => r.state === 'sent' || r.state === 'failed') || null;
  if (!lastAttempt) return { state: 'unverified', sender: { source: sender.source, from: sender.fromAddress }, last_error: null };
  if (lastAttempt.state === 'failed') {
    return { state: 'failing', sender: { source: sender.source, from: sender.fromAddress }, last_error: lastAttempt.error, at: lastAttempt.created_at };
  }
  return { state: 'working', sender: { source: sender.source, from: sender.fromAddress }, last_error: null, at: lastSent ? lastSent.created_at : null };
}

// The "send test email" button. It goes through the same send() as everything
// else, so what a clinic proves here is exactly what a booking will do later.
async function sendTest(db, businessId, to) {
  const at = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const result = await send(db, businessId, 'test_message', to, { at, to, business: null }, {});
  const row = integrations.current(db, businessId, 'email');
  if (row) {
    integrations.setStatus(db, businessId, 'email', row.provider, result.ok ? 'connected' : 'error',
      result.ok ? null : result.error);
  }
  return result;
}

function recent(db, businessId, limit) {
  return db.prepare('SELECT * FROM mail_log WHERE business_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(businessId), Number(limit || 10));
}

module.exports = { send, sendTest, senderFor, platformDefault, setTransport, recent, status, templates };
