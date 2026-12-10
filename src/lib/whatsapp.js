'use strict';
// WhatsApp Cloud API: the real Graph calls, the webhook handshake and signature
// check, and the inbound path that runs a WhatsApp message through the same
// brain as the web chat.

const crypto = require('crypto');
const bot = require('./bot');
const crm = require('./crm');
const ai = require('./ai');
const channels = require('./channels');
const optout = require('./optout');
const consent = require('./consent');
const kapsoEvents = require('./kapso-events');
const dedupe = require('./dedupe');
const notifications = require('./notifications');
const transcribe = require('./transcribe');

const GRAPH = 'https://graph.facebook.com/v21.0';
const KAPSO = 'https://api.kapso.ai/meta/whatsapp/v24.0';
// Kapso's platform API (webhook management), a different host from the
// Meta-compatible sending proxy above.
const KAPSO_PLATFORM = 'https://api.kapso.ai/platform/v1';

// Two Cloud API hosts behind one sender. Kapso's Meta proxy mirrors Meta's
// request and response shapes (send returns messages[].id, errors keep
// error.code), so the only differences are the base URL and the auth header:
// Bearer for Meta, X-API-Key for Kapso. Their docs also accept Bearer, but the
// API key is the documented way for a Kapso project.
const PROVIDERS = {
  meta: { key: 'meta', label: 'Meta مباشرة', base: GRAPH, auth: 'bearer', signature: 'x-hub-signature-256' },
  kapso: { key: 'kapso', label: 'Kapso (وسيط رسمي)', base: KAPSO, auth: 'x-api-key', signature: 'x-webhook-signature' },
};

function providerOf(row) {
  return PROVIDERS[(row && row.provider) || 'meta'] || PROVIDERS.meta;
}

function trimSlash(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function baseOf(row) {
  const provider = providerOf(row);
  return trimSlash((row && row.api_base) || provider.base) || provider.base;
}

// The header the host expects. A saved auth_style wins, so an operator can run
// Kapso with a Bearer token if their project issues one.
function authOf(row) {
  const style = String((row && row.auth_style) || providerOf(row).auth);
  const token = (row && row.token) || '';
  if (!token) return {};
  return style === 'x-api-key' ? { 'X-API-Key': token } : { Authorization: 'Bearer ' + token };
}

async function graph(path, options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, error: 'ما فيه اتصال شبكة في هذي البيئة.' };
  const secret = opts.redact || opts.token || (opts.row && opts.row.token) || '';
  const base = opts.base || (opts.row ? baseOf(opts.row) : GRAPH);
  const init = { method: opts.method || 'GET', headers: Object.assign({}, opts.headers || {}) };
  if (opts.row) Object.assign(init.headers, authOf(opts.row));
  else if (opts.token) init.headers.Authorization = 'Bearer ' + opts.token;
  if (opts.body) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetchImpl(base + path, init);
  } catch (err) {
    return { ok: false, error: 'تعذر الوصول للمزوّد: ' + err.message };
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  if (!res.ok) {
    const raw = data && data.error;
    const clean = (value) => (secret ? String(value).split(secret).join('••••') : String(value));
    // Kapso answers 402 with { error: "text", code: "insufficient_credits" },
    // Meta (and Kapso's other errors) with an error object carrying the code.
    if (typeof raw === 'string') {
      return {
        ok: false, status: res.status, error: clean(raw), data,
        code: data && data.code != null && Number.isFinite(Number(data.code)) ? Number(data.code) : null,
        codeText: data && data.code != null && !Number.isFinite(Number(data.code)) ? String(data.code) : '',
        subcode: null, type: '', trace: '', userTitle: '', userMessage: '',
      };
    }
    const meta = raw || {};
    // The error itself keeps the provider's own wording, code included. The
    // Arabic user message Meta sometimes attaches rides alongside, for the screen.
    return {
      ok: false, status: res.status, error: clean(meta.message || ('HTTP ' + res.status)), data,
      // The provider's own identifiers, kept so a person can look the code up
      // and so the screen never has to invent a reason.
      code: meta.code == null ? null : Number(meta.code),
      subcode: meta.error_subcode == null ? null : Number(meta.error_subcode),
      type: meta.type || '',
      trace: meta.fbtrace_id || '',
      userTitle: meta.error_user_title ? clean(meta.error_user_title) : '',
      userMessage: meta.error_user_msg ? clean(meta.error_user_msg) : '',
    };
  }
  return { ok: true, status: res.status, data };
}

// Asks Meta about the saved number: its real name, number, quality and status.
async function check(row, options) {
  if (!row || !row.phone_number_id) return { ok: false, error: 'ما فيه phone number ID محفوظ.' };
  if (!row.token) return { ok: false, error: 'ما فيه توكن وصول محفوظ. أضف التوكن الدائم أول.' };
  const res = await graph(
    '/' + encodeURIComponent(row.phone_number_id) + '?fields=display_phone_number,verified_name,quality_rating,status',
    { row, fetchImpl: options && options.fetchImpl }
  );
  // Meta's own code rides along: the screen says "خطأ 190" and a person can look
  // it up, instead of a sentence that hides which failure it was.
  if (!res.ok) {
    return {
      ok: false, error: res.error, status: res.status,
      code: res.code == null ? null : res.code,
      subcode: res.subcode == null ? null : res.subcode,
      userTitle: res.userTitle || '',
      userMessage: res.userMessage || '',
    };
  }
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
  // Only the two things a Graph send needs decide this. The stored "connected"
  // flag is a record of a past check, not a permission to send.
  if (!channels.hasCredentials(row)) return { ok: false, error: 'not_connected', reason: 'no_credentials' };
  const number = String(to || '').replace(/[^\d]/g, '');
  if (!number) return { ok: false, error: 'رقم المستلم غير صحيح.' };
  const res = await graph('/' + encodeURIComponent(row.phone_number_id) + '/messages', {
    method: 'POST',
    row,
    fetchImpl: options && options.fetchImpl,
    body: {
      messaging_product: 'whatsapp',
      to: number,
      type: 'text',
      text: { body: String(text || '').slice(0, 4000), preview_url: false },
    },
  });
  if (!res.ok) {
    return {
      ok: false, status: res.status || 0, error: res.error, data: res.data,
      code: res.code == null ? null : res.code,
      codeText: res.codeText || '',
      subcode: res.subcode == null ? null : res.subcode,
      userTitle: res.userTitle || '',
      userMessage: res.userMessage || '',
      trace: res.trace || '',
      to: number,
    };
  }
  const list = (res.data && res.data.messages) || [];
  return { ok: true, messageId: (list[0] && list[0].id) || null, to: number };
}

// What went wrong, in one line a person can act on: our attempt, then Meta's
// own answer with its code. "not connected" is only ever said when the token
// or the number id really is missing.
function describeFailure(out) {
  if (!out) return '';
  if (out.error === 'not_connected') {
    return 'ما فيه توكن أو Phone number ID محفوظ — اربط واتساب من صفحة القنوات';
  }
  const bits = [];
  if (out.status) bits.push('HTTP ' + out.status);
  if (out.code != null) bits.push('خطأ ' + out.code + (out.subcode != null ? ' / ' + out.subcode : ''));
  else if (out.codeText) bits.push('خطأ ' + out.codeText);
  // Meta's own Arabic line first when it sent one; the raw message carries the code.
  const text = String(out.userMessage || out.error || '').trim();
  if (text && text !== 'not_connected') bits.push(text);
  return bits.join(' · ') || 'ما رجع رد من Meta';
}

// One place writes the provider's answer onto the message it belongs to.
// Nothing is marked sent unless Meta answered with a wamid.
function applyOutcome(db, messageId, out) {
  if (!messageId) return null;
  const ok = Boolean(out && out.ok);
  if (ok) {
    db.prepare(
      `UPDATE chat_messages SET channel = 'whatsapp', status = 'sent', wa_message_id = ?,
         error_code = NULL, error_text = NULL, sent_at = datetime('now') WHERE id = ?`
    ).run(out.messageId || null, messageId);
    return 'sent';
  }
  db.prepare(
    `UPDATE chat_messages SET channel = 'whatsapp', status = 'failed',
       error_code = ?, error_text = ? WHERE id = ?`
  ).run(
    out && out.code != null ? Number(out.code) : null,
    String((out && (out.userMessage || out.error || out.reason)) || 'ما انرسلت').slice(0, 400),
    messageId
  );
  return 'failed';
}

// A delivery receipt moves the message it names. Receipts only move forward: a
// late "sent" never overwrites "read", and a failure always wins.
const RECEIPT_RANK = { local: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
function applyReceipt(db, status) {
  const id = status && status.messageId;
  const next = status && RECEIPT_RANK[status.status] != null ? status.status : null;
  if (!id || !next) return null;
  const found = db.prepare('SELECT id, status FROM chat_messages WHERE wa_message_id = ?').get(id);
  if (!found) return null;
  const current = found.status || 'local';
  if (next !== 'failed' && (RECEIPT_RANK[current] || 0) > RECEIPT_RANK[next]) return current;
  const error = (status.errors && status.errors[0]) || null;
  db.prepare(
    `UPDATE chat_messages SET status = ?,
       delivered_at = CASE WHEN ? IN ('delivered','read') THEN datetime('now') ELSE delivered_at END,
       error_code = CASE WHEN ? = 'failed' THEN ? ELSE error_code END,
       error_text = CASE WHEN ? = 'failed' THEN ? ELSE error_text END
     WHERE id = ?`
  ).run(
    next,
    next,
    next, error ? Number(error.code) : null,
    next, error ? String(error.message || error.title || '').slice(0, 400) : null,
    found.id
  );
  return next;
}

// Kapso signs the exact body with the secret_key of the webhook, hex encoded
// and with no prefix, in X-Webhook-Signature.
function verifyKapsoSignature(secret, rawBody, header) {
  if (!secret) return true;
  const received = String(header || '').trim();
  if (!received || !rawBody) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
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
  const events = [];
  const entries = (body && body.entry) || [];
  for (const entry of entries) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const meta = value.metadata || {};
      const contact = (value.contacts && value.contacts[0]) || {};
      for (const m of value.messages || []) {
        const record = {
          phoneNumberId: String(meta.phone_number_id || ''),
          from: String(m.from || ''),
          name: (contact.profile && contact.profile.name) || '',
          text: textOf(m),
          type: m.type || 'text',
          messageId: m.id || null,
          timestamp: m.timestamp || null,
        };
        // A voice note carries a media id, not text. The bytes are fetched later,
        // and only when a transcription key is set.
        if (m.type === 'audio' && m.audio) {
          record.audio = { id: m.audio.id || null, mimeType: m.audio.mime_type || '', voice: !!m.audio.voice };
        }
        messages.push(record);
        events.push({ kind: 'message', value: record });
      }
      for (const s of value.statuses || []) {
        const record = {
          phoneNumberId: String(meta.phone_number_id || ''),
          messageId: s.id || null,
          status: s.status || '',
          to: s.recipient_id || '',
          // Meta puts the reason a delivery failed here; it is the only honest
          // source for that answer.
          errors: Array.isArray(s.errors) ? s.errors : [],
        };
        statuses.push(record);
        events.push({ kind: 'status', value: record });
      }
    }
  }
  return { messages, statuses, events };
}

// One endpoint, two accepted payload shapes. The shape decides how a POST is
// read, not the provider: a Kapso channel can receive either, because a
// meta-kind webhook forwards Meta's exact body.
function parseAny(body, headers) {
  const native = kapsoEvents.normalize(body, headers);
  if (native.matched) {
    return { shape: 'kapso', event: native.event, messages: native.messages, statuses: native.statuses, events: native.events };
  }
  const meta = parseWebhook(body);
  return { shape: 'meta', event: '', messages: meta.messages, statuses: meta.statuses, events: meta.events };
}

// Registers our own callback URL with Kapso for this number, so the operator
// does not have to walk their dashboard dialog. The body is Kapso's documented
// one for a meta-kind receiver (their Meta-compatible payload):
//   POST https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/{id}/webhooks
//   {"whatsapp_webhook":{"kind":"meta","url":...,"secret_key":...,"active":true}}
// secret_key is required and is not generated for us, so it comes from the
// channel's saved webhook secret.
async function registerKapsoWebhook(row, url, options) {
  const opts = options || {};
  if (!row || !row.phone_number_id) return { ok: false, error: 'ما فيه phone number ID محفوظ.' };
  if (!row.token) return { ok: false, error: 'ما فيه مفتاح Kapso محفوظ (التوكن الدائم).' };
  if (!row.appSecret) return { ok: false, error: 'ما فيه secret_key محفوظ — Kapso يطلبه للتوقيع. الصقه في خانة App secret / Webhook secret.' };
  if (!url) return { ok: false, error: 'ما فيه رابط عام https للويب هوك.' };
  const res = await graph('/whatsapp/phone_numbers/' + encodeURIComponent(row.phone_number_id) + '/webhooks', {
    // Kapso's platform API is authenticated with the project API key in
    // X-API-Key, for all three of their APIs. Their WhatsApp API also accepts a
    // bearer token for Meta-code compatibility, but this endpoint does not: a
    // bearer header here is read as an OAuth token and answered with
    // "Invalid or expired CLI OAuth token". So the header is set explicitly and
    // the channel's own message-auth style is deliberately not used.
    // https://docs.kapso.ai/api/introduction.md (Authentication)
    // https://docs.kapso.ai/api/platform/v1/webhooks/create-webhook.md (ApiKeyAuth: X-API-Key)
    base: KAPSO_PLATFORM,
    method: 'POST',
    redact: row.token,
    headers: { 'X-API-Key': row.token },
    fetchImpl: opts.fetchImpl,
    body: {
      whatsapp_webhook: {
        kind: 'meta',
        url,
        secret_key: row.appSecret,
        active: true,
      },
    },
  });
  if (res.ok) {
    const data = (res.data && res.data.data) || {};
    return { ok: true, http: res.status, url, id: data.id || '', data: res.data };
  }
  return {
    ok: false, http: res.status, url,
    code: res.code == null ? null : res.code,
    codeText: res.codeText || '',
    error: res.error || '',
    data: res.data || null,
  };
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

// One conversation per patient per clinic, keyed on the WhatsApp number. The
// number is compared the way people type it (the last nine digits), so a phone
// saved as 0551234567 in a booking and the same patient writing from
// 966551234567 are one thread, not two. The WhatsApp thread wins the number, and
// any other thread already carrying it is folded in.
function sessionForPhone(db, businessId, phone, name) {
  const clean = String(phone || '').replace(/[^\d]/g, '');
  const key = crm.phoneKey(clean);
  const mine = key ? db.prepare(
    `SELECT * FROM chat_sessions
      WHERE business_id = ? AND status <> 'merged'
        AND customer_phone IS NOT NULL AND TRIM(customer_phone) <> ''
      ORDER BY (channel = 'whatsapp') DESC, updated_at DESC`
  ).all(businessId).filter((row) => crm.phoneKey(row.customer_phone) === key) : [];
  const existing = mine[0] || null;
  if (existing) {
    db.prepare(
      "UPDATE chat_sessions SET status = 'open', channel = 'whatsapp', customer_phone = ?, updated_at = datetime('now'), customer_name = COALESCE(customer_name, ?) WHERE id = ?"
    ).run(clean, name || null, existing.id);
    bot.mergeSessions(db, existing.id, mine.slice(1).map((row) => row.id));
    return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(existing.id);
  }
  const id = bot.createSession(db, businessId);
  db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = ?, customer_name = ? WHERE id = ?")
    .run(clean, name || null, id);
  return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
}

// The newest message in a conversation, used as a watermark so each reply the
// brain writes can be matched to the send that carried it.
function lastMessageId(db, sessionId) {
  const row = db.prepare('SELECT MAX(id) AS id FROM chat_messages WHERE session_id = ?').get(sessionId);
  return (row && row.id) || 0;
}

// A webhook payload in: answer every message with the same pipeline the web
// chat uses, then send the replies back through the Graph API.
// The audio bytes behind a media id: Meta hands a short-lived URL first, then the
// bytes from that URL with the same token.
async function downloadMedia(row, mediaId, options) {
  const opts = options || {};
  if (!mediaId) return { ok: false, error: 'no_media_id' };
  const info = await graph('/' + encodeURIComponent(mediaId), { row, fetchImpl: opts.fetchImpl });
  if (!info.ok) return { ok: false, error: info.error || 'graph', http: info.status };
  const url = info.data && info.data.url;
  if (!url) return { ok: false, error: 'no_url' };
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, error: 'no_network' };
  const res = await fetchImpl(url, { headers: Object.assign({}, authOf(row)) });
  if (!res.ok) return { ok: false, error: 'HTTP ' + res.status, http: res.status };
  const buffer = Buffer.from(await res.arrayBuffer());
  return { ok: true, buffer, mimeType: (info.data && info.data.mime_type) || '', bytes: buffer.length };
}

// What the bot says when it cannot hear the note. Short, and it asks for the one
// thing that works: the same request, written.
const VOICE_REPLY = 'وصلت رسالتك الصوتية، بس ما أقدر أسمعها. اكتب لي اللي تحتاجه وأنا أساعدك — تحجز، تسأل عن الأسعار، أو تغيّر موعدك.';

// A voice note is not silence: the patient said something and expects an answer.
// With a transcription key the words go through the same brain as typed text;
// without one the patient is told plainly and the desk is asked to listen.
async function hearVoiceNote(db, row, message, thread, options) {
  const opts = options || {};
  const cfg = transcribe.config();
  const watermark = lastMessageId(db, thread.id);
  let text = '';
  let why = cfg.ready ? 'no_media_id' : 'not_configured';
  let provider = cfg.provider;

  if (cfg.ready && message.audio && message.audio.id) {
    const media = await downloadMedia(row, message.audio.id, { fetchImpl: opts.fetchImpl });
    if (media.ok) {
      const out = await transcribe.transcribe(
        { buffer: media.buffer, mimeType: media.mimeType || (message.audio && message.audio.mimeType) || '' },
        { fetchImpl: opts.transcribeFetchImpl || opts.fetchImpl }
      );
      if (out.ok) { text = out.text; provider = out.provider || provider; }
      else why = out.error;
    } else {
      why = media.error;
    }
  }

  if (text) {
    const result = await ai.handleMessageWithAI(db, thread.id, text, Object.assign({}, opts.deps, { messageId: message.messageId }));
    // The thread keeps where the words came from: staff reading it see a voice
    // note, not a typed message.
    db.prepare(
      "UPDATE chat_messages SET body = '[رسالة صوتية] ' || body WHERE id = (SELECT MAX(id) FROM chat_messages WHERE session_id = ? AND role = 'user')"
    ).run(thread.id);
    const replies = result.replies || result.messages || [];
    const created = db.prepare(
      "SELECT id FROM chat_messages WHERE session_id = ? AND role = 'bot' AND id > ? ORDER BY id"
    ).all(thread.id, watermark);
    const sent = [];
    for (let i = 0; i < replies.length; i++) {
      const out = await sendText(row, message.from, replies[i], opts);
      sent.push(out);
      if (created[i]) applyOutcome(db, created[i].id, out);
    }
    if (sent.some((entry) => entry.ok)) channels.markWorking(db, row.id);
    channels.logEvent(db, row.business_id, 'whatsapp',
      'رسالة صوتية من ' + message.from + ' · اتفهمت (' + provider + ') · ' + sent.filter((x) => x.ok).length + '/' + sent.length + ' انرسلت');
    return { engine: 'voice-text', replies, sent };
  }

  bot.addMessage(db, thread.id, 'user', '[رسالة صوتية]');
  const replyId = bot.addMessage(db, thread.id, 'bot', VOICE_REPLY);
  const sent = await sendText(row, message.from, VOICE_REPLY, opts);
  applyOutcome(db, replyId, sent);
  if (sent.ok) channels.markWorking(db, row.id);
  // The desk is asked to listen, once per note: the patient took the trouble to
  // say it out loud, and a text-only reply may not be enough for them.
  try {
    notifications.emit(db, row.business_id, {
      kind: 'handoff',
      title: 'رسالة صوتية تحتاج موظف',
      titleEn: 'A voice note needs a person',
      body: `${message.name || 'مريض'} ${message.from} بعت رسالة صوتية، والبوت ما قدر يسمعها.`,
      bodyEn: `${message.name || 'A patient'} ${message.from} sent a voice note and the bot could not hear it.`,
      entityType: 'session',
      entityId: thread.id,
      href: '/inbox',
      patientName: message.name || '',
    }, { dedupeKey: 'voice:' + (message.messageId || '') });
  } catch (err) {
    console.error('[whatsapp] voice handoff notice failed:', err.message);
  }
  channels.logEvent(db, row.business_id, 'whatsapp', 'رسالة صوتية من ' + message.from + ' — محوّلة للاستقبال (' + why + ')');
  return { engine: 'voice', replies: [VOICE_REPLY], sent: [sent] };
}

async function handleInbound(db, payload, options) {
  const opts = options || {};
  const parsed = parseAny(payload, opts.headers);
  const handled = [];

  // One pass, in delivery order: a batched delivery can mix receipts and
  // messages, and the order is the only thing that says which came first.
  const events = parsed.events && parsed.events.length
    ? parsed.events
    : parsed.statuses.map((s) => ({ kind: 'status', value: s }))
      .concat(parsed.messages.map((m) => ({ kind: 'message', value: m })));

  for (const event of events) {
    if (event.kind === 'status') {
      const status = event.value;
      const row = channels.findByPhoneNumberId(db, status.phoneNumberId);
      const key = dedupe.keyForStatus(status);
      if (key && dedupe.firstSeen(db, [key])) {
        if (row) {
          channels.logEvent(db, row.business_id, 'whatsapp',
            'حالة مكررة متجاهلة: ' + status.status + ' · ' + String(status.messageId || ''));
        }
        continue;
      }
      const moved = applyReceipt(db, status);
      if (key) dedupe.remember(db, row && row.business_id, [key], 'status', status.status + ' ' + status.messageId);
      if (row) {
        channels.logEvent(
          db, row.business_id, 'whatsapp',
          'حالة رسالة: ' + status.status + (moved ? ' → ' + moved : '') + ' · ' + String(status.messageId || '')
        );
      }
      continue;
    }
    const message = event.value;
    const row = channels.findByPhoneNumberId(db, message.phoneNumberId);
    if (!row) {
      handled.push({ ok: false, error: 'phone_number_id غير معروف', from: message.from });
      continue;
    }
    // A delivery that arrives twice must not answer the customer twice. The key
    // is claimed before the brain runs, so two requests cannot both reply.
    const keys = dedupe.keysForMessage(message, opts.idempotencyKey);
    if (keys.length && dedupe.firstSeen(db, keys)) {
      channels.logEvent(db, row.business_id, 'whatsapp',
        'تكرار متجاهل: رسالة ' + String(message.messageId || '') + ' وصلت مرتين — ما نرد مرتين');
      handled.push({ ok: true, duplicate: true, from: message.from, messageId: message.messageId });
      continue;
    }
    if (keys.length) dedupe.remember(db, row.business_id, keys, 'message', message.messageId);
    if (message.type === 'audio') {
      const thread = sessionForPhone(db, row.business_id, message.from, message.name);
      const heard = await hearVoiceNote(db, row, message, thread, opts);
      handled.push({
        ok: true, businessId: row.business_id, sessionId: thread.id,
        engine: heard.engine, replies: heard.replies, sent: heard.sent,
      });
      continue;
    }
    if (!message.text) {
      // A photo, a document, a location pin: the patient sent something and gets
      // an answer. Dropping it left her looking at a dead bot, and a photo of an
      // insurance card is a normal thing to send a clinic.
      const kindAr = {
        image: 'صورة', document: 'ملف', sticker: 'ملصق', location: 'موقع',
        video: 'فيديو', contacts: 'جهة اتصال',
      }[message.type] || 'رسالة';
      const line = `وصلتني ${kindAr}. ما أقدر أقرا الصور والملفات. اكتب لي بالكلام اللي تحتاجه وأنا أساعدك — تحجز، تسأل عن الأسعار، أو تغيّر موعدك.`;
      const thread = sessionForPhone(db, row.business_id, message.from, message.name);
      bot.addMessage(db, thread.id, 'user', '[' + message.type + ']');
      const noteId = bot.addMessage(db, thread.id, 'bot', line);
      const sent = await sendText(row, message.from, line, opts);
      applyOutcome(db, noteId, sent);
      channels.logEvent(db, row.business_id, 'whatsapp', 'رسالة من نوع ' + message.type + ' — ردينا نطلب الكلام');
      handled.push({ ok: true, businessId: row.business_id, sessionId: thread.id, engine: 'media', replies: [line], sent: [sent] });
      continue;
    }
    // A customer asking to stop marketing messages is honoured before anything else.
    if (optout.isStopMessage(message.text)) {
      optout.optOut(db, row.business_id, message.from, 'طلب العميل من واتساب');
      const ack = 'تم، ما بنرسل لك رسائل تسويقية بعد. لو احتجت موعد كلمنا.';
      const thread = sessionForPhone(db, row.business_id, message.from, message.name);
      bot.addMessage(db, thread.id, 'user', message.text);
      const ackId = bot.addMessage(db, thread.id, 'bot', ack);
      const sent = await sendText(row, message.from, ack, opts);
      applyOutcome(db, ackId, sent);
      // The withdrawal is a record of its own, with the message it came from and
      // the reply that acknowledged it.
      if (consent.state(db, row.business_id, message.from).state !== consent.WITHDRAWN) {
        consent.withdraw(db, {
          businessId: row.business_id, phone: message.from, scope: consent.SCOPE.marketing,
          source: 'stop', channel: 'whatsapp',
          conversationId: thread.id, messageId: message.messageId, note: 'ack ' + ackId,
        });
      }
      channels.logEvent(db, row.business_id, 'whatsapp', 'العميل طلب إيقاف الرسائل: ' + message.from);
      handled.push({ ok: true, businessId: row.business_id, sessionId: thread.id, engine: 'optout', replies: [ack], sent: [sent] });
      continue;
    }
    const session = sessionForPhone(db, row.business_id, message.from, message.name);
    // A patient who writes in has agreed to be answered. Recorded once, at the
    // first message after silence or after a withdrawal, with that message as the
    // evidence, instead of on every line of the conversation.
    if (consent.state(db, row.business_id, message.from).state !== consent.GRANTED) {
      consent.grant(db, {
        businessId: row.business_id, phone: message.from, source: 'inbound', channel: 'whatsapp',
        conversationId: session.id, messageId: message.messageId,
      });
    }
    // Everything the brain writes during this turn lands above this watermark,
    // so each reply keeps the outcome of its own send instead of a guess.
    const watermark = lastMessageId(db, session.id);
    // The inbound id travels with the turn, so a booking made from this message
    // can be found again if the same message is ever replayed.
    const turnDeps = Object.assign({}, opts.deps, { messageId: message.messageId });
    const result = await ai.handleMessageWithAI(db, session.id, message.text, turnDeps);
    const replies = result.replies || result.messages || [];
    const created = db.prepare(
      "SELECT id FROM chat_messages WHERE session_id = ? AND role = 'bot' AND id > ? ORDER BY id"
    ).all(session.id, watermark);
    const sent = [];
    for (let i = 0; i < replies.length; i++) {
      const out = await sendText(row, message.from, replies[i], opts);
      sent.push(out);
      if (created[i]) applyOutcome(db, created[i].id, out);
    }
    // The channel log carries Meta's own reason for a reply that did not leave,
    // so the events table on the channels page answers the question by itself.
    if (sent.some((entry) => entry.ok)) channels.markWorking(db, row.id);
    const refused = sent.find((entry) => !entry.ok) || null;
    channels.logEvent(
      db, row.business_id, 'whatsapp',
      'واردة من ' + message.from + ' · الرد: ' + (result.engine || 'rules') + ' · ' + sent.filter((s) => s.ok).length + '/' + sent.length + ' انرسلت'
      + (refused ? ' · ' + describeFailure(refused) : '')
    );
    // A thread that learned the phone during this turn is the same patient as the
    // one that number already owns: one conversation, not two.
    const canonicalId = bot.foldIntoPhoneThread(db, session.id);
    handled.push({
      ok: true,
      businessId: row.business_id,
      sessionId: canonicalId,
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

// Outbound for staff replies and automations. The credentials are the gate; a
// Graph refusal comes back as Meta's own code and text.
// A message that did not go out belongs on the notification centre, not only in
// the channel log: the desk can resend it or reach the patient another way.
function noticeFailure(db, businessId, phone, out) {
  try {
    require('./notifications').noticeSendFailure(db, businessId, {
      what: 'رسالة واتساب',
      phone,
      error: (out && (out.codeText || out.error)) || 'unknown',
    });
  } catch (err) {
    console.error('[whatsapp] failure notice failed: ' + err.message);
  }
}

async function sendToCustomer(db, businessId, phone, text, options) {
  const row = channels.get(db, businessId, 'whatsapp');
  if (row && row.tokenUnreadable) return { ok: false, error: 'token_unreadable', reason: 'token_unreadable' };
  if (!channels.hasCredentials(row)) return { ok: false, error: 'not_connected', reason: 'no_credentials' };
  const out = await sendText(row, phone, text, options);
  if (out.ok) channels.markWorking(db, row.id);
  else noticeFailure(db, businessId, phone, out);
  return out;
}

// A business-initiated WhatsApp message needs a template Meta approved. The two
// names live in the clinic's own notification settings: one for the code, one
// for an alert. Without a connection there is nothing to send them on.
function templates(db, businessId) {
  let row = null;
  try {
    row = db.prepare('SELECT wa_template_auth, wa_template_alert, wa_template_reminder, wa_template_night FROM notification_settings WHERE business_id = ?').get(businessId);
  } catch (err) {
    row = null;
  }
  return {
    auth: (row && row.wa_template_auth) || null,
    alert: (row && row.wa_template_alert) || null,
    reminder: (row && row.wa_template_reminder) || null,
    night: (row && row.wa_template_night) || null,
  };
}

async function sendTemplate(db, businessId, phone, name, params, options) {
  const out = await sendTemplateNow(db, businessId, phone, name, params, options);
  if (!out || !out.ok) noticeFailure(db, businessId, phone, out);
  return out;
}

async function sendTemplateNow(db, businessId, phone, name, params, options) {
  const row = channels.get(db, businessId, 'whatsapp');
  if (row && row.tokenUnreadable) return { ok: false, error: 'token_unreadable', reason: 'token_unreadable' };
  if (!channels.hasCredentials(row)) return { ok: false, error: 'not_connected', reason: 'no_credentials' };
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
    row,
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
  if (!res.ok) {
    return {
      ok: false, status: res.status || 0, error: res.error, data: res.data,
      code: res.code == null ? null : res.code,
      codeText: res.codeText || '',
      subcode: res.subcode == null ? null : res.subcode,
      userMessage: res.userMessage || '',
      to: number,
    };
  }
  const list = (res.data && res.data.messages) || [];
  return { ok: true, messageId: (list[0] && list[0].id) || null, to: number };
}

module.exports = {
  GRAPH,
  KAPSO,
  KAPSO_PLATFORM,
  graph,
  check,
  sendText,
  PROVIDERS,
  providerOf,
  baseOf,
  authOf,
  verifyKapsoSignature,
  registerKapsoWebhook,
  describeFailure,
  applyOutcome,
  applyReceipt,
  sendTemplate,
  templates,
  verifySignature,
  parseWebhook,
  parseAny,
  verifyChallenge,
  sessionForPhone,
  simulatePayload,
  handleInbound,
  downloadMedia,
  hearVoiceNote,
  VOICE_REPLY,
  sendToCustomer,
};
