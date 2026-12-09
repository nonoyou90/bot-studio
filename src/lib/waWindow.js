'use strict';
// Meta's rule for WhatsApp, in one place: a business may send free text only
// within 24 hours of the customer's own last message. Outside that window only a
// template the clinic had approved goes out.
//
// Everything that sends a free-form message asks this first, so the rule is not
// re-derived in each caller and a number with no inbound message at all is known
// to be outside it rather than assumed inside.

const HOURS = 24;

function digits(value) {
  return String(value || '').replace(/[^\d]/g, '');
}

// The customer's own last message, across every conversation this clinic has had
// with the number, whatever shape the phone was saved in.
function lastInboundAt(db, businessId, phone) {
  const d = digits(phone);
  if (!d) return null;
  const tail = d.slice(-9);
  const row = db.prepare(`
    SELECT m.created_at AS at
    FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
    WHERE s.business_id = ? AND m.role = 'user'
      AND replace(replace(replace(replace(s.customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE '%' || ?
    ORDER BY m.id DESC LIMIT 1
  `).get(Number(businessId), tail);
  return row ? row.at : null;
}

// open: free text may go out now. never: no inbound message on record at all,
// which is the same answer as a window that closed months ago, and is said
// differently so the clinic is not left guessing.
function state(db, businessId, phone, nowMs) {
  const at = lastInboundAt(db, businessId, phone);
  if (!at) return { open: false, never: true, lastInboundAt: null, until: null, hoursLeft: 0 };
  const t = Date.parse(String(at).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(t)) return { open: false, never: false, lastInboundAt: at, until: null, hoursLeft: 0 };
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const msLeft = t + HOURS * 3600 * 1000 - now;
  return {
    open: msLeft > 0,
    never: false,
    lastInboundAt: at,
    until: new Date(t + HOURS * 3600 * 1000).toISOString(),
    hoursLeft: Math.max(0, Math.round((msLeft / 3600000) * 10) / 10),
  };
}

module.exports = { HOURS, digits, lastInboundAt, state };
