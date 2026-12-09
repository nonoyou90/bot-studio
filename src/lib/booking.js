'use strict';
const crm = require('./crm');
const notifications = require('./notifications');
const mailEvents = require('./mail/events');
const calendar = require('./calendar');
const webhooks = require('./webhooks');
const crypto = require('crypto');
const { nowParts, weekdayOf, toMinutes, fromMinutes, formatDateAr, formatTimeAr, addDays } = require('./time');
const manage = require('./manage');
const consent = require('./consent');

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

// A booking made while the clinic is shut is a hold: the slot is kept, the
// patient is told a staff member will confirm it in the morning, and nothing
// counts it as a promise until a person says so.
const HELD = 'pending';

// Is the clinic shut right now? A booking taken then is a hold: nobody is at
// the desk to promise it, so the patient gets "we will confirm in the morning"
// and the slot is kept until a person says yes.
function closedNow(db, businessId) {
  const botconfig = require('./botconfig');
  const biz = getBusiness(db, businessId);
  if (!biz) return false;
  const now = botconfig.isOpenNow(db, businessId, biz.timezone);
  return Boolean(now && now.known && !now.open);
}

function bookingsOn(db, doctorId, date) {
  return db.prepare(
    `SELECT start_at, end_at FROM bookings
      WHERE doctor_id = ? AND status IN ('confirmed', 'pending') AND start_at LIKE ?`
  ).all(doctorId, date + ' %');
}

// What the clinic's own hours allow on a date. null means shut: a closed day,
// a holiday, or hours that leave no room. A clinic that never saved hours has no
// bound to apply, so the doctor's hours stand alone.
function clinicWindow(db, businessId, date) {
  const row = db.prepare(
    'SELECT is_open, start_time, end_time FROM business_hours WHERE business_id = ? AND weekday = ?'
  ).get(businessId, weekdayOf(date));
  const any = db.prepare('SELECT 1 x FROM business_hours WHERE business_id = ? LIMIT 1').get(businessId);
  if (!row) return any ? null : { open: 0, close: 24 * 60 };
  if (!Number(row.is_open)) return null;
  const open = toMinutes(row.start_time);
  const close = toMinutes(row.end_time);
  if (open == null || close == null || close <= open) return null;
  return { open, close };
}

// The guard the screens cannot break: a doctor's hours have to sit inside the
// clinic's hours. Anything else offers appointments when the door is locked.
function hoursOutsideClinic(db, businessId) {
  const out = [];
  const biz = db.prepare('SELECT * FROM business_hours WHERE business_id = ?').all(businessId);
  if (!biz.length) return out;
  const byDay = {};
  for (const row of biz) byDay[row.weekday] = row;
  const rows = db.prepare(
    `SELECT h.*, d.name AS doctor_name FROM doctor_hours h
       JOIN doctors d ON d.id = h.doctor_id
      WHERE d.business_id = ? ORDER BY h.doctor_id, h.weekday`
  ).all(businessId);
  for (const row of rows) {
    const day = byDay[row.weekday];
    const open = toMinutes(row.start_time);
    const close = toMinutes(row.end_time);
    if (!day || !Number(day.is_open) || open == null || close == null
      || open < toMinutes(day.start_time) || close > toMinutes(day.end_time)) {
      out.push(row);
    }
  }
  return out;
}

// Free slots for one doctor on one date. Times are clinic-local 'HH:MM'.
function getSlots(db, { businessId, doctorId, date, durationMinutes, nowOverride }) {
  const biz = getBusiness(db, businessId);
  if (!biz) return [];
  const now = nowOverride
    ? { date: nowOverride.date, minutes: toMinutes(nowOverride.time) }
    : nowParts(biz.timezone);
  if (!date || date < now.date) return [];
  // A doctor who was switched off stops being offered at once. The slot table is
  // the promise the clinic makes, so it cannot keep showing times nobody covers.
  const doctor = db.prepare('SELECT active FROM doctors WHERE id = ? AND business_id = ?').get(doctorId, businessId);
  if (!doctor || !doctor.active) return [];
  if (isDayOff(db, businessId, doctorId, date)) return [];

  const duration = Math.max(5, Number(durationMinutes) || 30);

  // The clinic's own hours are the outer bound. A doctor's hours say when that
  // doctor sits, never when the clinic is open: a slot outside the clinic's
  // hours is a patient sent to a locked door.
  const clinic = clinicWindow(db, businessId, date);
  if (clinic === null) return [];
  const hours = db.prepare(
    'SELECT start_time, end_time FROM doctor_hours WHERE doctor_id = ? AND weekday = ? ORDER BY start_time'
  ).all(doctorId, weekdayOf(date));

  const busy = bookingsOn(db, doctorId, date).map((b) => ({
    start: toMinutes(b.start_at.slice(11, 16)),
    end: toMinutes(b.end_at.slice(11, 16)),
  }));

  const slots = [];
  for (const range of hours) {
    const doctorOpen = toMinutes(range.start_time);
    const doctorClose = toMinutes(range.end_time);
    if (doctorOpen == null || doctorClose == null) continue;
    const open = Math.max(doctorOpen, clinic.open);
    const close = Math.min(doctorClose, clinic.close);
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
    hold = false, idempotencyKey = null,
  } = opts;
  // The patient paths pass this in: a booking the bot takes while the clinic is
  // shut is a hold. A person at the desk taking one is a person making a
  // promise, so the default here stays confirmed.
  const held = Boolean(hold);
  const status = held ? HELD : 'confirmed';

  // A retried request carries the same key as the first attempt, so the patient
  // gets the booking that already exists instead of a second one.
  const idem = idempotencyKey ? String(idempotencyKey).slice(0, 120) : null;
  if (idem) {
    const prior = db.prepare('SELECT * FROM bookings WHERE business_id = ? AND idempotency_key = ?').get(businessId, idem);
    if (prior) return { ok: true, booking: prior, duplicate: true, held: prior.status === HELD, warnings: [] };
  }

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
      `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, patient_email, start_at, end_at, status, source, notes, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(businessId, doctorId, serviceId, patientName, patientPhone,
      patientEmail ? String(patientEmail).trim().toLowerCase() : null, startAt, endAt, status, source, notes, idem);
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(info.lastInsertRowid);
    // The first line of the booking's record. Every later change appends its own
    // line from the code that makes it, so the page never guesses.
    logEvent(db, {
      businessId, bookingId: booking.id, kind: 'created',
      actor: opts.actorName || (source === 'chat' || source === 'whatsapp' ? 'البوت' : 'الاستقبال'),
      actorKind: source === 'chat' || source === 'whatsapp' ? 'system' : 'person',
      detail: `${service.name} مع ${doctor.name} · ${stampAr(startAt)} · `
        + (held ? 'بانتظار تأكيد الاستقبال' : 'مؤكد من أول لحظة')
        + ' · المصدر: ' + (SOURCE_AR[source] || 'غير معروف'),
    });
    // Everything below is a copy of the booking, not the booking itself. If one
    // of them fails, the patient still has an appointment: the row is already
    // saved, and telling him it failed would send him looking for a second one.
    const warnings = [];
    // A booking is the patient asking to be contacted about that appointment, and
    // the booking row is the evidence for it. It covers service messages only.
    try {
      if (consent.state(db, businessId, patientPhone).state !== consent.GRANTED) {
        consent.grantFromBooking(db, {
          businessId, phone: patientPhone, channel: source,
          messageId: opts.messageId || null, bookingId: booking.id,
        });
      }
    } catch (err) {
      warnings.push('consent:' + err.message);
    }
    let customer = null;
    try {
      customer = crm.ensureCustomer(db, businessId, { name: patientName, phone: patientPhone });
    } catch (err) {
      warnings.push('customer:' + err.message);
    }
    try {
      notifications.emit(db, businessId, {
        kind: 'booking',
        title: held ? 'حجز بحاجة تأكيد' : 'حجز جديد مؤكد',
        titleEn: held ? 'A booking needs confirming' : 'A new confirmed booking',
        body: `${patientName} — ${service.name} — ${startAt.slice(0, 10)} ${startAt.slice(11, 16)}`,
        bodyEn: `${patientName} — ${service.name} — ${startAt.slice(0, 10)} ${startAt.slice(11, 16)}`,
        entityType: 'booking',
        entityId: booking.id,
        href: held ? '/bookings?status=pending' : (customer && customer.id ? '/customers/' + customer.id : '/waitlist'),
        patientName,
        serviceName: service.name,
      }, { dedupeKey: 'booking:' + booking.id, actorStaffId: opts.actorStaffId });
    } catch (err) {
      warnings.push('notification:' + err.message);
    }
    // A held booking is not a promise yet, so it does not go on the doctor's
    // calendar and it does not start a reminder. Both happen when a person
    // confirms it in the morning.
    if (!held) {
      try {
        afterConfirmed(db, businessId, booking);
      } catch (err) {
        warnings.push('after:' + err.message);
      }
    }
    try { webhooks.announceBooking(db, businessId, booking, service, doctor, held); } catch (err) { /* a webhook never undoes a booking */ }
    return { ok: true, booking, service, doctor, customer, held, warnings };
  } catch (err) {
    const message = String(err.message || '');
    // The same retry can lose the race to its own first attempt: the key is
    // already in the table, so hand back the row that won instead of an error.
    if (idem && message.includes('idempotency_key')) {
      const prior = db.prepare('SELECT * FROM bookings WHERE business_id = ? AND idempotency_key = ?').get(businessId, idem);
      if (prior) return { ok: true, booking: prior, duplicate: true, held: prior.status === HELD, warnings: [] };
    }
    if (message.includes('slot_overlap') || message.includes('UNIQUE')) return { ok: false, error: 'slot_taken' };
    throw err;
  }
}


// The copies that hang off a booking once it is a promise: the email, and the
// doctor's calendar. Neither can cost the patient the appointment.
function afterConfirmed(db, businessId, booking) {
  try {
    mailEvents.bookingCreated(db, businessId, booking);
  } catch (err) {
    console.error('[mail] booking hook failed:', err.message);
  }
  try {
    calendar.bookingCreated(db, businessId, booking);
  } catch (err) {
    console.error('[calendar] booking hook failed:', err.message);
  }
}

// The conversation this booking came out of, so the morning shift can read
// what the patient actually said instead of guessing from a name.
function findSession(db, businessId, phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const rows = db.prepare(
    'SELECT id, customer_phone FROM chat_sessions WHERE business_id = ? AND customer_phone IS NOT NULL ORDER BY updated_at DESC LIMIT 200'
  ).all(businessId);
  return rows.find((row) => {
    const theirs = String(row.customer_phone).replace(/\D/g, '');
    return theirs && (theirs === digits || theirs.slice(-9) === digits.slice(-9));
  }) || null;
}

// Meta allows free text to a patient for 24 hours after their last message.
// Inside it, a confirmation is a normal message. Outside it, the send would be
// refused, so the screen says so instead of pretending it went.
function freeTextWindow(db, sessionId) {
  if (!sessionId) return { inside: false, lastAt: null };
  const row = db.prepare(
    "SELECT created_at FROM chat_messages WHERE session_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1"
  ).get(sessionId);
  if (!row) return { inside: false, lastAt: null };
  const at = Date.parse(String(row.created_at).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(at)) return { inside: false, lastAt: row.created_at };
  return { inside: Date.now() - at < 24 * 3600 * 1000, lastAt: row.created_at };
}

function confirmMessage(db, booking) {
  const service = db.prepare('SELECT name FROM services WHERE id = ?').get(booking.service_id) || {};
  const doctor = db.prepare('SELECT name FROM doctors WHERE id = ?').get(booking.doctor_id) || {};
  const biz = getBusiness(db, booking.business_id) || {};
  const link = manage.line(db, booking);
  return `تم تأكيد موعدك ✓\n` +
    `${service.name || 'موعدك'} — ${formatDateAr(booking.start_at.slice(0, 10))} ${formatTimeAr(booking.start_at.slice(11, 16))}` +
    (doctor.name ? ` مع ${doctor.name}` : '') + `\n` +
    `ننتظرك في ${biz.name || 'العيادة'}.` +
    (link ? '\n' + link : '');
}

// The two messages a patient gets after changing their own appointment from the
// link. Same shape as the confirmation, because it is the same news.
function changeMessage(db, row, kind) {
  const service = db.prepare('SELECT name FROM services WHERE id = ?').get(row.service_id) || {};
  const doctor = db.prepare('SELECT name FROM doctors WHERE id = ?').get(row.doctor_id) || {};
  const biz = getBusiness(db, row.business_id) || {};
  const when = formatDateAr(String(row.start_at).slice(0, 10)) + ' ' + formatTimeAr(String(row.start_at).slice(11, 16));
  const head = kind === 'cancelled' ? 'تم إلغاء موعدك ✓' : 'تم تغيير موعدك ✓';
  const tail = kind === 'cancelled'
    ? 'إذا تبغى موعد ثاني، اكتب لنا هنا.'
    : `ننتظرك في ${biz.name || 'العيادة'}.`;
  return head + '\n' +
    `${service.name || 'موعدك'} — ${when}` + (doctor.name ? ` مع ${doctor.name}` : '') + '\n' + tail;
}

// Tells the patient about a change they made themselves, inside the 24-hour
// window only: outside it WhatsApp wants a template, and a change confirmation is
// not worth sending a marketing template for. Nothing is sent when the window is
// closed, and nothing is retried.
async function tellPatient(db, row, text, options) {
  const opts = options || {};
  const session = findSession(db, row.business_id, row.patient_phone);
  const win = freeTextWindow(db, session && session.id);
  if (!win.inside) return { ok: false, error: 'outside_window' };
  const send = opts.send || ((d, bizId, phone, body) => require('./whatsapp').sendToCustomer(d, bizId, phone, body));
  let sent;
  try {
    sent = await send(db, row.business_id, row.patient_phone, text);
  } catch (err) {
    sent = { ok: false, error: String(err.message || err) };
  }
  if (sent && sent.ok && session) {
    db.prepare("INSERT INTO chat_messages (session_id, role, body, author) VALUES (?, 'bot', ?, 'staff')")
      .run(session.id, text);
    db.prepare("UPDATE chat_sessions SET updated_at = datetime('now') WHERE id = ?").run(session.id);
  }
  return sent;
}

// One tap in the morning closes a hold. The booking is confirmed first and the
// message second, so a dead WhatsApp channel can never leave the appointment
// unconfirmed.
async function confirmBooking(db, opts) {
  const o = opts || {};
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(o.id);
  if (!row) return { ok: false, error: 'not_found' };
  if (o.businessId && row.business_id !== Number(o.businessId)) return { ok: false, error: 'not_yours' };
  if (['cancelled', 'canceled', 'no_show', 'completed'].includes(row.status)) {
    return { ok: false, error: 'closed' };
  }
  const wasHeld = row.status === HELD;
  // A hold is confirmed only where the doctor still works. Hours can change
  // between the night and the morning, and confirming into a closed window
  // would promise a slot nobody covers.
  const blocked = slotBlockedReason(db, row.business_id, row);
  if (blocked) return { ok: false, error: blocked, booking: row };
  if (wasHeld) {
    db.prepare(
      "UPDATE bookings SET status = 'confirmed', confirmed_by = ?, confirmed_at = datetime('now') WHERE id = ?"
    ).run(String(o.staffName || '').slice(0, 80) || null, row.id);
  }
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(row.id);
  if (wasHeld) afterConfirmed(db, booking.business_id, booking);

  const session = findSession(db, booking.business_id, booking.patient_phone);
  const win = freeTextWindow(db, session && session.id);
  const text = confirmMessage(db, booking);
  let sent = { ok: false, error: 'no_channel' };
  if (!wasHeld) {
    // A second tap on an already-confirmed booking is not a second
    // confirmation, and it does not message the patient again.
    sent = { ok: true, skipped: 'already_confirmed' };
  } else if (win.inside) {
    // whatsapp requires this module, so it is pulled in here instead of at the
    // top: a cycle there would leave the bot half-loaded.
    const send = o.send || ((db2, bizId, phone, body) => require('./whatsapp').sendToCustomer(db2, bizId, phone, body));
    try {
      sent = await send(db, booking.business_id, booking.patient_phone, text);
    } catch (err) {
      sent = { ok: false, error: String(err.message || err) };
    }
  } else {
    sent = { ok: false, error: 'outside_window' };
  }
  if (sent.ok && session) {
    db.prepare("INSERT INTO chat_messages (session_id, role, body, author) VALUES (?, 'bot', ?, 'staff')")
      .run(session.id, text);
    db.prepare("UPDATE chat_sessions SET updated_at = datetime('now') WHERE id = ?").run(session.id);
  }
  // A hold closed by a person is a line in the record, whoever closed it. The
  // message is part of what happened, so a failure to send is written down too.
  if (wasHeld) {
    logEvent(db, {
      businessId: booking.business_id, bookingId: booking.id, kind: 'confirmed',
      actor: String(o.staffName || 'الاستقبال').slice(0, 80),
      detail: 'أكّد الاستقبال الحجز المعلّق'
        + (sent.ok ? ' · ووصل المريض التأكيد' : ' · وما وصل المريض التأكيد: ' + sendErrAr(sent.error) + ' (' + String(sent.error || 'unknown') + ')'),
    });
  }
  notifications.emit(db, booking.business_id, {
    kind: 'booking',
    title: 'تأكيد حجز',
    titleEn: 'A booking was confirmed',
    body: `${booking.patient_name} — ${booking.start_at.slice(0, 10)} ${booking.start_at.slice(11, 16)}`,
    bodyEn: `${booking.patient_name} — ${booking.start_at.slice(0, 10)} ${booking.start_at.slice(11, 16)}`,
    entityType: 'booking',
    entityId: booking.id,
    href: '/bookings',
    patientName: booking.patient_name,
  }, { dedupeKey: 'confirm:' + booking.id + ':' + Date.now(), actorStaffId: o.staffId });
  return { ok: true, booking, message: text, sent, window: win, wasHeld };
}

// A hold nobody confirmed. The clinic's policy decides what happens, in this
// order and never out of it: the desk is warned before the deadline, the patient
// is told before anything is let go, and the release itself records why, by whom
// and when. A patient we could not reach is a reason to keep the slot, not to
// drop it quietly.
function holdPolicy(db, businessId) {
  const biz = getBusiness(db, businessId) || {};
  const hours = Number(biz.hold_release_hours);
  const warn = Number(biz.hold_warn_hours);
  return {
    hours: Number.isFinite(hours) ? hours : 12,
    warnHours: Number.isFinite(warn) ? Math.max(0, warn) : 6,
    auto: String(biz.hold_release_policy || 'auto') === 'auto',
  };
}

function hoursSince(stamp, nowMs) {
  const at = Date.parse(String(stamp || '').replace(' ', 'T') + 'Z');
  if (!Number.isFinite(at)) return 0;
  return (nowMs - at) / 3600000;
}

function clinicName(db, businessId) {
  const biz = getBusiness(db, businessId) || {};
  return biz.name || 'العيادة';
}

function slotLabelAr(row) {
  return formatDateAr(String(row.start_at).slice(0, 10)) + ' ' + formatTimeAr(String(row.start_at).slice(11, 16));
}

// Why this booking no longer fits the doctor's week, or null when it does.
function slotBlockedReason(db, businessId, row) {
  const doctor = db.prepare('SELECT active FROM doctors WHERE id = ?').get(row.doctor_id);
  if (!doctor || !doctor.active) return 'doctor_inactive';
  const date = String(row.start_at).slice(0, 10);
  if (isDayOff(db, businessId, row.doctor_id, date)) return 'day_off';
  const weekday = weekdayOf(date);
  const start = toMinutes(String(row.start_at).slice(11, 16));
  const end = toMinutes(String(row.end_at).slice(11, 16));
  const ranges = db.prepare(
    'SELECT start_time, end_time FROM doctor_hours WHERE doctor_id = ? AND weekday = ?'
  ).all(row.doctor_id, weekday);
  const inside = ranges.some((r) => {
    const open = toMinutes(r.start_time);
    const close = toMinutes(r.end_time);
    return open != null && close != null && start >= open && end <= close;
  });
  return inside ? null : 'outside_hours';
}

// Bookings that the doctor's new hours, new leave or deactivation just broke.
// Nothing here moves or cancels them: the desk decides, the patient is not
// surprised by a change nobody told him about.
function affectedBookings(db, businessId, doctorId) {
  const biz = getBusiness(db, businessId) || {};
  const today = nowParts(biz.timezone || 'UTC').date;
  const rows = db.prepare(
    `SELECT * FROM bookings
      WHERE business_id = ? AND doctor_id = ? AND status IN ('confirmed', 'pending') AND start_at >= ?
      ORDER BY start_at`
  ).all(businessId, doctorId, today);
  return rows
    .map((row) => ({ booking: row, reason: slotBlockedReason(db, businessId, row) }))
    .filter((item) => item.reason);
}

const REASON_AR = {
  doctor_inactive: 'الطبيب موقوف',
  day_off: 'يوم إجازة',
  outside_hours: 'خارج ساعات العمل',
};
const REASON_EN = {
  doctor_inactive: 'the doctor is paused',
  day_off: 'a day off',
  outside_hours: 'outside working hours',
};

const SLOT_WHY_AR = {
  doctor_inactive: 'صار عند طبيب موقوف',
  day_off: 'صار في يوم إجازة',
  outside_hours: 'صار خارج ساعات العمل',
};

function warnAffectedBookings(db, businessId, doctorId, reason, opts) {
  const o = opts || {};
  const hit = affectedBookings(db, businessId, doctorId);
  if (!hit.length) return { count: 0, bookings: [] };
  const doctor = db.prepare('SELECT name FROM doctors WHERE id = ?').get(doctorId) || {};
  // The clinic changed the doctor's week, not the booking. Each booking that no
  // longer fits gets its own line, so the desk can open one and see why.
  const kind = reason === 'day_off' ? 'leave_added'
    : reason === 'doctor_inactive' ? 'doctor_inactive' : 'hours_changed';
  const why = reason === 'day_off' ? 'سُجّل يوم إجازة للطبيب'
    : reason === 'doctor_inactive' ? 'الطبيب صار موقوفاً'
      : 'ساعات دوام الطبيب تغيّرت';
  for (const item of hit) {
    logEvent(db, {
      businessId, bookingId: item.booking.id, kind,
      actor: String(o.by || 'الاستقبال').slice(0, 80),
      detail: why + ' · الحجز ' + (SLOT_WHY_AR[item.reason] || 'صار خارج أوقات الطبيب')
        + ' · ما تغيّر الحجز نفسه، ويحتاج قرار من الاستقبال' + (o.note ? ' · ' + o.note : ''),
    });
  }
  const first = hit[0].booking;
  const names = hit.slice(0, 3).map((item) => `${item.booking.patient_name} ${String(item.booking.start_at).slice(5, 16)}`).join(' · ');
  notifications.emit(db, businessId, {
    kind: 'booking',
    title: 'حجوزات صارت خارج أوقات الطبيب',
    titleEn: "Bookings that now fall outside the doctor's hours",
    body: `${doctor.name || 'الطبيب'}: ${hit.length} ${hit.length === 1 ? 'حجز يحتاج' : 'حجوزات تحتاج'} مراجعة — ${names}${hit.length > 3 ? ' …' : ''} · السبب: ${REASON_AR[reason] || reason}. ما تغيّر شيء فيها، راجعها وقرّر.`,
    bodyEn: `${doctor.name || 'The doctor'}: ${hit.length} ${hit.length === 1 ? 'booking needs' : 'bookings need'} a look — ${names}${hit.length > 3 ? ' …' : ''} · Reason: ${REASON_EN[reason] || reason}. Nothing in them changed; review and decide.`,
    entityType: 'booking',
    entityId: first.id,
    href: '/bookings?status=affected',
    patientName: first.patient_name,
  }, { dedupeKey: 'affected:' + doctorId + ':' + hit.length + ':' + String(first.start_at).slice(0, 10) });
  return { count: hit.length, bookings: hit.map((item) => item.booking) };
}

function holdNoticeText(db, row, hours) {
  const left = hours ? `خلال ${hours} ساعة` : 'قريبًا';
  return `تذكير بموعدك في ${clinicName(db, row.business_id)}: ${slotLabelAr(row)}.\n` +
    `الموعد محفوظ لك، لكنه ما زال ينتظر تأكيد الاستقبال. لو ما قدرنا نأكده ${left} بنبلغك ونعطيك أقرب موعد ثاني.`;
}

function releaseText(db, row, reason) {
  return `ما قدرنا نأكد موعدك في ${clinicName(db, row.business_id)}: ${slotLabelAr(row)}.\n` +
    `لذلك رجع الموعد للمواعيد المتاحة (${reason}).\n` +
    'تحب نحجز لك أقرب موعد ثاني يناسبك؟ اكتب "أبغى موعد".';
}

// The patient is told on whatever the clinic can actually reach him with: free
// text inside the 24-hour window, the approved alert template outside it. A
// failed notice is reported, never swallowed.
async function sendPatientNotice(db, businessId, phone, text, params, options) {
  const o = options || {};
  if (typeof o.send === 'function') return o.send(db, businessId, phone, text);
  const whatsapp = require('./whatsapp');
  const session = findSession(db, businessId, phone);
  const win = freeTextWindow(db, session && session.id);
  try {
    if (win.inside) return await whatsapp.sendToCustomer(db, businessId, phone, text);
    const name = whatsapp.templates(db, businessId).alert;
    if (!name) return { ok: false, error: 'no_template' };
    return await whatsapp.sendTemplate(db, businessId, phone, name, params);
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// Let a hold go. Only a person or the clinic's own policy reaches this, and it
// always leaves a reason behind.
async function releaseHold(db, opts) {
  const o = opts || {};
  const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(o.bookingId);
  if (!row) return { ok: false, error: 'not_found' };
  if (o.businessId && row.business_id !== Number(o.businessId)) return { ok: false, error: 'not_yours' };
  if (row.status !== HELD) return { ok: false, error: 'not_pending', status: row.status };
  const reason = String(o.reason || '').trim();
  if (!reason) return { ok: false, error: 'reason_required' };
  const by = String(o.by || 'الاستقبال').slice(0, 80);
  db.prepare(
    "UPDATE bookings SET status = 'released', released_at = datetime('now'), released_by = ?, released_reason = ? WHERE id = ?"
  ).run(by, reason.slice(0, 200), row.id);
  const released = db.prepare('SELECT * FROM bookings WHERE id = ?').get(row.id);
  logEvent(db, {
    businessId: row.business_id, bookingId: row.id, kind: 'released',
    actor: by, detail: 'تحرير الحجز المعلّق · السبب: ' + reason,
  });
  notifications.emit(db, row.business_id, {
    kind: 'booking',
    title: 'تحرير حجز معلّق',
    titleEn: 'A held booking was released',
    body: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)} · السبب: ${reason} · بواسطة: ${by}`,
    bodyEn: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)} · Reason: ${reason} · By: ${by}`,
    entityType: 'booking',
    entityId: row.id,
    href: '/bookings?status=released',
    patientName: row.patient_name,
  }, { dedupeKey: 'released:' + row.id });
  let sent = { ok: false, error: 'skipped' };
  if (o.notify !== false) {
    sent = await sendPatientNotice(db, row.business_id, row.patient_phone, releaseText(db, row, reason),
      [row.patient_name || '', clinicName(db, row.business_id), String(row.start_at).slice(0, 10), String(row.start_at).slice(11, 16)], o);
  }
  let recovery = null;
  try {
    recovery = require('./waitlist').recoverSlot(db, row.business_id, released);
  } catch (err) {
    recovery = { ok: false, error: String(err.message || err) };
  }
  return { ok: true, booking: released, sent, recovery };
}

// The patient notice can fail for reasons the clinic cannot see: no approved
// template, a provider that is down. It gets its own bookkeeping on the booking
// and its own backoff, so a dead provider is not hammered every cycle and a
// notice that keeps failing turns into a visible problem instead of a quiet
// loop. The order never changes: no release until the patient has been told.
// Exponential, not a hand-written table: each attempt waits twice as long as
// the one before, starting at five minutes and never longer than four hours.
// Six attempts in total, and the first send is attempt one: five retries, not
// six after the first. After the sixth failure the notice is a person's job.
const NOTICE_BASE_MIN = 5;
const NOTICE_FACTOR = 2;
const NOTICE_CAP_MIN = 240;
const NOTICE_MAX_ATTEMPTS = 6;

function noticeDelayMin(attempt) {
  const n = Math.max(1, Number(attempt) || 1);
  return Math.min(NOTICE_CAP_MIN, Math.round(NOTICE_BASE_MIN * Math.pow(NOTICE_FACTOR, n - 1)));
}

function stampUtc(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function noticeState(row, nowMs) {
  const now = nowMs == null ? Date.now() : Number(nowMs);
  const attempts = Number((row && row.hold_notice_attempts) || 0);
  const error = (row && row.hold_notice_error) || null;
  const told = Boolean(row && row.hold_notice_at);
  const at = row && row.hold_notice_next_at
    ? Date.parse(String(row.hold_notice_next_at).replace(' ', 'T') + 'Z')
    : NaN;
  const gaveUp = !told && attempts >= NOTICE_MAX_ATTEMPTS;
  const waiting = !told && !gaveUp && Number.isFinite(at) && at > now;
  return {
    told,
    attempts,
    error,
    gaveUp,
    waiting,
    nextAt: Number.isFinite(at) ? at : null,
    due: !told && !gaveUp && !waiting,
  };
}

// One attempt, and everything that attempt has to leave behind.
async function sendHoldNotice(db, opts) {
  const o = opts || {};
  const nowMs = o.now == null ? Date.now() : Number(o.now);
  const row = o.row || db.prepare('SELECT * FROM bookings WHERE id = ?').get(o.bookingId);
  if (!row) return { ok: false, error: 'not_found' };
  if (o.businessId && row.business_id !== Number(o.businessId)) return { ok: false, error: 'not_yours' };
  if (row.status !== HELD) return { ok: false, error: 'not_pending' };
  if (row.hold_notice_at) return { ok: true, already: true, attempts: Number(row.hold_notice_attempts || 0) };
  const hours = o.hours == null ? holdPolicy(db, row.business_id).hours : Number(o.hours);
  const attempts = Number(row.hold_notice_attempts || 0) + 1;
  const sent = await sendPatientNotice(db, row.business_id, row.patient_phone, holdNoticeText(db, row, hours),
    [row.patient_name || '', clinicName(db, row.business_id), String(row.start_at).slice(0, 10), String(row.start_at).slice(11, 16)], o);
  const slot = stampAr(row.start_at);
  const byPerson = o.by ? String(o.by).slice(0, 80) : null;
  if (sent && sent.ok) {
    db.prepare(`UPDATE bookings SET hold_notice_at = datetime('now'), hold_notice_attempts = ?,
                hold_notice_error = NULL, hold_notice_next_at = NULL,
                hold_notice_last_by = COALESCE(?, hold_notice_last_by) WHERE id = ?`).run(attempts, byPerson, row.id);
    logEvent(db, {
      businessId: row.business_id, bookingId: row.id, kind: 'notice_sent',
      actor: byPerson || 'النظام', actorKind: byPerson ? 'person' : 'system',
      detail: 'وصل المريض تنبيه الحجز · المحاولة ' + attempts + (byPerson ? ' · إعادة إرسال يدوية' : ' · تلقائي'),
    });
    return { ok: true, attempts };
  }
  const why = (sent && sent.error) || 'unknown';
  const gaveUp = attempts >= NOTICE_MAX_ATTEMPTS;
  const delay = noticeDelayMin(attempts);
  const nextAt = gaveUp ? null : stampUtc(nowMs + delay * 60000);
  db.prepare('UPDATE bookings SET hold_notice_attempts = ?, hold_notice_error = ?, hold_notice_next_at = ?, hold_notice_last_by = COALESCE(?, hold_notice_last_by) WHERE id = ?')
    .run(attempts, String(why).slice(0, 200), nextAt, byPerson, row.id);
  logEvent(db, {
    businessId: row.business_id, bookingId: row.id, kind: 'notice_failed',
    actor: byPerson || 'النظام', actorKind: byPerson ? 'person' : 'system',
    detail: 'فشل إبلاغ المريض · المحاولة ' + attempts + ' · السبب: ' + sendErrAr(why) + ' (' + why + ')'
      + (byPerson ? ' · إعادة إرسال يدوية' : ''),
  });
  notifications.emit(db, row.business_id, {
    kind: 'booking',
    title: gaveUp ? 'ما قدرنا نبلّغ المريض — يحتاج تدخّل' : 'ما قدرنا نبلّغ المريض عن حجزه المعلّق',
    titleEn: gaveUp ? 'We could not reach the patient — needs a person' : 'We could not tell the patient about their held booking',
    body: gaveUp
      ? `${row.patient_name} — ${slot} · تعذّر الإبلاغ ${attempts} مرات (آخر سبب: ${sendErrAr(why)}) · الحجز باقٍ وما ينفك، ويلزم اتصال من الاستقبال`
      : `${row.patient_name} — ${slot} · السبب: ${sendErrAr(why)} · بنحاول مرة ثانية بعد ${delay} دقيقة، والحجز باقٍ لين يوصل للمريض خبر`,
    bodyEn: gaveUp
      ? `${row.patient_name} — ${slot} · Could not get through ${attempts} times (last reason: ${sendErrEn(why)}) · The booking stays held; the front desk needs to call`
      : `${row.patient_name} — ${slot} · Reason: ${sendErrEn(why)} · We try again in ${delay} minutes, and the booking stays until the patient hears`,
    entityType: 'booking',
    entityId: row.id,
    href: '/bookings?status=pending',
    patientName: row.patient_name,
  }, { dedupeKey: (gaveUp ? 'hold-notice-gaveup:' : 'hold-notice-fail:') + row.id });
  return { ok: false, error: why, attempts, gaveUp, nextAt };
}

// How a failed message is said out loud. The raw provider code still travels in
// the same line, because a technician needs it, but the sentence the desk reads
// is Arabic and says what to do about it.
const SEND_ERR_AR = {
  no_template: 'ما فيه قالب واتساب معتمد للإشعار',
  outside_window: 'آخر رسالة من المريض أقدم من ٢٤ ساعة',
  not_connected: 'قناة الواتساب مو مربوطة',
  no_channel: 'ما فيه قناة توصل للمريض',
  skipped: 'الإرسال ما تم',
};

function sendErrAr(why) {
  const key = String(why || '');
  if (SEND_ERR_AR[key]) return SEND_ERR_AR[key];
  if (/network|ECONN|timeout|fetch/i.test(key)) return 'الاتصال بخدمة واتساب ما استجاب';
  return 'تعذّر الإرسال';
}

// The same failure, for the English line of the same notification.
function sendErrEn(why) {
  const key = String(why || '');
  if (/network|ECONN|timeout|fetch/i.test(key)) return 'the WhatsApp service did not answer';
  return 'the message could not be sent';
}

// A time the way the desk says it out loud, not the way the database stores it.
function stampAr(stamp) {
  const text = String(stamp || '');
  if (text.length < 16) return text;
  return formatDateAr(text.slice(0, 10)) + ' ' + formatTimeAr(text.slice(11, 16));
}

// One map for the whole product: the words a clinic reads are the same in the
// booking's record and in the export.
const SOURCE_AR = require('./timeline').SOURCE_AR;

// One place that writes "who did what, when" for a booking. The card, the
// conflict page and the phase-two timeline all read this instead of guessing
// from the current row, which is the only way an audit trail stays honest.
function logEvent(db, e) {
  const row = e || {};
  if (!row.businessId || !row.kind) return null;
  const info = db.prepare(
    'INSERT INTO booking_events (business_id, booking_id, kind, actor, actor_kind, detail) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(row.businessId, row.bookingId || null, String(row.kind), String(row.actor || 'النظام').slice(0, 80),
    row.actorKind || (row.actor ? 'person' : 'system'), row.detail == null ? null : String(row.detail).slice(0, 2000));
  return info.lastInsertRowid;
}

function eventsFor(db, businessId, bookingId, limit) {
  return db.prepare(
    'SELECT * FROM booking_events WHERE business_id = ? AND booking_id = ? ORDER BY id DESC LIMIT ?'
  ).all(businessId, bookingId, limit || 20);
}

// Overlaps that predate the triggers are not erased by them. This finds every
// pair, both sides, with the doctor and the times, and decides nothing: the desk
// cancels one side or says the pair was intended.
// Both bookings as they stood when the decision was taken, so the record does
// not change meaning later when one of them is cancelled or moved.
function pairSnapshot(pair) {
  const one = (id, name, phone, service, start, end, status) =>
    '#' + id + ' ' + name + ' ' + phone + ' ' + service + ' ' + start + '–' + end + ' (' + status + ')';
  return one(pair.a_id, pair.a_patient, pair.a_phone, pair.a_service, pair.a_start, pair.a_end, pair.a_status)
    + ' <> ' + one(pair.b_id, pair.b_patient, pair.b_phone, pair.b_service, pair.b_start, pair.b_end, pair.b_status);
}

function findConflicts(db, businessId) {
  const rows = db.prepare(
    `SELECT a.id AS a_id, b.id AS b_id, a.doctor_id, d.name AS doctor_name,
            a.patient_name AS a_patient, a.patient_phone AS a_phone,
            a.start_at AS a_start, a.end_at AS a_end, a.status AS a_status, sa.name AS a_service,
            b.patient_name AS b_patient, b.patient_phone AS b_phone,
            b.start_at AS b_start, b.end_at AS b_end, b.status AS b_status, sb.name AS b_service
       FROM bookings a
       JOIN bookings b ON b.doctor_id = a.doctor_id AND b.id > a.id
            AND a.start_at < b.end_at AND a.end_at > b.start_at
            AND b.status IN ('confirmed', 'pending')
       JOIN doctors d ON d.id = a.doctor_id
       LEFT JOIN services sa ON sa.id = a.service_id
       LEFT JOIN services sb ON sb.id = b.service_id
      WHERE a.business_id = ? AND a.status IN ('confirmed', 'pending')
      ORDER BY a.start_at, a.id`
  ).all(businessId);
  const acks = new Map(
    db.prepare('SELECT * FROM overlap_acks WHERE business_id = ?').all(businessId).map((r) => [r.pair_key, r])
  );
  return rows.map((r) => {
    const key = r.a_id + ':' + r.b_id;
    return Object.assign({}, r, { pair_key: key, ack: acks.get(key) || null });
  });
}

function conflictSummary(db, businessId) {
  const pairs = findConflicts(db, businessId);
  return { total: pairs.length, open: pairs.filter((c) => !c.ack).length, pairs };
}

function ackConflict(db, opts) {
  const o = opts || {};
  const key = String(o.pairKey || '').trim();
  if (!/^\d+:\d+$/.test(key)) return { ok: false, error: 'bad_pair' };
  const pair = findConflicts(db, o.businessId).find((c) => c.pair_key === key);
  if (!pair) return { ok: false, error: 'not_found' };
  const note = String(o.note || '').trim();
  // Marking two overlapping bookings as intended is a decision about two
  // patients' time. It needs a reason on the record, not a silent click.
  if (!note) return { ok: false, error: 'note_required' };
  db.prepare(
    `INSERT INTO overlap_acks (business_id, pair_key, ack_by, note) VALUES (?, ?, ?, ?)
       ON CONFLICT(business_id, pair_key)
       DO UPDATE SET ack_by = excluded.ack_by, ack_at = datetime('now'), note = excluded.note`
  ).run(o.businessId, key, String(o.by || 'الاستقبال').slice(0, 80), note.slice(0, 200));
  logEvent(db, {
    businessId: o.businessId, bookingId: pair.a_id, kind: 'conflict_acknowledged',
    actor: o.by || 'الاستقبال',
    detail: 'اعتُبر التعارض مقصوداً · السبب: ' + note + ' · الحجزان وقت القرار: ' + pairSnapshot(pair),
  });
  return { ok: true, pair };
}

async function holdSweep(db, businessId, opts) {
  const o = opts || {};
  const nowMs = o.now == null ? Date.now() : Number(o.now);
  const policy = holdPolicy(db, businessId);
  const out = {
    warned: [], notified: [], released: [], kept: [],
    hours: policy.hours, warnHours: policy.warnHours, policy: policy.auto ? 'auto' : 'manual',
  };
  if (!policy.hours) return out;
  const dueAt = policy.hours - policy.warnHours;
  const rows = db.prepare(
    "SELECT * FROM bookings WHERE business_id = ? AND status = 'pending' ORDER BY start_at"
  ).all(businessId);
  for (const row of rows) {
    const age = hoursSince(row.created_at, nowMs);
    if (age < dueAt) continue;
    // 1. the desk hears about it while there is still time to act.
    if (!row.hold_warned_at) {
      notifications.emit(db, businessId, {
        kind: 'booking',
        title: 'حجز معلّق قرب انتهاء مهلته',
        titleEn: 'A held booking is near its deadline',
        body: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)} · باقي ${Math.max(0, Math.round(policy.hours - age))} ساعة ويصل للمهلة · ${policy.auto ? 'بعدها ينفك الحجز تلقائيًا' : 'وما ينفك إلا بقرارك'}`,
        bodyEn: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)} · ${Math.max(0, Math.round(policy.hours - age))} hours left before the deadline · ${policy.auto ? 'after that the booking releases by itself' : 'and it only releases on your word'}`,
        entityType: 'booking',
        entityId: row.id,
        href: '/bookings?status=pending',
        patientName: row.patient_name,
      }, { dedupeKey: 'hold-warn:' + row.id });
      db.prepare("UPDATE bookings SET hold_warned_at = datetime('now') WHERE id = ?").run(row.id);
      out.warned.push(row.id);
    }
    // 2. the patient is told before anything is let go. A failed attempt is
    // recorded on the booking, retried on a backoff, and after the last attempt
    // it stays a problem the desk can see, never a quiet loop.
    let noticed = Boolean(row.hold_notice_at);
    if (!noticed) {
      const st = noticeState(row, nowMs);
      if (st.due) {
        const sent = await sendHoldNotice(db, { businessId, row, hours: policy.hours, send: o.send, now: nowMs });
        noticed = Boolean(sent.ok);
        if (noticed) out.notified.push(row.id);
        else out.kept.push({ id: row.id, reason: sent.error, attempts: sent.attempts, gaveUp: Boolean(sent.gaveUp) });
      } else {
        out.kept.push({ id: row.id, reason: st.error || 'waiting', attempts: st.attempts, gaveUp: st.gaveUp, waiting: st.waiting });
      }
    }
    // 3. and only then, if the clinic said so, the slot goes back.
    if (policy.auto && age >= policy.hours && noticed) {
      const rel = await releaseHold(db, {
        businessId, bookingId: row.id, reason: 'انتهت مهلة التأكيد ولم يرد الاستقبال',
        by: 'النظام (سياسة العيادة)', send: o.send,
      });
      if (rel.ok) out.released.push(row.id);
      else out.kept.push({ id: row.id, reason: rel.error });
    }
  }
  return out;
}

// The name the sweeper and the old callers use.
function releaseExpiredHolds(db, businessId, opts) {
  return holdSweep(db, businessId, opts);
}

// The patient's own upcoming appointment, held or confirmed, matched on the phone number
// whatever shape it was saved in.
function upcomingForPhone(db, businessId, phone) {
  const key = crm.phoneKey(phone);
  if (!key) return [];
  return db.prepare(
    `SELECT bk.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings bk
       JOIN services s ON s.id = bk.service_id
       JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.business_id = ? AND bk.status IN ('confirmed', 'pending')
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
  if (!['confirmed', 'pending'].includes(row.status)) return { ok: false, error: 'not_confirmed', status: row.status };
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
    const message = String(err.message || '');
    if (message.includes('slot_overlap') || message.includes('UNIQUE')) return { ok: false, error: 'slot_taken' };
    throw err;
  }
  const moved = db.prepare(
    `SELECT bk.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings bk JOIN services s ON s.id = bk.service_id JOIN doctors d ON d.id = bk.doctor_id
      WHERE bk.id = ?`
  ).get(bookingId);
  // Moving an appointment changes the thing the patient was promised, so the old
  // time stays on the record instead of being overwritten by the new one.
  logEvent(db, {
    businessId, bookingId, kind: 'rescheduled',
    actor: String(opts.by || 'الاستقبال').slice(0, 80),
    detail: 'نُقل الموعد من ' + stampAr(row.start_at) + ' إلى ' + stampAr(startAt)
      + (targetDoctor !== row.doctor_id ? ' · الطبيب صار ' + (moved.doctor_name || '') : '')
      + (opts.reason ? ' · السبب: ' + opts.reason : ''),
  });
  notifications.emit(db, businessId, {
    kind: 'booking',
    title: 'تأجيل موعد',
    titleEn: 'An appointment was moved',
    body: `${moved.patient_name} — ${moved.service_name} — من ${row.start_at.slice(0, 16)} إلى ${startAt.slice(0, 16)}`,
    bodyEn: `${moved.patient_name} — ${moved.service_name} — from ${row.start_at.slice(0, 16)} to ${startAt.slice(0, 16)}`,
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

// A repeating appointment: the same slot every N days for a set number of visits
// (a cleaning every two weeks, an ortho follow-up every month). Each visit is a
// real booking created through the same door as a single one, so the hours, the
// overlaps and the night hold still apply. A date the clinic cannot take is
// reported back instead of being dropped quietly.
function createSeries(db, opts) {
  const o = opts || {};
  const count = Math.max(1, Math.min(24, Number(o.count) || 1));
  const everyDays = Math.max(1, Math.min(120, Number(o.everyDays) || 7));
  const base = String(o.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(base)) return { ok: false, error: 'bad_date' };
  const seriesId = 'sr_' + crypto.randomBytes(6).toString('hex');
  const created = [];
  const skipped = [];
  for (let i = 0; i < count; i++) {
    const date = addDays(base, i * everyDays);
    const out = createBooking(db, {
      businessId: o.businessId, doctorId: o.doctorId, serviceId: o.serviceId,
      patientName: o.patientName, patientPhone: o.patientPhone, patientEmail: o.patientEmail || null,
      date, time: o.time, source: o.source || 'chat', notes: o.notes || null,
      nowOverride: o.nowOverride, hold: o.hold,
    });
    if (out.ok) {
      db.prepare('UPDATE bookings SET series_id = ? WHERE id = ?').run(seriesId, out.booking.id);
      created.push(db.prepare('SELECT * FROM bookings WHERE id = ?').get(out.booking.id));
    } else {
      skipped.push({ date, time: o.time, error: out.error });
    }
  }
  return { ok: created.length > 0, seriesId, created, skipped };
}

function seriesOf(db, businessId, seriesId) {
  return db.prepare(
    'SELECT * FROM bookings WHERE business_id = ? AND series_id = ? ORDER BY start_at'
  ).all(businessId, String(seriesId || ''));
}

// Cancelling a series goes through the same cancel as one booking, one visit at a
// time, so every freed slot is offered to the waitlist and every visit keeps its
// own record of who cancelled it and why.
function cancelSeries(db, businessId, seriesId, options) {
  const rows = seriesOf(db, businessId, seriesId).filter((row) => ['confirmed', 'pending'].includes(row.status));
  const done = [];
  for (const row of rows) {
    const out = cancelBooking(db, row.id, businessId, Object.assign({
      by: 'الاستقبال', reason: 'إلغاء سلسلة مواعيد',
    }, options || {}));
    if (out.ok) done.push(row.id);
  }
  return { ok: done.length > 0, cancelled: done, count: done.length };
}

function cancelBooking(db, bookingId, businessId, options) {
  const opts = options || {};
  const row = db.prepare('SELECT * FROM bookings WHERE id = ? AND business_id = ?').get(bookingId, businessId);
  if (!row) return { ok: false, error: 'not_found' };
  if (!['confirmed', 'pending'].includes(row.status)) return { ok: false, error: 'not_confirmed', status: row.status };
  // Cancelling one side of an overlap is how most conflicts get resolved, so the
  // pair is captured before the row changes, not after.
  let pairBefore = null;
  if (opts.pairKey) {
    pairBefore = findConflicts(db, businessId).find((c) => c.pair_key === String(opts.pairKey)) || null;
  }
  db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(bookingId);
  try { webhooks.announceCancelled(db, row.business_id, row); } catch (err) { /* a webhook never undoes a cancellation */ }
  logEvent(db, {
    businessId, bookingId, kind: opts.pairKey ? 'conflict_resolved' : 'cancelled',
    actor: opts.by || 'الاستقبال',
    detail: (opts.pairKey ? 'حُلّ التعارض بإلغاء هذا الحجز' : 'إلغاء حجز')
      + (opts.reason ? ' · السبب: ' + opts.reason : '')
      + (pairBefore ? ' · الحجزان وقت القرار: ' + pairSnapshot(pairBefore) : ''),
  });
  notifications.emit(db, row.business_id, {
    kind: 'cancellation',
    title: 'إلغاء موعد',
    titleEn: 'An appointment was cancelled',
    body: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)}`,
    bodyEn: `${row.patient_name} — ${String(row.start_at).slice(0, 10)} ${String(row.start_at).slice(11, 16)}`,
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
  createSeries, seriesOf, cancelSeries,
  clinicWindow, hoursOutsideClinic,
  isDayOff, upcomingForPhone,
  closedNow, confirmBooking, releaseExpiredHolds, findSession, freeTextWindow, confirmMessage,
  changeMessage, tellPatient,
  holdSweep, holdPolicy, releaseHold, sendHoldNotice, noticeState, NOTICE_MAX_ATTEMPTS, noticeDelayMin, findConflicts, conflictSummary, ackConflict, logEvent, eventsFor, pairSnapshot, slotBlockedReason, affectedBookings, warnAffectedBookings,
  HELD,
};
