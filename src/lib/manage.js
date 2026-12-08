'use strict';
// The link a patient gets with their confirmation: one address that opens the
// appointment and lets them cancel it or move it to another free slot, with no
// login and no app to install.
//
// The address carries the booking id and the clinic id, signed with the
// deployment's key. A guessed id fails the signature, so the page can only ever
// show the appointment whose link was actually handed out.
const secrets = require('./secrets');
const { BRAND } = require('./brand');
const { nowParts, toMinutes } = require('./time');

// Only an address a patient's phone can actually open is worth sending. The
// connect wizard saves the address Meta calls back on, which is the same public
// address; without one the message keeps the shape it had before, because a
// localhost link in a WhatsApp message is worse than no link.
function publicBase(raw) {
  const value = String(raw || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(value)) return '';
  if (/localhost|127\.0\.0\.1|\.local$/i.test(value)) return '';
  return value;
}

function baseFor(db, businessId) {
  let saved = '';
  try {
    const row = db.prepare(
      "SELECT public_base FROM channels WHERE business_id = ? AND kind = 'whatsapp' AND public_base IS NOT NULL ORDER BY id DESC LIMIT 1"
    ).get(businessId);
    saved = row && row.public_base ? row.public_base : '';
  } catch (err) {
    saved = '';
  }
  return publicBase(saved) || publicBase(BRAND.base);
}

function payload(booking) {
  return Buffer.from('b' + booking.business_id + '.' + booking.id, 'utf8').toString('base64url');
}

function token(booking) {
  const body = payload(booking);
  return body + '.' + secrets.sign(body);
}

// The ids inside a token, or null when the signature does not hold.
function ids(raw) {
  const text = String(raw || '');
  const dot = text.indexOf('.');
  if (dot < 1 || dot === text.length - 1) return null;
  const body = text.slice(0, dot);
  if (!secrets.signedEqual(secrets.sign(body), text.slice(dot + 1))) return null;
  let plain = '';
  try {
    plain = Buffer.from(body, 'base64url').toString('utf8');
  } catch (err) {
    return null;
  }
  const m = /^b(\d+)\.(\d+)$/.exec(plain);
  if (!m) return null;
  return { businessId: Number(m[1]), bookingId: Number(m[2]) };
}

function find(db, raw) {
  const id = ids(raw);
  if (!id) return null;
  return db.prepare(
    `SELECT bk.*, s.name AS service_name, s.duration_minutes AS duration, s.price AS price, d.name AS doctor_name
       FROM bookings bk
       JOIN services s ON s.id = bk.service_id
       JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.id = ? AND bk.business_id = ?`
  ).get(id.bookingId, id.businessId) || null;
}

function link(db, booking) {
  const base = baseFor(db, booking.business_id);
  if (!base) return '';
  return base + '/a/' + token(booking);
}

// The line the bot adds to a confirmation, or nothing when there is no public
// address to build it on.
function line(db, booking) {
  const url = link(db, booking);
  if (!url) return '';
  return 'تقدر تلغي أو تأجل موعدك من هنا:\n' + url;
}

// How long before the appointment the patient's own link stops changing it. The
// owner sets it; zero, the default, means the link keeps working until the
// appointment starts.
function cutoffMinutes(biz) {
  const value = Number(biz && biz.change_cutoff_minutes);
  return Number.isFinite(value) && value > 0 ? Math.min(10080, Math.round(value)) : 0;
}

// Whether the patient may still cancel or move this appointment right now.
function changeWindow(biz, booking, nowOverride) {
  const now = nowOverride || nowParts(biz.timezone);
  const date = String(booking.start_at).slice(0, 10);
  const minutes = toMinutes(String(booking.start_at).slice(11, 16));
  if (date < now.date || (date === now.date && minutes <= now.minutes)) {
    return { open: false, reason: 'past' };
  }
  if (!['confirmed', 'pending'].includes(booking.status)) {
    return { open: false, reason: booking.status === 'cancelled' ? 'cancelled' : 'closed' };
  }
  const cutoff = cutoffMinutes(biz);
  if (cutoff > 0) {
    const days = (Date.parse(date + 'T00:00:00Z') - Date.parse(now.date + 'T00:00:00Z')) / 60000;
    const left = days + (minutes - now.minutes);
    if (left < cutoff) return { open: false, reason: 'cutoff', cutoff };
  }
  return { open: true };
}

module.exports = { token, ids, find, link, line, baseFor, cutoffMinutes, changeWindow };
