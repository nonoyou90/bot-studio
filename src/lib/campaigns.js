'use strict';
// Campaigns: build a segment from real data, show the real count, compose an
// Arabic message with placeholders, send it through the same channel layer as
// everything else, and respect opt-out, quiet hours and one message per patient
// per day.

const bot = require('./bot');
const whatsapp = require('./whatsapp');
const automations = require('./automations');
const { nowParts } = require('./time');
const optout = require('./optout');
const waWindow = require('./waWindow');
const consent = require('./consent');

const STOP_WORDS = optout.STOP_WORDS;
const isStopMessage = optout.isStopMessage;
const isOptedOut = optout.isOptedOut;
const optOut = optout.optOut;
const optIn = optout.optIn;
const optOuts = optout.optOuts;
const digits = optout.digits;
const phoneKey = optout.key;

// A segment is a plain filter object; the count always comes from the database.
// A booking that will not happen. A cancelled appointment is not an appointment.
const NOT_UPCOMING = new Set(['canceled', 'cancelled', 'no_show', 'noshow', 'completed', 'done', 'attended']);

function msOf(value) {
  if (value == null) return Date.now();
  if (typeof value === 'number') return value;
  const s = String(value);
  if (!s) return NaN;
  return Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
}

function segment(db, businessId, filters) {
  const f = filters || {};
  const rows = db.prepare('SELECT * FROM customers WHERE business_id = ? ORDER BY id').all(businessId);
  const out = [];

  // Two reads for the whole clinic instead of two per patient: the page asks
  // for this count several times, and each patient used to cost its own query.
  const visitsByKey = new Map();
  const visitRows = db.prepare(
    'SELECT start_at, service_id, status, patient_phone FROM bookings WHERE business_id = ? ORDER BY start_at DESC'
  ).all(businessId);
  for (const visit of visitRows) {
    const k = phoneKey(visit.patient_phone);
    if (!k) continue;
    if (!visitsByKey.has(k)) visitsByKey.set(k, []);
    visitsByKey.get(k).push(visit);
  }
  const optedOutKeys = new Set(optOuts(db, businessId).map((row) => row.phone));

  for (const row of rows) {
    const visits = visitsByKey.get(phoneKey(row.phone)) || [];

    if (f.tag) {
      const tags = String(row.tags || '').toLowerCase();
      if (!tags.includes(String(f.tag).toLowerCase())) continue;
    }
    if (f.serviceId) {
      if (!visits.some((v) => Number(v.service_id) === Number(f.serviceId))) continue;
    }
    if (f.noShow) {
      if (!visits.some((v) => v.status === 'canceled' || v.status === 'cancelled' || v.status === 'no_show')) continue;
    }
    // Someone with an appointment in the next N days. This is the only filter
    // that reads the appointment itself, so it is the only one where a patient
    // cancelling takes her out of the audience on her own.
    if (f.upcomingDays) {
      const days = Number(f.upcomingDays);
      const from = msOf(f.now);
      const to = from + days * 86400000;
      const hasUpcoming = visits.some((v) => {
        if (NOT_UPCOMING.has(String(v.status || ''))) return false;
        const at = msOf(v.start_at);
        return Number.isFinite(at) && at >= from && at <= to;
      });
      if (!hasUpcoming) continue;
    }
    if (f.noVisitDays) {
      const days = Number(f.noVisitDays);
      const last = visits.find((v) => v.status === 'confirmed');
      const reference = last ? last.start_at : row.created_at;
      const ms = Date.parse(String(reference).replace(' ', 'T') + 'Z');
      if (!Number.isFinite(ms)) continue;
      if (Date.now() - ms < days * 86400000) continue;
    }
    out.push({
      customerId: row.id,
      name: row.name,
      phone: row.phone,
      tags: row.tags,
      lastVisit: visits.length ? visits[0].start_at : null,
      optedOut: optedOutKeys.has(phoneKey(row.phone)),
    });
  }

  return { filters: f, count: out.length, rows: out };
}

function render(message, vars) {
  return String(message || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key) => {
    const value = (vars || {})[key];
    return value == null ? '' : String(value);
  });
}

function create(db, businessId, body, actor) {
  const data = body || {};
  const name = String(data.name || '').trim().slice(0, 120);
  const message = String(data.message || '').trim().slice(0, 900);
  if (!name || !message) return null;
  const filters = {
    tag: String(data.tag || '').trim() || null,
    noVisitDays: Number(data.noVisitDays) > 0 ? Number(data.noVisitDays) : null,
    serviceId: Number(data.serviceId) > 0 ? Number(data.serviceId) : null,
    noShow: String(data.noShow || '') === '1',
    upcomingDays: Number(data.upcomingDays) > 0 ? Number(data.upcomingDays) : null,
  };
  const info = db.prepare(
    'INSERT INTO campaigns (business_id, name, message, segment, status, scheduled_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(
    businessId, name, message, JSON.stringify(filters),
    String(data.scheduled_at || '').trim() ? 'scheduled' : 'draft',
    String(data.scheduled_at || '').trim() || null,
    actor || null
  );
  return get(db, businessId, info.lastInsertRowid);
}

function list(db, businessId) {
  return db.prepare('SELECT * FROM campaigns WHERE business_id = ? ORDER BY id DESC').all(businessId);
}

function get(db, businessId, id) {
  const row = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
  if (!row || row.business_id !== businessId) return null;
  let filters = {};
  try {
    filters = JSON.parse(row.segment || '{}');
  } catch (err) {
    filters = {};
  }
  return Object.assign({}, row, { filters });
}

function targets(db, campaignId) {
  return db.prepare('SELECT * FROM campaign_targets WHERE campaign_id = ? ORDER BY id').all(campaignId);
}

function results(db, businessId, id) {
  const campaign = get(db, businessId, id);
  if (!campaign) return null;
  const sessions = db.prepare('SELECT id, customer_phone FROM chat_sessions WHERE business_id = ?').all(businessId);
  const rows = targets(db, campaign.id).map((row) => {
    // Only a patient who was actually sent the message can have replied to it.
    // A skipped patient kept writing to the clinic for their own reasons, and
    // counting that as an answer to a message they never got reads as a reply
    // next to «Skipped».
    if (row.status !== 'sent') return Object.assign({}, row, { replied: false });
    const mine = sessions.filter((s) => phoneKey(s.customer_phone) === phoneKey(row.phone)).map((s) => s.id);
    let replied = 0;
    for (const sessionId of mine) {
      replied += db.prepare(
        "SELECT COUNT(*) c FROM chat_messages WHERE session_id = ? AND role = 'user' AND created_at >= ?"
      ).get(sessionId, row.created_at).c;
    }
    return Object.assign({}, row, { replied: replied > 0 });
  });
  return {
    campaign,
    rows,
    counts: {
      sent: rows.filter((r) => r.status === 'sent').length,
      failed: rows.filter((r) => r.status === 'failed').length,
      skipped: rows.filter((r) => r.status === 'skipped').length,
      replied: rows.filter((r) => r.replied).length,
      optedOut: rows.filter((r) => r.status === 'skipped' && /opt/i.test(String(r.error || ''))).length,
    },
  };
}

function sentToPhoneToday(db, businessId, phone) {
  const count = db.prepare(
    `SELECT COUNT(*) c FROM campaign_targets
      WHERE business_id = ? AND phone_key = ?
        AND status = 'sent' AND date(created_at) = date('now')`
  ).get(businessId, phoneKey(phone)).c;
  return count > 0;
}

// Sends a campaign now. Nothing is marked until it is really handled, so a
// campaign blocked by quiet hours can go out later.
async function send(db, businessId, id, options) {
  const opts = options || {};
  const campaign = get(db, businessId, id);
  if (!campaign) return { ok: false, error: 'campaign_not_found' };
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return { ok: false, error: 'business_not_found' };

  const parts = nowParts(biz.timezone || 'Asia/Riyadh');
  if (automations.isQuiet(parts.time, biz.quiet_start || '22:00', biz.quiet_end || '07:00')) {
    return { ok: false, error: 'quiet_hours', message: 'الحين ساعات هدوء، ما أرسلنا شي. جرّب بعد 07:00.' };
  }

  const seg = segment(db, businessId, campaign.filters);
  const summary = { sent: 0, failed: 0, skipped: 0, results: [] };

  for (const row of seg.rows) {
    if (isOptedOut(db, businessId, row.phone)) {
      db.prepare('INSERT INTO campaign_targets (campaign_id, business_id, phone, phone_key, name, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(campaign.id, businessId, row.phone, phoneKey(row.phone), row.name, 'skipped', 'opted_out');
      summary.skipped += 1;
      continue;
    }
    // A marketing message needs a yes on record that covers marketing. Silence is
    // not a yes, and neither is a booking: that one covers service messages only.
    const agreed = consent.state(db, businessId, row.phone);
    const coversMarketing = agreed.state === consent.GRANTED
      && (agreed.scope === consent.SCOPE.marketing || agreed.scope === consent.SCOPE.both);
    if (!coversMarketing) {
      db.prepare('INSERT INTO campaign_targets (campaign_id, business_id, phone, phone_key, name, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(campaign.id, businessId, row.phone, phoneKey(row.phone), row.name, 'skipped', 'no_consent');
      summary.skipped += 1;
      continue;
    }
    // Free text on WhatsApp is only allowed within 24 hours of the patient's own
    // last message. Outside it the send is refused here, with the reason kept on
    // the target, instead of going out and being rejected by Meta.
    const win = waWindow.state(db, businessId, row.phone);
    if (!win.open) {
      db.prepare('INSERT INTO campaign_targets (campaign_id, business_id, phone, phone_key, name, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(campaign.id, businessId, row.phone, phoneKey(row.phone), row.name, 'skipped', 'outside_window');
      summary.skipped += 1;
      continue;
    }
    if (sentToPhoneToday(db, businessId, row.phone)) {
      db.prepare('INSERT INTO campaign_targets (campaign_id, business_id, phone, phone_key, name, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(campaign.id, businessId, row.phone, phoneKey(row.phone), row.name, 'skipped', 'daily_cap');
      summary.skipped += 1;
      continue;
    }

    const text = render(campaign.message, { name: row.name || 'هلا بك', clinic: biz.name });
    const thread = automations.threadFor(db, businessId, row.phone, row.name);
    if (thread) bot.addMessage(db, thread.id, 'bot', text);
    const out = await whatsapp.sendToCustomer(db, businessId, row.phone, text, opts);
    const delivered = (out && out.ok) || (out && out.error === 'not_connected');
    db.prepare('INSERT INTO campaign_targets (campaign_id, business_id, phone, phone_key, name, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(campaign.id, businessId, row.phone, phoneKey(row.phone), row.name, delivered ? 'sent' : 'failed', delivered ? null : (out && out.error) || 'unknown');
    if (delivered) summary.sent += 1;
    else summary.failed += 1;
  }

  db.prepare("UPDATE campaigns SET status = 'sent', sent_at = datetime('now') WHERE id = ?").run(campaign.id);
  summary.ok = true;
  return summary;
}

// Scheduled campaigns go out when their time arrives (checked by the sweep).
async function runDue(db) {
  const rows = db.prepare(
    "SELECT * FROM campaigns WHERE status = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= datetime('now') ORDER BY id LIMIT 5"
  ).all();
  const summary = { campaigns: 0, sent: 0, failed: 0 };
  for (const row of rows) {
    const out = await send(db, row.business_id, row.id, {});
    summary.campaigns += 1;
    if (out && out.ok) {
      summary.sent += out.sent;
      summary.failed += out.failed;
    }
  }
  return summary;
}

module.exports = {
  STOP_WORDS,
  isStopMessage,
  isOptedOut,
  optOut,
  optIn,
  optOuts,
  segment,
  render,
  create,
  runDue,
  list,
  get,
  targets,
  results,
  send,
};
