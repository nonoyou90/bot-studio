'use strict';
const crm = require('./crm');
const { nowParts, weekdayOf, toMinutes, fromMinutes } = require('./time');

function getBusiness(db, businessId) {
  return db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
}

function isDayOff(db, businessId, doctorId, date) {
  const row = db.prepare(
    `SELECT 1 FROM days_off
      WHERE business_id = ? AND date = ? AND (doctor_id IS NULL OR doctor_id = ?)
      LIMIT 1`
  ).get(businessId, date, doctorId || 0);
  return !!row;
}

function bookingsOn(db, doctorId, date) {
  return db.prepare(
    `SELECT start_at, end_at FROM bookings
      WHERE doctor_id = ? AND status = 'confirmed' AND start_at LIKE ?`
  ).all(doctorId, date + ' %');
}

// Free slots for one doctor on one date. Times are clinic-local 'HH:MM'.
function getSlots(db, { businessId, doctorId, date, durationMinutes, nowOverride }) {
  const biz = getBusiness(db, businessId);
  if (!biz) return [];
  const now = nowOverride
    ? { date: nowOverride.date, minutes: toMinutes(nowOverride.time) }
    : nowParts(biz.timezone);
  if (!date || date < now.date) return [];
  if (isDayOff(db, businessId, doctorId, date)) return [];

  const duration = Math.max(5, Number(durationMinutes) || 30);
  const hours = db.prepare(
    'SELECT start_time, end_time FROM doctor_hours WHERE doctor_id = ? AND weekday = ? ORDER BY start_time'
  ).all(doctorId, weekdayOf(date));

  const busy = bookingsOn(db, doctorId, date).map((b) => ({
    start: toMinutes(b.start_at.slice(11, 16)),
    end: toMinutes(b.end_at.slice(11, 16)),
  }));

  const slots = [];
  for (const range of hours) {
    const open = toMinutes(range.start_time);
    const close = toMinutes(range.end_time);
    if (open == null || close == null) continue;
    for (let m = open; m + duration <= close; m += duration) {
      if (date === now.date && m <= now.minutes) continue;
      const overlaps = busy.some((b) => m < b.end && m + duration > b.start);
      if (overlaps) continue;
      slots.push({ time: fromMinutes(m), end: fromMinutes(m + duration) });
    }
  }
  slots.sort((a, b) => a.time.localeCompare(b.time));
  return slots;
}

function nextOpenDays(db, { businessId, doctorId, durationMinutes, count, nowOverride }) {
  const biz = getBusiness(db, businessId);
  const now = nowOverride || nowParts(biz.timezone);
  const out = [];
  for (let i = 0; i < 30 && out.length < (count || 3); i++) {
    const d = new Date(now.date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    const slots = getSlots(db, { businessId, doctorId, date, durationMinutes, nowOverride });
    if (slots.length) out.push({ date, slots });
  }
  return out;
}

function createBooking(db, opts) {
  const {
    businessId, doctorId, serviceId, patientName, patientPhone,
    date, time, source = 'chat', notes = null, nowOverride,
  } = opts;

  const service = db.prepare('SELECT * FROM services WHERE id = ? AND business_id = ?').get(serviceId, businessId);
  if (!service || !service.active) return { ok: false, error: 'service_not_found' };
  const doctor = db.prepare('SELECT * FROM doctors WHERE id = ? AND business_id = ?').get(doctorId, businessId);
  if (!doctor || !doctor.active) return { ok: false, error: 'doctor_not_found' };

  const slots = getSlots(db, {
    businessId, doctorId, date, durationMinutes: service.duration_minutes, nowOverride,
  });
  const slot = slots.find((s) => s.time === time);
  if (!slot) return { ok: false, error: 'slot_unavailable' };

  const startAt = `${date} ${slot.time}`;
  const endAt = `${date} ${slot.end}`;
  try {
    const info = db.prepare(
      `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`
    ).run(businessId, doctorId, serviceId, patientName, patientPhone, startAt, endAt, source, notes);
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(info.lastInsertRowid);
    const customer = crm.ensureCustomer(db, businessId, { name: patientName, phone: patientPhone });
    return { ok: true, booking, service, doctor, customer };
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return { ok: false, error: 'slot_taken' };
    throw err;
  }
}

function cancelBooking(db, bookingId, businessId) {
  const row = db.prepare('SELECT * FROM bookings WHERE id = ? AND business_id = ?').get(bookingId, businessId);
  if (!row) return { ok: false, error: 'not_found' };
  db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(bookingId);
  return { ok: true };
}

module.exports = { getBusiness, getSlots, nextOpenDays, createBooking, cancelBooking, isDayOff };
