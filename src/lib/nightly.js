'use strict';
// The one message a clinic gets when it opens.
//
// Not a 2am alert: there is nobody at the desk at 2am, and the human confirms
// in the morning anyway. What the owner needs at opening is three numbers - how
// many conversations came in overnight, how many bookings are waiting to be
// confirmed, and how many patients are waiting on a person - and then the list
// is where the work happens.
//
// Nothing happened overnight means nothing is sent. A daily "0 conversations"
// trains people to ignore the one morning it matters.

const overnight = require('./overnight');
const notifications = require('./notifications');
const whatsapp = require('./whatsapp');
const { nowParts, toMinutes, weekdayOf } = require('./time');

// The digest goes out in the first stretch after the doors open, and once a day.
const WINDOW_MINUTES = 10;

const digits = (value) => String(value || '').replace(/\D/g, '');

// When the clinic opens today: the earliest hour any active doctor starts. No
// hours recorded means no opening, and no message.
function openingToday(db, businessId, weekday) {
  const row = db.prepare(
    `SELECT MIN(h.start_time) AS open
       FROM doctor_hours h JOIN doctors d ON d.id = h.doctor_id
      WHERE d.business_id = ? AND d.active = 1 AND h.weekday = ?`
  ).get(businessId, weekday);
  return (row && row.open) || null;
}

// The owner's own number. The clinic's notification number comes first because
// that is the one the owner typed for this purpose; otherwise the owner contact.
function target(db, businessId) {
  const st = notifications.settings(db, businessId);
  const owner = notifications.ownerOf(db, businessId);
  const fromSettings = digits(st.notify_phone);
  const fromOwner = digits(owner && owner.phone);
  return {
    phone: fromSettings || fromOwner || null,
    source: fromSettings ? 'settings' : (fromOwner ? 'owner' : null),
    ownerName: (owner && owner.name) || null,
  };
}

function templateName(db, businessId) {
  return whatsapp.templates(db, businessId).night;
}

// The three numbers, each a real query: conversations over the closed stretch,
// every booking still waiting for a human to confirm it, and every patient
// sitting in a conversation marked as needing one.
function figures(db, businessId, win) {
  const base = (win && overnight.counts(db, businessId, win)) || { conversations: 0 };
  const held = db.prepare(
    `SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND status = 'pending'`
  ).get(businessId).c;
  const waiting = db.prepare(
    "SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'needs'"
  ).get(businessId).c;
  return { conversations: base.conversations || 0, held, waiting };
}

// What the owner reads. The list is named because that is where the work is.
function message(biz, figs) {
  return [
    `صباح الخير، هذا اللي صار في ${biz.name} وأنت مسكّر:`,
    `• محادثات: ${figs.conversations}`,
    `• حجوزات بانتظار التأكيد: ${figs.held}`,
    `• مرضى بانتظار موظف: ${figs.waiting}`,
    '',
    'القائمة كاملة في بوت ستوديو.',
  ].join('\n');
}

// The template body the clinic approves, with the numbers in the order the
// screen documents: the clinic, conversations, bookings, patients.
function templateParams(biz, figs) {
  return [biz.name || '', String(figs.conversations), String(figs.held), String(figs.waiting)];
}

function templateText(biz, figs) {
  return `صباح الخير، هذا ملخص الليلة في ${biz.name}: محادثات ${figs.conversations}، ` +
    `حجوزات بانتظار التأكيد ${figs.held}، مرضى بانتظار موظف ${figs.waiting}.`;
}

function lastDigest(db, businessId) {
  return db.prepare('SELECT * FROM nightly_digests WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(businessId) || null;
}

// One sweep: every clinic that has just opened, once a day.
async function runDue(db, options) {
  const opts = options || {};
  const out = [];
  const businesses = db.prepare('SELECT id, name, timezone FROM businesses ORDER BY id').all();
  for (const biz of businesses) {
    const tz = biz.timezone || 'Asia/Riyadh';
    const parts = opts.parts || nowParts(tz);
    const open = openingToday(db, biz.id, Number(parts.weekday == null ? weekdayOf(parts.date) : parts.weekday));
    if (!open) continue;
    const opensAt = toMinutes(open);
    const nowMinutes = parts.minutes == null ? toMinutes(parts.time) : parts.minutes;
    if (nowMinutes < opensAt || nowMinutes >= opensAt + WINDOW_MINUTES) continue;
    if (db.prepare('SELECT 1 FROM nightly_digests WHERE business_id = ? AND day = ?').get(biz.id, parts.date)) continue;

    const win = overnight.lastClosedWindow(db, biz.id, tz, { now: parts });
    const figs = figures(db, biz.id, win);
    const total = figs.conversations + figs.held + figs.waiting;
    const row = (status, error) => {
      db.prepare(
        `INSERT OR IGNORE INTO nightly_digests (business_id, day, conversations, held, waiting, status, error)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(biz.id, parts.date, figs.conversations, figs.held, figs.waiting, status, error || null);
      out.push({ businessId: biz.id, day: parts.date, status, error: error || null, figures: figs });
    };

    // Nothing happened: no message, and the day is marked so the sweep does not
    // keep looking at it.
    if (!total) { row('skipped_empty'); continue; }

    const who = target(db, biz.id);
    if (!who.phone) { row('no_target'); continue; }
    const template = templateName(db, biz.id);
    if (!template) { row('no_template'); continue; }

    let sent;
    try {
      sent = await whatsapp.sendTemplate(db, biz.id, who.phone, template, templateParams(biz, figs), opts);
    } catch (err) {
      sent = { ok: false, error: String(err.message || err) };
    }
    if (sent && sent.ok) row('sent');
    else {
      const why = (sent && (sent.userMessage || sent.error)) || 'unknown';
      row('failed', why);
      // The digest did not go out: the numbers are still inside the platform,
      // and the clinic should hear that the morning message failed.
      try {
        require('./notifications').emit(db, biz.id, {
          kind: 'system',
          title: 'الملخص الصباحي ما انرسل',
          titleEn: 'The morning summary was not sent',
          body: 'ملخص ' + parts.date + ' ما وصل · السبب: ' + String(why).slice(0, 120)
            + ' · الأرقام محفوظة وتنعرض داخل المنصة.',
          bodyEn: 'The summary for ' + parts.date + ' did not go out · Reason: ' + String(why).slice(0, 120)
            + ' · The numbers are saved and shown inside the platform.',
          href: '/notifications/inbox?tab=system',
        }, { dedupeKey: 'nightly-failed:' + biz.id + ':' + parts.date });
      } catch (err) {
        console.error('[nightly] notice failed: ' + err.message);
      }
    }
  }
  return out;
}

// What the card shows as the message itself: the last digest's own numbers, or
// the night that just ended when nothing has been sent yet. No figures means
// there is no message to show, because there would be nothing to send.
function preview(db, businessId, timezone) {
  const last = lastDigest(db, businessId);
  if (last && (last.conversations + last.held + last.waiting) > 0) {
    return { conversations: last.conversations, held: last.held, waiting: last.waiting, from: 'last' };
  }
  const win = overnight.lastClosedWindow(db, businessId, timezone || 'Asia/Riyadh', {});
  const figs = win ? figures(db, businessId, win) : { conversations: 0, held: 0, waiting: 0 };
  if (figs.conversations + figs.held + figs.waiting > 0) return Object.assign({ from: 'window' }, figs);
  return null;
}

// What the notifications screen says about it, without sending anything.
function state(db, businessId) {
  const who = target(db, businessId);
  const template = templateName(db, businessId);
  const last = lastDigest(db, businessId);
  return {
    phone: who.phone,
    source: who.source,
    template: template || null,
    last,
    ready: Boolean(who.phone && template),
  };
}

module.exports = {
  WINDOW_MINUTES,
  openingToday,
  target,
  templateName,
  figures,
  message,
  templateParams,
  templateText,
  lastDigest,
  preview,
  runDue,
  state,
};
