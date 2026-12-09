'use strict';
// One place that knows whether a channel can actually reach a person right now.
// Nothing here pretends: a channel with no provider is not "sent", it is
// skipped with the reason, and the screens read their truth from this file.

const mailer = require('./mailer');
const whatsapp = require('./whatsapp');
const channels = require('./channels');

const CHANNELS = [
  { key: 'push', label: 'إشعارات الموبايل' },
  { key: 'email', label: 'إيميل' },
  { key: 'sms', label: 'رسائل SMS' },
  { key: 'whatsapp', label: 'واتساب' },
];

const env = process.env;
const dev = () => env.NODE_ENV !== 'production';

// A provider that is not configured is not "off", it is missing a named thing.
function emailState() {
  if (!env.MAIL_HOST) {
    return { live: false, reason: 'needs_smtp', missing: 'بيانات SMTP غير مضبوطة (MAIL_HOST)' };
  }
  return { live: true, reason: null, missing: null };
}

function smsState() {
  const url = String(env.SMS_API_URL || '').trim();
  const key = String(env.SMS_API_KEY || '').trim();
  if (!url || !key) {
    return { live: false, reason: 'needs_provider', missing: 'مفتاح مزوّد الرسائل (SMS_API_URL، SMS_API_KEY)' };
  }
  return { live: true, reason: null, missing: null };
}

function whatsappState(db, businessId) {
  let row = null;
  try {
    row = channels.get(db, businessId, 'whatsapp');
  } catch (err) {
    row = null;
  }
  // The credentials decide: a saved number id and token is a live line, even
  // before anyone pressed the connection check.
  if (!channels.hasCredentials(row)) {
    return { live: false, reason: 'needs_meta', missing: 'ربط واتساب من صفحة القنوات (Meta)' };
  }
  const templates = whatsapp.templates ? whatsapp.templates(db, businessId) : { auth: null, alert: null };
  return { live: true, reason: null, missing: null, templates };
}

function pushState(db, businessId) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM push_subscriptions WHERE business_id = ?').get(businessId).c;
  if (!count) return { live: false, reason: 'no_devices', missing: 'جهاز مفعّل واحد على الأقل' };
  return { live: true, reason: null, missing: null, devices: count };
}

function state(db, businessId) {
  return {
    push: pushState(db, businessId),
    email: emailState(),
    sms: smsState(),
    whatsapp: whatsappState(db, businessId),
  };
}

function live(db, businessId, channel) {
  const all = state(db, businessId);
  const entry = all[channel];
  return Boolean(entry && entry.live);
}

function reasonLabel(reason) {
  return {
    needs_smtp: 'يحتاج إعداد SMTP',
    needs_provider: 'يحتاج مزوّد رسائل',
    needs_meta: 'يحتاج ربط واتساب',
    no_devices: 'ما فيه جهاز مفعّل',
    provider_not_configured: 'المزوّد مو مضبوط',
  }[reason] || 'مو مفعّل';
}

/* ---------------- sending ---------------- */

async function sendSms(to, text) {
  const cfg = smsState();
  if (!cfg.live) return { ok: false, skipped: true, reason: 'provider_not_configured' };
  try {
    const res = await fetch(String(env.SMS_API_URL), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + String(env.SMS_API_KEY),
      },
      body: JSON.stringify({
        to: String(to),
        message: String(text),
        sender: String(env.SMS_SENDER || ''),
      }),
    });
    const body = await res.text().catch(() => '');
    if (!res.ok) return { ok: false, error: String(body || res.statusText || 'sms_failed').slice(0, 140) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message || 'sms_failed').slice(0, 140) };
  }
}

// Sends one message on one channel. Never invents success.
async function send(db, businessId, channel, to, text, options) {
  const opts = options || {};
  if (channel === 'email') {
    if (!emailState().live) return { ok: false, skipped: true, reason: 'provider_not_configured' };
    const out = await mailer.send({ to, subject: opts.subject || 'إشعار', text });
    return out && out.ok ? { ok: true } : { ok: false, error: (out && out.error) || 'email_failed' };
  }
  if (channel === 'sms') {
    return sendSms(to, text);
  }
  if (channel === 'whatsapp') {
    const cfg = whatsappState(db, businessId);
    if (!cfg.live) return { ok: false, skipped: true, reason: 'provider_not_configured' };
    // A business-initiated message needs an approved template; the plain text
    // path only works inside a 24 hour customer window.
    const tpls = cfg.templates || {};
    if (opts.kind === 'auth' && tpls.auth) {
      const out = await whatsapp.sendTemplate(db, businessId, to, tpls.auth, [String(opts.code || '')], { kind: 'auth', fetchImpl: opts.fetchImpl });
      return out && out.ok ? { ok: true } : { ok: false, error: (out && out.error) || 'whatsapp_failed' };
    }
    if (opts.kind === 'alert' && tpls.alert) {
      const out = await whatsapp.sendTemplate(db, businessId, to, tpls.alert, opts.params || [], { kind: 'alert', fetchImpl: opts.fetchImpl });
      return out && out.ok ? { ok: true } : { ok: false, error: (out && out.error) || 'whatsapp_failed' };
    }
    if (opts.template) {
      const out = await whatsapp.sendTemplate(db, businessId, to, opts.template, opts.params || [], { kind: opts.kind, fetchImpl: opts.fetchImpl });
      return out && out.ok ? { ok: true } : { ok: false, error: (out && out.error) || 'whatsapp_failed' };
    }
    // The last resort: free text, which only goes out inside the 24-hour window.
    const win = require('./waWindow').state(db, businessId, to);
    if (!win.open) return { ok: false, error: 'outside_window' };
    const out = await whatsapp.sendToCustomer(db, businessId, to, text);
    return out && out.ok ? { ok: true } : { ok: false, error: (out && out.error) || 'whatsapp_failed' };
  }
  return { ok: false, skipped: true, reason: 'unknown_channel' };
}

module.exports = {
  CHANNELS, state, live, reasonLabel, send,
  emailState, smsState, whatsappState, pushState, dev,
};
