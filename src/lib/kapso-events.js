'use strict';
// Kapso's own webhook payload (v2) read into the same inbound shape the Meta
// parser produces, so one endpoint and one brain handle both.
//
// Every field name here comes from Kapso's published v2 reference, not from
// guessing:
//   https://docs.kapso.ai/docs/platform/webhooks/message-events.md
//   - message.id (the wamid), message.timestamp (unix epoch as a string),
//     message.type, message.from, message.text.body,
//     message.kapso.direction / .status / .statuses[] / .content
//   - conversation.contact_name / .phone_number / .phone_number_id
//   - phone_number_id at the top level
//   - status objects: { id, status, timestamp, recipient_id, errors: [{ code, title, message }] }
//   - whatsapp.message.not_sent carries message.error { code, message } and no conversation
// The event name rides in X-Webhook-Event (v2 also puts it in body.event); a
// batched delivery wraps the items in { type, batch: true, data: [...] }.
//   https://docs.kapso.ai/docs/platform/webhooks/overview.md

// Event name -> the status word the message row uses. not_sent is a failure for
// us: Kapso could not confirm the message left, and it says whether a retry is safe.
const STATUS_EVENTS = {
  'whatsapp.message.sent': 'sent',
  'whatsapp.message.delivered': 'delivered',
  'whatsapp.message.read': 'read',
  'whatsapp.message.failed': 'failed',
  'whatsapp.message.not_sent': 'failed',
};

const RECEIPT_WORDS = ['sent', 'delivered', 'read', 'failed'];

function headerOf(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const lower = String(name).toLowerCase();
  for (const key of Object.keys(headers)) {
    if (String(key).toLowerCase() === lower) return String(headers[key] == null ? '' : headers[key]);
  }
  return '';
}

// The customer's words, the same way the Meta parser reads them.
function textOf(message) {
  if (!message) return '';
  if (message.text && message.text.body) return String(message.text.body);
  if (message.button && message.button.text) return String(message.button.text);
  if (message.interactive && message.interactive.button_reply) return String(message.interactive.button_reply.title || '');
  if (message.interactive && message.interactive.list_reply) return String(message.interactive.list_reply.title || '');
  if (message.kapso && message.kapso.content) return String(message.kapso.content);
  return '';
}

// Is this Kapso's shape at all? A Meta payload always carries entry[] and never
// a top-level message, so the two never collide.
function isKapso(body, headers) {
  if (!body || typeof body !== 'object') return false;
  if (headerOf(headers, 'x-webhook-event')) return true;
  if (body.batch === true && Array.isArray(body.data)) return true;
  if (body.message && typeof body.message === 'object' && (body.phone_number_id || body.conversation)) return true;
  return false;
}

function eventOf(body, headers) {
  return headerOf(headers, 'x-webhook-event')
    || String((body && (body.event || body.type)) || '');
}

// The last status object is the current state of the message; the array is the
// history that led to it.
function latestStatus(message) {
  const kapso = (message && message.kapso) || {};
  const list = Array.isArray(kapso.statuses) ? kapso.statuses : [];
  if (list.length) return list[list.length - 1];
  if (kapso.status) return { id: message.id, status: kapso.status };
  return null;
}

function errorsOf(message, latest) {
  const fromLatest = latest && Array.isArray(latest.errors) ? latest.errors : [];
  if (fromLatest.length) return fromLatest;
  const fromMessage = message && Array.isArray(message.errors) ? message.errors : [];
  if (fromMessage.length) return fromMessage;
  // whatsapp.message.not_sent carries one error object instead of a status array.
  const one = message && message.error;
  if (one && typeof one === 'object') return [{ code: one.code, title: one.title || '', message: one.message || '' }];
  return [];
}

function fromItem(item, event) {
  const messages = [];
  const statuses = [];
  const events = [];
  if (!item || typeof item !== 'object') return { messages, statuses, events };
  const conversation = item.conversation || {};
  const phoneNumberId = String(item.phone_number_id || conversation.phone_number_id || '');
  const message = item.message || null;
  if (!message) return { messages, statuses, events };

  const kapso = message.kapso || {};
  const inboundEvent = event === 'whatsapp.message.received';
  const direction = String(kapso.direction || (inboundEvent ? 'inbound' : ''));
  if (direction === 'inbound') {
    const record = {
      phoneNumberId,
      // The phone may be absent when WhatsApp sends only a business-scoped id;
      // then that id is the only handle we have, and it is what we answer to.
      from: String(message.from || conversation.phone_number
        || message.from_user_id || conversation.business_scoped_user_id || ''),
      name: conversation.contact_name || '',
      text: textOf(message),
      type: message.type || 'text',
      messageId: message.id || null,
      timestamp: message.timestamp || null,
      source: 'kapso',
    };
    messages.push(record);
    events.push({ kind: 'message', value: record });
    return { messages, statuses, events };
  }

  const latest = latestStatus(message);
  const word = String((latest && latest.status) || kapso.status || STATUS_EVENTS[event] || '');
  if (!RECEIPT_WORDS.includes(word)) return { messages, statuses, events };
  const record = {
    phoneNumberId,
    messageId: (latest && latest.id) || message.id || null,
    status: word,
    to: String(message.to || (latest && latest.recipient_id) || conversation.phone_number || ''),
    errors: errorsOf(message, latest),
    source: 'kapso',
  };
  statuses.push(record);
  events.push({ kind: 'status', value: record });
  return { messages, statuses, events };
}

// matched:false means this is not a Kapso payload and the caller should read it
// as Meta's.
function normalize(body, headers) {
  if (!isKapso(body, headers)) return { matched: false, event: '', messages: [], statuses: [], events: [] };
  const event = eventOf(body, headers);
  const batched = body && body.batch === true && Array.isArray(body.data);
  const items = batched ? body.data : [body];
  const messages = [];
  const statuses = [];
  const events = [];
  for (const item of items) {
    const out = fromItem(item, event);
    for (const m of out.messages) messages.push(m);
    for (const s of out.statuses) statuses.push(s);
    for (const e of out.events) events.push(e);
  }
  return { matched: true, event, batched, messages, statuses, events };
}

module.exports = { STATUS_EVENTS, isKapso, normalize, textOf, headerOf };
