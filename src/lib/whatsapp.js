'use strict';
// WhatsApp Cloud API: the real Graph calls, the webhook handshake and signature
// check, and the inbound path that runs a WhatsApp message through the same
// brain as the web chat.

const crypto = require('crypto');
const bot = require('./bot');
const ai = require('./ai');
const channels = require('./channels');
const optout = require('./optout');

const GRAPH = 'https://graph.facebook.com/v21.0';

async function graph(path, options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, error: 'ما فيه اتصال شبكة في هذي البيئة.' };
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.token) init.headers.Authorization = 'Bearer ' + opts.token;
  if (opts.body) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetchImpl(GRAPH + path, init);
  } catch (err) {
    return { ok: false, error: 'تعذر الوصول لـMeta: ' + err.message };
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  if (!res.ok) {
    const meta = (data && data.error) || {};
    let message = meta.error_user_msg || meta.message || ('HTTP ' + res.status);
    // Meta echoes the token back in some errors; it must never reach a page or a log.
    if (opts.token) message = String(message).split(opts.token).join('••••');
    return { ok: false, status: res.status, error: message, data };
  }
  return { ok: true, status: res.status, data };
}

// Asks Meta about the saved number: its real name, number, quality and status.
async function check(row, options) {
  if (!row || !row.phone_number_id) return { ok: false, error: 'ما فيه phone number ID محفوظ.' };
  if (!row.token) return { ok: false, error: 'ما فيه توكن وصول محفوظ. أضف التوكن الدائم أول.' };
  const res = await graph(
    '/' + encodeURIComponent(row.phone_number_id) + '?fields=display_phone_number,verified_name,quality_rating,status',
    { token: row.token, fetchImpl: options && options.fetchImpl }
  );
  if (!res.ok) return { ok: false, error: res.error, status: res.status };
  const data = res.data || {};
  return {
    ok: true,
    name: data.verified_name || '',
    phone: data.display_phone_number || '',
    quality: data.quality_rating || '',
    status: data.status || '',
  };
}

async function sendText(row, to, text, options) {
  if (!row || !row.phone_number_id || !row.token) return { ok: false, error: 'القناة مو مربوطة.' };
  const number = String(to || '').replace(/[^\d]/g, '');
  if (!number) return { ok: false, error: 'رقم المستلم غير صحيح.' };
  const res = await graph('/' + encodeURIComponent(row.phone_number_id) + '/messages', {
    method: 'POST',
    token: row.token,
    fetchImpl: options && options.fetchImpl,
    body: {
      messaging_product: 'whatsapp',
      to: number,
      type: 'text',
      text: { body: String(text || '').slice(0, 4000), preview_url: false },
    },
  });
  if (!res.ok) return { ok: false, error: res.error };
  const list = (res.data && res.data.messages) || [];
  return { ok: true, messageId: (list[0] && list[0].id) || null };
}

// Meta signs the raw body with the app secret; without a secret there is
// nothing to verify against, so the caller decides whether that is allowed.
function verifySignature(appSecret, rawBody, header) {
  if (!appSecret) return true;
  const received = String(header || '').replace(/^sha256=/i, '').trim();
  if (!received || !rawBody) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(received, 'hex');
  if (a.length !== b.length || !a.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function textOf(message) {
  if (!message) return '';
  if (message.text && message.text.body) return String(message.text.body);
  if (message.button && message.button.text) return String(message.button.text);
  if (message.interactive && message.interactive.button_reply) return String(message.interactive.button_reply.title || '');
  if (message.interactive && message.interactive.list_reply) return String(message.interactive.list_reply.title || '');
  return '';
}

function parseWebhook(body) {
  const messages = [];
  const statuses = [];
  const entries = (body && body.entry) || [];
  for (const entry of entries) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const meta = value.metadata || {};
      const contact = (value.contacts && value.contacts[0]) || {};
      for (const m of value.messages || []) {
        messages.push({
          phoneNumberId: String(meta.phone_number_id || ''),
          from: String(m.from || ''),
          name: (contact.profile && contact.profile.name) || '',
          text: textOf(m),
          type: m.type || 'text',
          messageId: m.id || null,
          timestamp: m.timestamp || null,
        });
      }
      for (const s of value.statuses || []) {
        statuses.push({
          phoneNumberId: String(meta.phone_number_id || ''),
          messageId: s.id || null,
          status: s.status || '',
          to: s.recipient_id || '',
        });
      }
    }
  }
  return { messages, statuses };
}

// GET /webhook/whatsapp: Meta's subscribe handshake.
function verifyChallenge(db, query) {
  const mode = String((query && query['hub.mode']) || '');
  const token = String((query && query['hub.verify_token']) || '');
  const challenge = String((query && query['hub.challenge']) || '');
  if (mode !== 'subscribe' || !token) return { ok: false, error: 'طلب التحقق ناقص.' };
  const row = channels.findByVerifyToken(db, token);
  if (!row) return { ok: false, error: 'verify token غير معروف لأي عيادة.' };
  return { ok: true, challenge, businessId: row.business_id };
}

// One WhatsApp conversation per phone number per clinic; reopening it if the
// customer writes again after it was closed.
function sessionForPhone(db, businessId, phone, name) {
  const clean = String(phone || '').replace(/[^\d]/g, '');
  const existing = db.prepare(
    `SELECT * FROM chat_sessions WHERE business_id = ? AND channel = 'whatsapp'
       AND REPLACE(REPLACE(customer_phone, '+', ''), ' ', '') = ? ORDER BY updated_at DESC LIMIT 1`
  ).get(businessId, clean);
  if (existing) {
    db.prepare(
      "UPDATE chat_sessions SET status = 'open', updated_at = datetime('now'), customer_name = COALESCE(customer_name, ?) WHERE id = ?"
    ).run(name || null, existing.id);
    return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(existing.id);
  }
  const id = bot.createSession(db, businessId);
  db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = ?, customer_name = ? WHERE id = ?")
    .run(clean, name || null, id);
  return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
}

// A webhook payload in: answer every message with the same pipeline the web
// chat uses, then send the replies back through the Graph API.
async function handleInbound(db, payload, options) {
  const opts = options || {};
  const parsed = parseWebhook(payload);
  const handled = [];

  for (const status of parsed.statuses) {
    const row = channels.findByPhoneNumberId(db, status.phoneNumberId);
    if (row) channels.logEvent(db, row.business_id, 'whatsapp', 'حالة رسالة: ' + status.status);
  }

  for (const message of parsed.messages) {
    const row = channels.findByPhoneNumberId(db, message.phoneNumberId);
    if (!row) {
      handled.push({ ok: false, error: 'phone_number_id غير معروف', from: message.from });
      continue;
    }
    if (!message.text) {
      channels.logEvent(db, row.business_id, 'whatsapp', 'رسالة من نوع ' + message.type + ' — ما نقرأها بعد');
      handled.push({ ok: false, error: 'unsupported_type', from: message.from });
      continue;
    }
    // A customer asking to stop marketing messages is honoured before anything else.
    if (optout.isStopMessage(message.text)) {
      optout.optOut(db, row.business_id, message.from, 'طلب العميل من واتساب');
      const ack = 'تم، ما بنرسل لك رسائل تسويقية بعد. لو احتجت موعد كلمنا.';
      const thread = sessionForPhone(db, row.business_id, message.from, message.name);
      bot.addMessage(db, thread.id, 'user', message.text);
      bot.addMessage(db, thread.id, 'bot', ack);
      const sent = await sendText(row, message.from, ack, opts);
      channels.logEvent(db, row.business_id, 'whatsapp', 'العميل طلب إيقاف الرسائل: ' + message.from);
      handled.push({ ok: true, businessId: row.business_id, sessionId: thread.id, engine: 'optout', replies: [ack], sent: [sent] });
      continue;
    }
    const session = sessionForPhone(db, row.business_id, message.from, message.name);
    const result = await ai.handleMessageWithAI(db, session.id, message.text, opts.deps);
    const replies = result.replies || result.messages || [];
    const sent = [];
    for (const reply of replies) {
      sent.push(await sendText(row, message.from, reply, opts));
    }
    channels.logEvent(
      db, row.business_id, 'whatsapp',
      'واردة من ' + message.from + ' · الرد: ' + (result.engine || 'rules') + ' · ' + sent.filter((s) => s.ok).length + '/' + sent.length + ' انرسلت'
    );
    handled.push({
      ok: true,
      businessId: row.business_id,
      sessionId: session.id,
      engine: result.engine,
      replies,
      sent,
    });
  }

  return { messages: parsed.messages.length, handled };
}

// A realistic Meta webhook body, for the local simulator and the tests.
function simulatePayload(phoneNumberId, from, name, text) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'waba-sim',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '966500000000', phone_number_id: String(phoneNumberId || 'SIM') },
          contacts: [{ profile: { name: String(name || 'عميل') }, wa_id: String(from) }],
          messages: [{
            from: String(from),
            id: 'wamid.SIM' + Date.now(),
            timestamp: String(Math.floor(Date.now() / 1000)),
            type: 'text',
            text: { body: String(text || '') },
          }],
        },
      }],
    }],
  };
}

// Outbound for staff replies and automations: only when the clinic has a
// connected WhatsApp channel with a token.
async function sendToCustomer(db, businessId, phone, text, options) {
  const row = channels.get(db, businessId, 'whatsapp');
  if (!row || !row.connected || !row.token) return { ok: false, error: 'not_connected' };
  return sendText(row, phone, text, options);
}

// A business-initiated WhatsApp message needs a template Meta approved. The two
// names live in the clinic's own notification settings: one for the code, one
// for an alert. Without a connection there is nothing to send them on.
function templates(db, businessId) {
  let row = null;
  try {
    row = db.prepare('SELECT wa_template_auth, wa_template_alert FROM notification_settings WHERE business_id = ?').get(businessId);
  } catch (err) {
    row = null;
  }
  return { auth: (row && row.wa_template_auth) || null, alert: (row && row.wa_template_alert) || null };
}

async function sendTemplate(db, businessId, phone, name, params, options) {
  const row = channels.get(db, businessId, 'whatsapp');
  if (!row || !row.connected || !row.token) return { ok: false, error: 'not_connected' };
  const opts = options || {};
  const number = String(phone || '').replace(/[^\d]/g, '');
  if (!number) return { ok: false, error: 'رقم المستلم غير صحيح.' };
  const components = [{ type: 'body', parameters: (params || []).map((p) => ({ type: 'text', text: String(p) })) }];
  // An authentication template also fills the copy-code button.
  if (opts.kind === 'auth') {
    components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String((params || [])[0] || '') }] });
  }
  const res = await graph('/' + encodeURIComponent(row.phone_number_id) + '/messages', {
    method: 'POST',
    token: row.token,
    fetchImpl: opts.fetchImpl,
    body: {
      messaging_product: 'whatsapp',
      to: number,
      type: 'template',
      template: {
        name: String(name),
        language: { code: String(opts.language || process.env.WA_TEMPLATE_LANG || 'ar') },
        components,
      },
    },
  });
  if (!res.ok) return { ok: false, error: res.error };
  const list = (res.data && res.data.messages) || [];
  return { ok: true, messageId: (list[0] && list[0].id) || null };
}

module.exports = {
  GRAPH,
  graph,
  check,
  sendText,
  sendTemplate,
  templates,
  verifySignature,
  parseWebhook,
  verifyChallenge,
  sessionForPhone,
  simulatePayload,
  handleInbound,
  sendToCustomer,
};
