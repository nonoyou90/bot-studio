'use strict';
// What a booking does to email.
//
// Three rules decide everything here. Email is the extra copy, never the
// confirmation itself: the WhatsApp message the bot already sends stays the
// primary one. Nothing in this file can fail a booking - the booking has already
// been written by the time any of it runs, and every failure becomes a row on the
// booking rather than an exception. And the patient's address is optional: a
// booking with only a phone is a complete booking.

const mail = require('./index');
const queue = require('./queue');
const integrations = require('../integrations');
const { toInstant } = require('../time');

// The callers are synchronous and must stay that way, so the work runs behind
// them. Tests wait on it through settled().
const inflight = new Set();

function track(promise) {
  inflight.add(promise);
  const done = () => inflight.delete(promise);
  promise.then(done, done);
  return promise;
}

async function settled() {
  while (inflight.size) {
    await Promise.all(Array.from(inflight).map((p) => p.catch(() => {})));
  }
}

function emailOf(booking) {
  const value = String((booking && booking.patient_email) || '').trim();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ? value : null;
}

// What the clinic has set up, and what it wants.
function settings(db, businessId) {
  const row = integrations.active(db, businessId, 'email');
  if (!row) return { enabled: false, notify: false, notify_address: null, reminder_hours: 24 };
  const meta = row.meta || {};
  const hours = Number(meta.reminder_hours);
  return {
    enabled: true,
    notify: meta.notify !== false,
    notify_address: meta.notify_address || row.account || (row.secret && row.secret.from_address) || null,
    reminder_hours: Number.isFinite(hours) && hours > 0 ? hours : 24,
  };
}

function label(booking) {
  const start = String((booking && booking.start_at) || '');
  return start.length >= 16 ? start.slice(0, 10) + ' ' + start.slice(11, 16) : start;
}

// The shape the templates take. Names and prices are read now, so a message sent
// an hour later says what the clinic says now.
function shape(db, businessId, booking) {
  const svc = db.prepare('SELECT name, price FROM services WHERE id = ?').get(booking.service_id) || {};
  const doc = db.prepare('SELECT name FROM doctors WHERE id = ?').get(booking.doctor_id) || {};
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId) || {};
  const sourceLabels = { chat: 'المحادثة', staff: 'الاستقبال', waitlist: 'قائمة الانتظار', portal: 'بوابة المريض' };
  return {
    business: { name: biz.name, address: biz.address, city: biz.city, phone: biz.phone },
    patientName: booking.patient_name,
    booking: {
      id: booking.id,
      patient_name: booking.patient_name,
      patient_phone: booking.patient_phone,
      service_name: svc.name || '',
      doctor_name: doc.name || '',
      when_label: label(booking),
      price_label: svc.price ? require('../money').fmt(svc.price, biz.currency, 'ar') : '',
      source: booking.source,
      source_label: sourceLabels[booking.source] || booking.source || '',
    },
  };
}

function setState(db, bookingId, state, error) {
  try {
    db.prepare('UPDATE bookings SET email_state = ?, email_error = ? WHERE id = ?')
      .run(String(state), error == null ? null : String(error).slice(0, 300), Number(bookingId));
  } catch (err) {
    // A state we cannot write must not become the caller's problem either.
  }
}

async function sendPatient(db, businessId, booking, kind, data) {
  const to = emailOf(booking);
  if (!to) return null;
  setState(db, booking.id, 'pending', null);
  const res = await mail.send(db, businessId, kind, to, data);
  setState(db, booking.id, res.ok ? 'sent' : 'failed', res.ok ? null : res.error);
  return res;
}

function reminderKey(booking) {
  return 'reminder:' + booking.id + ':' + String(booking.start_at);
}

// The reminder is a row with a due time, not a timer: see queue.js.
function scheduleReminder(db, businessId, booking) {
  const conf = settings(db, businessId);
  if (!conf.enabled || !emailOf(booking)) return null;
  const biz = db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(businessId) || {};
  const start = toInstant(booking.start_at, biz.timezone || 'UTC');
  if (!start) return null;
  const due = new Date(Date.parse(start) - conf.reminder_hours * 3600 * 1000).toISOString();
  if (Date.parse(due) <= Date.now()) return null; // too late to be a reminder
  return queue.schedule(db, businessId, 'booking_reminder', reminderKey(booking), emailOf(booking),
    { booking: shape(db, businessId, booking).booking, patientName: booking.patient_name }, due);
}

function bookingCreated(db, businessId, booking) {
  return track((async () => {
    const conf = settings(db, businessId);
    const data = shape(db, businessId, booking);
    const jobs = [];
    if (conf.notify && conf.notify_address) {
      jobs.push(mail.send(db, businessId, 'clinic_new_booking', conf.notify_address, data));
    }
    if (emailOf(booking)) {
      jobs.push(sendPatient(db, businessId, booking, 'booking_confirmation', data));
      scheduleReminder(db, businessId, booking);
    } else if (!conf.notify || !conf.notify_address) {
      setState(db, booking.id, 'off', null);
    }
    await Promise.all(jobs);
  })());
}

function bookingRescheduled(db, businessId, booking, previous) {
  return track((async () => {
    queue.cancel(db, reminderKey(previous || booking));
    const data = shape(db, businessId, booking);
    if (emailOf(booking)) {
      setState(db, booking.id, 'pending', null);
      const res = await mail.send(db, businessId, 'booking_confirmation', emailOf(booking), data);
      setState(db, booking.id, res.ok ? 'sent' : 'failed', res.ok ? null : res.error);
      scheduleReminder(db, businessId, booking);
    }
  })());
}

function bookingCancelled(db, businessId, booking) {
  return track((async () => {
    queue.cancel(db, reminderKey(booking));
    if (emailOf(booking)) {
      const data = shape(db, businessId, booking);
      setState(db, booking.id, 'pending', null);
      const res = await mail.send(db, businessId, 'booking_cancelled', emailOf(booking), data);
      setState(db, booking.id, res.ok ? 'sent' : 'failed', res.ok ? null : res.error);
    }
  })());
}

module.exports = {
  bookingCreated, bookingRescheduled, bookingCancelled, settled,
  settings, shape, emailOf, reminderKey, scheduleReminder,
};
