'use strict';
// Notification email from the platform itself: the sender the product uses when
// it has something to tell the owner rather than a patient.
//
// The wire lives in mail/smtp.js, one implementation for the whole product, so
// there is exactly one place that speaks SMTP and one place that decides whether
// a channel is encrypted enough to carry a password. This file is the adapter
// that keeps the older callers working: they pass a plain message and an env, and
// they still get {ok, error}.

const smtp = require('./mail/smtp');

function config(env) {
  const e = env || process.env;
  if (!e.MAIL_HOST) return null;
  return {
    host: String(e.MAIL_HOST),
    port: Number(e.MAIL_PORT || 587),
    user: String(e.MAIL_USER || ''),
    pass: String(e.MAIL_PASS || ''),
    from: String(e.MAIL_FROM || e.MAIL_USER || 'no-reply@localhost'),
    secure: String(e.MAIL_SECURE || '') === '1' || String(e.MAIL_SECURE || '') === 'true',
    timeout: Number(e.MAIL_TIMEOUT_MS || 8000),
  };
}

async function send(message, options) {
  const opts = options || {};
  const cfg = config(opts.env);
  if (!cfg) return { ok: false, error: 'not_configured' };
  const to = String((message && message.to) || '').trim();
  if (!to) return { ok: false, error: 'no_recipient' };
  const result = await smtp.send({
    config: {
      host: cfg.host,
      port: cfg.port,
      user: cfg.user || null,
      pass: cfg.pass || null,
      secure: cfg.secure,
      timeoutMs: cfg.timeout,
    },
    message: {
      from: { name: '', address: cfg.from },
      to: [to],
      subject: (message && message.subject) || 'اشعار',
      text: (message && message.text) || '',
      html: (message && message.html) || null,
    },
  });
  if (result.ok) return { ok: true, server: String(result.response || '').slice(0, 90) };
  return { ok: false, error: result.error };
}

module.exports = { config, send, buildMessage: smtp.buildMessage, encodeHeader: smtp.header };
