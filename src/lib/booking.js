'use strict';
const crm = require('./crm');
const notifications = require('./notifications');
const mailEvents = require('./mail/events');
const calendar = require('./calendar');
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
    date, time, source = 'chat', notes = null, nowOverride, patientEmail = null,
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
      `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, patient_email, start_at, end_at, status, source, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`
    ).run(businessId, doctorId, serviceId, patientName, patientPhone,
      patientEmail ? String(patientEmail).trim().toLowerCase() : null, startAt, endAt, source, notes);
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(info.lastInsertRowid);
    const customer = crm.ensureCustomer(db, businessId, { name: patientName, phone: patientPhone });
    notifications.emit(db, businessId, {
      kind: 'booking',
      title: 'حجز جديد مؤكد',
      body: `${patientName} — ${service.name} — ${startAt.slice(0, 10)} ${startAt.slice(11, 16)}`,
      entityType: 'booking',
      entityId: booking.id,
      href: customer && customer.id ? '/customers/' + customer.id : '/waitlist',
      patientName,
      serviceName: service.name,
    }, { dedupeKey: 'booking:' + booking.id, actorStaffId: opts.actorStaffId });
    // The confirmation went out on WhatsApp above, where it always goes. Email is
    // the copy and the reminder, it runs after the booking is safe, and a mail
    // server having a bad morning cannot cost the patient their appointment.
    try {
      mailEvents.bookingCreated(db, businessId, booking);
    } catch (err) {
      console.error('[mail] booking hook failed:', err.message);
    }
    // Same rule for the calendar: the booking is already committed, and the event
    // is a copy of it that can fail on its own.
    try {
      calendar.bookingCreated(db, businessId, booking);
    } catch (err) {
      console.error('[calendar] booking hook failed:', err.message);
    }
    return { ok: true, booking, service, doctor, customer };
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return { ok: false, error: 'slot_taken' };
    throw err;
  }
}

// The patient's own upcoming confirmed appointment, matched on the phone number
// whatever shape it was saved in.
function upcomingForPhone(db, businessId, phone) {
  const key = crm.phoneKey(phone);
  if (!key) return [];
  return db.prepare(
    `SELECT bk.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings bk
       JOIN services s ON s.id = bk.service_id
       JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.business_id = ? AND bk.status = 'confirmed'
      ORDER BY bk.start_at`
  ).all(businessId).filter((row) => crm.phoneKey(row.patient_phone) === key);
}

// Moving an existing appointment instead of making a second one. The row keeps
// its id, the old slot frees, and the new slot has to be genuinely free.
function rescheduleBooking(db, opts) {
  const { businessId, bookingId, doctorId, date, time } = opts || {};
  const row = db.prepare(
    `SELECT bk.*, s.name AS service_name, s.duration_minutes AS duration, d.name AS doctor_name
       FROM bookings bk
       JOIN services s ON s.id = bk.service_id
       JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.id = ? AND bk.business_id = ?`
  ).get(bookingId, businessId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status !== 'confirmed') return { ok: false, error: 'not_confirmed', status: row.status };
  const targetDoctor = doctorId || row.doctor_id;
  const same = targetDoctor === row.doctor_id && `${date} ${time}` === row.start_at;
  if (same) return { ok: true, booking: row, unchanged: true };

  const slots = getSlots(db, {
    businessId, doctorId: targetDoctor, date, durationMinutes: row.duration || 30,
  });
  const slot = slots.find((s) => s.time === time);
  if (!slot) return { ok: false, error: 'slot_unavailable' };

  const startAt = `${date} ${slot.time}`;
  const endAt = `${date} ${slot.end}`;
  try {
    db.prepare('UPDATE bookings SET start_at = ?, end_at = ?, doctor_id = ? WHERE id = ?')
      .run(startAt, endAt, targetDoctor, bookingId);
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return { ok: false, error: 'slot_taken' };
    throw err;
  }
  const moved = db.prepare(
    `SELECT bk.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings bk JOIN services s ON s.id = bk.service_id JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.id = ?`
  ).get(bookingId);
  notifications.emit(db, businessId, {
    kind: 'booking',
    title: 'تأجيل موعد',
    body: `${moved.patient_name} — ${moved.service_name} — من ${row.start_at.slice(0, 16)} إلى ${startAt.slice(0, 16)}`,
    entityType: 'booking',
    entityId: moved.id,
    href: '/bookings',
    patientName: moved.patient_name,
    serviceName: moved.service_name,
  }, { dedupeKey: 'reschedule:' + moved.id + ':' + startAt, actorStaffId: opts.actorStaffId });
  try {
    mailEvents.bookingRescheduled(db, businessId, moved, row);
  } catch (err) {
    console.error('[mail] reschedule hook failed:', err.message);
  }
  try {
    calendar.bookingMoved(db, businessId, moved);
  } catch (err) {
    console.error('[calendar] reschedule hook failed:', err.message);
  }
  return { ok: true, booking: moved, previous: row };
}

function cancelBooking(db, bookingId, businessId, options) {
  const opts = options || {};
  const row = db.prepare('SELECT * FROM bookings WHERE id = ? AND business_id = ?').get(bookingId, businessId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.status !== 'confirmed') return { ok: false, error: 'not_confirmed', status: row.status };
  db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(bookingId);
  notifications.emit(db, row.business_id, {
    kind: 'cancellation',
    title: 'إلغاء موعد',
    body: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)}`,
    entityType: 'booking',
    entityId: bookingId,
    href: '/waitlist',
    patientName: row.patient_name,
  }, { dedupeKey: 'cancellation:' + bookingId, actorStaffId: opts.actorStaffId });
  try {
    mailEvents.bookingCancelled(db, row.business_id, row);
  } catch (err) {
    console.error('[mail] cancel hook failed:', err.message);
  }
  try {
    calendar.bookingCancelled(db, row.business_id, row);
  } catch (err) {
    console.error('[calendar] cancel hook failed:', err.message);
  }

  // The freed slot goes to the waitlist, unless the caller is a bulk cleanup.
  let recovery = null;
  if (!opts.noWaitlist) {
    try {
      const waitlist = require('./waitlist');
      recovery = waitlist.recoverSlot(db, row.business_id, row, opts);
    } catch (err) {
      console.error('[waitlist] recovery failed:', err.message);
      recovery = { ok: false, error: err.message };
    }
  }
  return { ok: true, booking: row, recovery };
}

module.exports = {
  getBusiness, getSlots, nextOpenDays, createBooking, cancelBooking, rescheduleBooking,
  isDayOff, upcomingForPhone,
};
