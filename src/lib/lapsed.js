'use strict';
// Patients the clinic has not seen in a while: the ones worth a phone call.
//
// A visit counts only if the patient was actually expected and the appointment
// is in the past. A cancelled appointment, a no-show and a hold are not visits,
// and a patient with an appointment still to come is not lapsed at all: someone
// already has them on the books.

const ATTENDED = ['confirmed', 'completed'];
const NOT_A_VISIT = ['cancelled', 'canceled', 'no_show', 'pending'];

function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// A date N months back, on the same day of the month.
function monthsAgo(months) {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function daysBetween(fromDate, toDate) {
  const a = Date.parse(fromDate + 'T00:00:00Z');
  const b = Date.parse(toDate + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

// Everyone who ever had a visit that counted, with what we know about it.
function base(db, businessId) {
  return db.prepare(`
    SELECT c.id, c.name, c.phone, c.created_at,
           MAX(b.start_at) AS last_visit,
           COUNT(*) AS visits
    FROM customers c
    JOIN bookings b ON b.business_id = c.business_id
      AND (b.patient_phone = c.phone OR b.patient_phone = c.phone_key)
      AND b.start_at < datetime('now')
      AND b.status IN (${ATTENDED.map(() => '?').join(',')})
    WHERE c.business_id = ?
    GROUP BY c.id`).all(...ATTENDED, businessId);
}

// The doctor and the service this patient comes for most often.
function usual(db, businessId, customerId, column) {
  const table = column === 'doctor' ? 'doctors' : 'services';
  const fk = column === 'doctor' ? 'doctor_id' : 'service_id';
  const row = db.prepare(`
    SELECT t.name, COUNT(*) AS n
    FROM bookings b JOIN ${table} t ON t.id = b.${fk}
    WHERE b.business_id = ? AND b.status IN (${ATTENDED.map(() => '?').join(',')})
      AND (b.patient_phone = (SELECT phone FROM customers WHERE id = ?)
           OR b.patient_phone = (SELECT phone_key FROM customers WHERE id = ?))
    GROUP BY t.id ORDER BY n DESC, t.name LIMIT 1`).all(businessId, ...ATTENDED, customerId, customerId)[0];
  return row ? row.name : null;
}

function upcoming(db, businessId, customerId) {
  const row = db.prepare(`
    SELECT 1 FROM bookings
    WHERE business_id = ? AND start_at >= datetime('now')
      AND status NOT IN ('cancelled', 'canceled')
      AND (patient_phone = (SELECT phone FROM customers WHERE id = ?)
           OR patient_phone = (SELECT phone_key FROM customers WHERE id = ?))
    LIMIT 1`).get(businessId, customerId, customerId);
  return Boolean(row);
}

// The list. `since` is the date the clinic picks: nobody who came on or after it
// is lapsed, and the default is six months back.
function list(db, businessId, opts = {}) {
  const since = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.since || '')) ? String(opts.since) : monthsAgo(6);
  const doctorId = Number(opts.doctorId || 0) || null;
  const serviceId = Number(opts.serviceId || 0) || null;
  const rows = [];
  for (const row of base(db, businessId)) {
    const lastDate = String(row.last_visit || '').slice(0, 10);
    if (!lastDate || lastDate >= since) continue;
    if (upcoming(db, businessId, row.id)) continue;
    const doctor = usual(db, businessId, row.id, 'doctor');
    const service = usual(db, businessId, row.id, 'service');
    if (doctorId && usualId(db, businessId, row.id, 'doctor') !== doctorId) continue;
    if (serviceId && usualId(db, businessId, row.id, 'service') !== serviceId) continue;
    rows.push({
      id: row.id,
      name: row.name || (lang === 'en' ? 'No name' : 'بدون اسم'),
      phone: row.phone,
      lastVisit: lastDate,
      visits: row.visits,
      daysAway: daysBetween(lastDate, today()),
      doctor,
      service,
    });
  }
  rows.sort((a, b) => (a.lastVisit < b.lastVisit ? -1 : a.lastVisit > b.lastVisit ? 1 : 0));
  return { since, rows, doctorId, serviceId };
}

function usualId(db, businessId, customerId, column) {
  const fk = column === 'doctor' ? 'doctor_id' : 'service_id';
  const row = db.prepare(`
    SELECT b.${fk} AS id, COUNT(*) AS n
    FROM bookings b
    WHERE b.business_id = ? AND b.status IN (${ATTENDED.map(() => '?').join(',')})
      AND (b.patient_phone = (SELECT phone FROM customers WHERE id = ?)
           OR b.patient_phone = (SELECT phone_key FROM customers WHERE id = ?))
    GROUP BY b.${fk} ORDER BY n DESC LIMIT 1`).all(businessId, ...ATTENDED, customerId, customerId)[0];
  return row ? row.id : null;
}

// The sentence under the number: what it counts, and what it leaves out.
function sentence(result, lang) {
  if (lang === 'en') {
    return 'Patients whose last recorded visit was before ' + result.since
      + ', with no appointment coming up at the clinic. Not counted: anyone whose visits were all canceled or no-show, anyone who has never visited, and anyone with an upcoming appointment.';
  }
  return 'مرضى آخر زيارة مسجّلة لهم كانت قبل ' + result.since
    + '، وما عندهم موعد جاي في العيادة. ما ينحسبوش: اللي كل زياراتهم ملغاة أو ما حضروش، واللي لسه ما زاروا ولا مرة، واللي عنده موعد قادم.';
}

module.exports = { list, sentence, monthsAgo, today, ATTENDED, NOT_A_VISIT };
