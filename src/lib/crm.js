'use strict';
// Daily operations data layer: conversations for the inbox, patient records,
// and the clinic scope that keeps one clinic's staff out of another's data.
// Every function that returns clinic data takes a businessId; passing null is
// the platform owner's view and is only reachable from an admin session.

function digits(value) {
  return String(value == null ? '' : value).replace(/\D/g, '');
}

// Same patient, whatever the country code or the leading zero: the last 9
// digits are the number people actually type.
function phoneKey(value) {
  const d = digits(value);
  return d ? d.slice(-9) : '';
}

function samePhone(a, b) {
  const x = phoneKey(a);
  const y = phoneKey(b);
  return Boolean(x) && x === y;
}

/* ---------------- customers ---------------- */

// A booking or a handoff is enough to create the record. One record per phone
// per clinic, never across clinics.
function ensureCustomer(db, businessId, info) {
  if (!businessId) return null;
  const data = info || {};
  const key = phoneKey(data.phone);
  if (!key) return null;
  const name = data.name ? String(data.name).trim().slice(0, 120) : null;

  const existing = db.prepare('SELECT * FROM customers WHERE business_id = ? AND phone_key = ?').get(businessId, key);
  if (existing) {
    if (name && !existing.name) {
      db.prepare("UPDATE customers SET name = ?, updated_at = datetime('now') WHERE id = ?").run(name, existing.id);
      return Object.assign({}, existing, { name });
    }
    return existing;
  }

  const info2 = db.prepare(
    'INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, ?, ?, ?)'
  ).run(businessId, name, String(data.phone || '').trim().slice(0, 40), key);
  return db.prepare('SELECT * FROM customers WHERE id = ?').get(info2.lastInsertRowid);
}

function customerFor(db, businessId, phone) {
  const key = phoneKey(phone);
  if (!businessId || !key) return null;
  return db.prepare('SELECT * FROM customers WHERE business_id = ? AND phone_key = ?').get(businessId, key) || null;
}

// One query for every visit in the clinic. The list page needs this for all of
// its patients, so asking per patient turned one page into a hundred queries.
function visitsByPhone(db, businessId) {
  const rows = db.prepare(
    `SELECT bk.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings bk
       JOIN services s ON s.id = bk.service_id
       JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.business_id = ?
      ORDER BY bk.start_at DESC`
  ).all(businessId);
  const map = new Map();
  for (const row of rows) {
    const key = phoneKey(row.patient_phone);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

function visitsOf(db, businessId, phone) {
  const key = phoneKey(phone);
  if (!businessId || !key) return [];
  return visitsByPhone(db, businessId).get(key) || [];
}

function conversationsOfPhone(db, businessId, phone) {
  const key = phoneKey(phone);
  if (!businessId || !key) return [];
  return db.prepare(
    "SELECT id, customer_name, customer_phone, status, updated_at FROM chat_sessions WHERE business_id = ? AND status <> 'merged' ORDER BY updated_at DESC"
  ).all(businessId).filter((row) => phoneKey(row.customer_phone) === key);
}

function listCustomers(db, businessId, options) {
  const opts = options || {};
  const rows = businessId
    ? db.prepare('SELECT * FROM customers WHERE business_id = ? ORDER BY updated_at DESC').all(businessId)
    : db.prepare('SELECT c.*, b.name AS clinic_name FROM customers c JOIN businesses b ON b.id = c.business_id ORDER BY c.updated_at DESC').all();

  const q = String(opts.q || '').trim().toLowerCase();
  const qDigits = digits(q);
  const filtered = rows.filter((row) => {
    if (!q) return true;
    const name = String(row.name || '').toLowerCase();
    if (name.includes(q)) return true;
    if (qDigits && (digits(row.phone).includes(qDigits) || phoneKey(row.phone).includes(qDigits))) return true;
    return false;
  });

  // one grouped read per clinic instead of one query per patient
  const byBusiness = new Map();
  const visitsFor = (row) => {
    const id = row.business_id;
    if (!byBusiness.has(id)) byBusiness.set(id, visitsByPhone(db, id));
    return byBusiness.get(id).get(phoneKey(row.phone)) || [];
  };

  return filtered.map((row) => {
    const visits = visitsFor(row);
    return Object.assign({}, row, {
      visits_count: visits.length,
      last_visit: visits.length ? visits[0].start_at : null,
    });
  });
}

function getCustomer(db, customerId, businessId) {
  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!row) return null;
  if (businessId && row.business_id !== businessId) return null;
  const biz = db.prepare('SELECT id, name, slug, currency FROM businesses WHERE id = ?').get(row.business_id);
  return {
    customer: row,
    business: biz,
    visits: visitsOf(db, row.business_id, row.phone),
    conversations: conversationsOfPhone(db, row.business_id, row.phone),
  };
}

const CUSTOMER_FIELDS = ['name', 'birth_date', 'file_number', 'insurance', 'notes', 'tags'];

function updateCustomer(db, customerId, businessId, body) {
  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!row) return null;
  if (businessId && row.business_id !== businessId) return null;
  const sets = [];
  const values = [];
  for (const key of CUSTOMER_FIELDS) {
    if (body && Object.prototype.hasOwnProperty.call(body, key)) {
      sets.push(`${key} = ?`);
      values.push(String(body[key] || '').trim().slice(0, 400) || null);
    }
  }
  if (sets.length) {
    values.push(customerId);
    db.prepare(`UPDATE customers SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...values);
  }
  return db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
}

/* ---------------- conversations ---------------- */

function lastMessages(db, businessId) {
  const rows = db.prepare(
    `SELECT s.id AS session_id, s.business_id, s.customer_name, s.customer_phone, s.status, s.channel,
            s.created_at, s.updated_at, s.handled_at, s.last_staff_reply_at,
            b.name AS clinic_name, b.slug AS clinic_slug,
            m.role AS last_role, m.body AS last_body, m.created_at AS last_at,
            (SELECT COUNT(*) FROM chat_messages c WHERE c.session_id = s.id) AS msg_count,
            (SELECT h.id FROM handoffs h WHERE h.session_id = s.id AND h.status = 'open' ORDER BY h.id DESC LIMIT 1) AS open_handoff_id,
            (SELECT TRIM(COALESCE(h.service_name, '') || CASE WHEN h.followup IS NOT NULL AND h.followup <> '' THEN ' · ' || h.followup ELSE '' END)
               FROM handoffs h WHERE h.session_id = s.id ORDER BY h.id DESC LIMIT 1) AS handoff_summary,
            (SELECT h.status FROM handoffs h WHERE h.session_id = s.id ORDER BY h.id DESC LIMIT 1) AS handoff_status
       FROM chat_sessions s
       JOIN businesses b ON b.id = s.business_id
       LEFT JOIN chat_messages m ON m.id = (SELECT MAX(c2.id) FROM chat_messages c2 WHERE c2.session_id = s.id)
      WHERE (? IS NULL OR s.business_id = ?) AND s.status <> 'merged'
      ORDER BY COALESCE(m.created_at, s.updated_at) DESC`
  ).all(businessId, businessId);
  return rows;
}

// needs = a handoff is waiting, or the patient wrote last and nobody answered.
function needsAttention(row) {
  if (row.status === 'needs') return true;
  if (row.status === 'done') return false;
  if (row.open_handoff_id) return true;
  return row.last_role === 'user';
}

function applyFilters(rows, db, options) {
  const opts = options || {};
  let out = rows;

  if (opts.channel) out = out.filter((row) => (row.channel || 'chat') === opts.channel);

  if (opts.tab === 'needs') out = out.filter(needsAttention);
  else if (opts.tab === 'done') out = out.filter((row) => !needsAttention(row));

  const q = String(opts.q || '').trim().toLowerCase();
  if (q) {
    const qDigits = digits(q);
    out = out.filter((row) => {
      const name = String(row.customer_name || '').toLowerCase();
      if (name.includes(q)) return true;
      if (qDigits && (digits(row.customer_phone).includes(qDigits) || phoneKey(row.customer_phone).includes(qDigits))) return true;
      if (String(row.last_body || '').toLowerCase().includes(q)) return true;
      return false;
    });
  }

  if (opts.doctorId || opts.serviceId) {
    const phones = new Set();
    const rows2 = db.prepare(
      `SELECT patient_phone FROM bookings WHERE business_id = ?
        ${opts.doctorId ? 'AND doctor_id = ?' : ''}
        ${opts.serviceId ? 'AND service_id = ?' : ''}`
    ).all(...[opts.businessId].concat(opts.doctorId ? [opts.doctorId] : []).concat(opts.serviceId ? [opts.serviceId] : []));
    rows2.forEach((r) => phones.add(phoneKey(r.patient_phone)));
    out = out.filter((row) => phones.has(phoneKey(row.customer_phone)));
  }

  return out;
}

function listConversations(db, options) {
  const opts = options || {};
  const businessId = opts.businessId || null;
  const all = lastMessages(db, businessId);
  const filtered = applyFilters(all, db, Object.assign({}, opts, { businessId }));
  return {
    rows: filtered.map((row) => Object.assign({}, row, { needs: needsAttention(row) })),
    counts: {
      all: all.length,
      needs: all.filter(needsAttention).length,
      done: all.filter((row) => !needsAttention(row)).length,
    },
  };
}

function getConversation(db, sessionId, businessId) {
  const session = db.prepare(
    `SELECT s.*, b.name AS clinic_name, b.slug AS clinic_slug, b.phone AS clinic_phone, b.whatsapp AS clinic_whatsapp
       FROM chat_sessions s JOIN businesses b ON b.id = s.business_id WHERE s.id = ?`
  ).get(sessionId);
  if (!session) return null;
  if (businessId && session.business_id !== businessId) return null;

  const messages = db.prepare(
    `SELECT id, role, body, created_at, channel, status, wa_message_id, error_code, error_text, author
       FROM chat_messages WHERE session_id = ? ORDER BY id`
  ).all(sessionId);
  const handoffs = db.prepare(
    'SELECT * FROM handoffs WHERE session_id = ? ORDER BY id DESC'
  ).all(sessionId);
  const contacts = db.prepare('SELECT name, phone FROM staff_contacts WHERE business_id = ?').all(session.business_id);
  const customer = customerFor(db, session.business_id, session.customer_phone);

  return {
    session,
    messages,
    // A reply that never left is the one thing this page must not call done.
    failedCount: messages.filter((row) => row.status === 'failed').length,
    handoffs,
    contacts,
    customer,
    needs: needsAttention({
      status: session.status,
      open_handoff_id: (handoffs.find((h) => h.status === 'open') || {}).id || null,
      last_role: (messages[messages.length - 1] || {}).role,
    }),
  };
}

// A staff answer goes into the same thread the patient sees, and closes the
// handoff that was waiting.
function addStaffReply(db, sessionId, businessId, text, staffName) {
  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId);
  if (!session) return null;
  if (businessId && session.business_id !== businessId) return null;
  const body = String(text || '').trim().slice(0, 2000);
  if (!body) return null;

  // The name goes on the row: two receptionists replying in one thread have to
  // be two different faces, not one anonymous reception.
  const inserted = db.prepare("INSERT INTO chat_messages (session_id, role, body, channel, status, author) VALUES (?, 'staff', ?, ?, ?, ?)")
    .run(sessionId, body, session.channel === 'whatsapp' ? 'whatsapp' : null, session.channel === 'whatsapp' ? 'pending' : 'local', staffName || null);
  const messageId = Number(inserted.lastInsertRowid);
  db.prepare(
    "UPDATE chat_sessions SET status = 'done', handled_at = datetime('now'), last_staff_reply_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
  ).run(sessionId);
  db.prepare("UPDATE handoffs SET status = 'done' WHERE session_id = ? AND status = 'open'").run(sessionId);
  if (session.customer_phone) ensureCustomer(db, session.business_id, { name: session.customer_name, phone: session.customer_phone });
  return { ok: true, staff_name: staffName || 'الاستقبال', messageId };
}

function markDone(db, sessionId, businessId) {
  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId);
  if (!session) return null;
  if (businessId && session.business_id !== businessId) return null;
  db.prepare("UPDATE chat_sessions SET status = 'done', handled_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(sessionId);
  db.prepare("UPDATE handoffs SET status = 'done' WHERE session_id = ? AND status = 'open'").run(sessionId);
  return { ok: true };
}

// Hand the thread back to the bot: it answers the next patient message again.
function backToBot(db, sessionId, businessId) {
  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId);
  if (!session) return null;
  if (businessId && session.business_id !== businessId) return null;
  db.prepare("UPDATE chat_sessions SET status = 'open', handled_at = NULL, updated_at = datetime('now') WHERE id = ?").run(sessionId);
  db.prepare("UPDATE handoffs SET status = 'done' WHERE session_id = ? AND status = 'open'").run(sessionId);
  db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES (?, 'system', 'رجعت المحادثة للبوت.')").run(sessionId);
  return { ok: true };
}

function openHandoffs(db, businessId) {
  return db.prepare(
    `SELECT h.*, b.name AS clinic_name FROM handoffs h JOIN businesses b ON b.id = h.business_id
      WHERE h.status = 'open' AND (? IS NULL OR h.business_id = ?) ORDER BY h.id DESC`
  ).all(businessId, businessId);
}

module.exports = {
  digits,
  phoneKey,
  samePhone,
  ensureCustomer,
  customerFor,
  visitsOf,
  conversationsOfPhone,
  listCustomers,
  getCustomer,
  updateCustomer,
  listConversations,
  getConversation,
  addStaffReply,
  markDone,
  backToBot,
  openHandoffs,
  needsAttention,
  lastMessages,
  CUSTOMER_FIELDS,
};
