'use strict';
// Smart waitlist: when an appointment is cancelled, the freed slot is offered
// to the patients who are already waiting for it, oldest first. The first to
// confirm takes it, inside one transaction, so two patients can never take the
// same slot. If nobody confirms before the offer expires it moves on to the
// next patient and the slot goes back to normal availability.

const crm = require('./crm');
const optout = require('./optout');
const booking = require('./booking');
const notifications = require('./notifications');
const { formatDateAr, formatTimeAr, normalizeArabic, normalizeDigits, AR_WEEKDAYS, weekdayOf, toMinutes, weekdayFromText, nowParts } = require('./time');
const i18n = require('./i18n');

const DEFAULT_OFFER_MINUTES = 15;
const BATCH = 1; // one patient at a time: a slot is never offered to two people at once
const MAX_DECLINES = 2;
const STATE_LABEL = {
  waiting: 'بانتظار موعد',
  offered: 'عرضنا عليه',
  booked: 'انحجز',
  expired: 'انتهى',
  declined: 'ما يبغى',
};
const OFFER_LABEL = {
  sent: 'بانتظار رده',
  confirmed: 'أكد وحجز',
  expired: 'انتهى وقتها',
  superseded: 'انحجزت لغيره',
  declined: 'رفض',
};

const YES_WORDS = ['1', '١', 'نعم', 'اي', 'ايوه', 'أي', 'أكيد', 'اكيد', 'تأكيد', 'احجزه', 'احجزي', 'تم', 'موافق', 'ابغى', 'أبغى', 'يلا', 'ok', 'yes'];
const NO_WORDS = ['2', '٢', 'لا', 'مو', 'ما ابغى', 'ما أبي', 'ما يناسبني', 'ما يناسب', 'بعدين', 'الغ', 'الغي', 'إلغاء', 'الغاء', 'no'];

function utcStamp(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

function nowUtc() {
  return utcStamp(Date.now());
}

function minutesFrom(biz) {
  const value = Number(biz && biz.waitlist_offer_minutes);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : DEFAULT_OFFER_MINUTES;
}

function money(biz, amount) {
  const labels = { SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال' };
  const label = labels[biz && biz.currency] || (biz && biz.currency) || 'ريال';
  return Number(amount || 0).toLocaleString('en-US') + ' ' + label;
}

function serviceOf(db, id) {
  return id ? db.prepare('SELECT * FROM services WHERE id = ?').get(id) : null;
}

function doctorOf(db, id) {
  return id ? db.prepare('SELECT * FROM doctors WHERE id = ?').get(id) : null;
}

function slotLabel(startAt) {
  const text = String(startAt || '');
  if (text.length < 16) return text;
  return formatDateAr(text.slice(0, 10)) + ' — ' + formatTimeAr(text.slice(11, 16));
}

// The offered slot on an English screen: the same slot, with the date and the
// clock read the way an English line reads. The WhatsApp message keeps the
// Arabic label above — the patient reads Arabic.
function slotLabelEn(startAt) {
  const text = String(startAt || '');
  if (text.length < 16) return text;
  return i18n.dateEn(text.slice(0, 10)) + ' — ' + i18n.timeEn(text.slice(11, 16));
}

function weekdayLabel(date) {
  const ms = Date.parse(String(date) + 'T00:00:00Z');
  if (!Number.isFinite(ms)) return '';
  return AR_WEEKDAYS[new Date(ms).getUTCDay()];
}

/* ---------------- the entries ---------------- */

function addEntry(db, businessId, data) {
  const input = data || {};
  const name = String(input.name || input.patient_name || '').trim().slice(0, 120);
  const phone = String(input.phone || input.patient_phone || '').trim().slice(0, 40);
  if (!name) return { ok: false, error: 'name_required' };
  const key = crm.phoneKey(phone);
  if (!key || key.length < 6) return { ok: false, error: 'phone_required' };

  let serviceId = input.serviceId ? Number(input.serviceId) : null;
  if (serviceId) {
    const service = db.prepare('SELECT id FROM services WHERE id = ? AND business_id = ?').get(serviceId, businessId);
    if (!service) serviceId = null;
  }
  let doctorId = input.doctorId ? Number(input.doctorId) : null;
  if (doctorId) {
    const doctor = db.prepare('SELECT id FROM doctors WHERE id = ? AND business_id = ?').get(doctorId, businessId);
    if (!doctor) doctorId = null;
  }

  const days = String(input.preferredDays || input.days || '').trim().slice(0, 200) || null;
  const times = String(input.preferredTimes || input.times || '').trim().slice(0, 200) || null;
  const notes = String(input.notes || '').trim().slice(0, 400) || null;
  const source = input.source === 'chat' ? 'chat' : 'staff';

  const info = db.prepare(
    `INSERT INTO waitlist (business_id, patient_name, patient_phone, phone_key, service_id, doctor_id,
       preferred_days, preferred_times, notes, source, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`
  ).run(businessId, name, phone, key, serviceId, doctorId, days, times, notes, source);

  crm.ensureCustomer(db, businessId, { name, phone });
  return { ok: true, entry: db.prepare('SELECT * FROM waitlist WHERE id = ?').get(info.lastInsertRowid) };
}

function entryFor(db, id, businessId) {
  const row = db.prepare('SELECT * FROM waitlist WHERE id = ?').get(id);
  if (!row) return null;
  if (businessId && row.business_id !== businessId) return null;
  return row;
}

function removeEntry(db, id, businessId) {
  const row = entryFor(db, id, businessId);
  if (!row) return { ok: false, error: 'not_found' };
  db.prepare('DELETE FROM waitlist WHERE id = ?').run(row.id);
  return { ok: true };
}

function listEntries(db, businessId, options) {
  const opts = options || {};
  const rows = db.prepare('SELECT * FROM waitlist WHERE business_id = ? ORDER BY id').all(businessId);
  const filtered = opts.state ? rows.filter((row) => row.state === opts.state) : rows;
  const services = db.prepare('SELECT id, name, price FROM services WHERE business_id = ?').all(businessId);
  const doctors = db.prepare('SELECT id, name FROM doctors WHERE business_id = ?').all(businessId);
  const byService = new Map(services.map((s) => [s.id, s]));
  const byDoctor = new Map(doctors.map((d) => [d.id, d]));
  return filtered.map((row) => Object.assign({}, row, {
    service_name: (byService.get(row.service_id) || {}).name || 'أي خدمة',
    doctor_name: (byDoctor.get(row.doctor_id) || {}).name || '',
    state_label: STATE_LABEL[row.state] || row.state,
  }));
}

function listOffers(db, businessId, options) {
  const opts = options || {};
  const rows = db.prepare('SELECT * FROM waitlist_offers WHERE business_id = ? ORDER BY id DESC').all(businessId);
  const filtered = opts.state ? rows.filter((row) => row.state === opts.state) : rows;
  return filtered.map((row) => Object.assign({}, row, {
    slot_label: opts.lang === 'en' ? slotLabelEn(row.slot_start_at) : slotLabel(row.slot_start_at),
    state_label: OFFER_LABEL[row.state] || row.state,
    minutes_left: Math.max(0, Math.round((Date.parse(row.expires_at.replace(' ', 'T') + 'Z') - Date.now()) / 60000)),
  }));
}

function stats(db, businessId) {
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  const entries = db.prepare('SELECT * FROM waitlist WHERE business_id = ?').all(businessId);
  const offers = db.prepare('SELECT * FROM waitlist_offers WHERE business_id = ?').all(businessId);
  const services = new Map(db.prepare('SELECT id, price FROM services WHERE business_id = ?').all(businessId).map((s) => [s.id, s]));
  const recovered = offers.filter((row) => row.state === 'confirmed');
  const value = recovered.reduce((sum, row) => sum + Number((services.get(row.slot_service_id) || {}).price || 0), 0);
  return {
    waiting: entries.filter((row) => row.state === 'waiting').length,
    onList: entries.filter((row) => row.state === 'waiting' || row.state === 'offered').length,
    offered: entries.filter((row) => row.state === 'offered').length,
    liveOffers: offers.filter((row) => row.state === 'sent').length,
    offersSent: offers.length,
    recovered: recovered.length,
    recoveredValue: value,
    declined: entries.filter((row) => row.state === 'declined' || row.declines >= MAX_DECLINES).length,
    booked: entries.filter((row) => row.state === 'booked').length,
    currency: (biz && biz.currency) || 'SAR',
    offerMinutes: minutesFrom(biz),
  };
}

/* ---------------- matching ---------------- */

function offeredToday(db, businessId, phoneKey) {
  const row = db.prepare(
    `SELECT COUNT(*) c FROM waitlist_offers
      WHERE business_id = ? AND phone_key = ? AND date(created_at) = date('now')`
  ).get(businessId, phoneKey);
  return (row ? row.c : 0) > 0;
}

function offeredThisSlot(db, doctorId, startAt) {
  const rows = db.prepare('SELECT phone_key FROM waitlist_offers WHERE slot_doctor_id = ? AND slot_start_at = ?').all(doctorId, startAt);
  return new Set(rows.map((row) => row.phone_key));
}

// Who could take this slot: waiting, not opted out, not offered anything today,
// has not declined twice, and (when the entry names a service or doctor) it is
// the same one.

/* ---------------- what the patient actually asked for ----------------
   The entry keeps the patient's own words about when they can come. Offering a
   slot outside them is not an offer, it is a phone call they have to turn down,
   so the words are read before the offer is made. Text we cannot read is left
   as no constraint: a patient is never dropped for writing "أي وقت يناسب". */
const DAY_PARTS = [
  // "بعد العصر" is the evening, not the afternoon: it is the common way a
  // patient says "any time after four".
  { re: /بعد العصر/, from: 16 * 60, to: 24 * 60 },
  { re: /صبح|صباح/, from: 5 * 60, to: 12 * 60 },
  { re: /ظهر/, from: 11 * 60, to: 15 * 60 },
  { re: /عصر|بعد الظهر/, from: 12 * 60, to: 17 * 60 },
  { re: /مساء|مغرب|ليل|عشاء/, from: 16 * 60, to: 24 * 60 },
];

function preferredDayNumbers(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const found = new Set();
  for (const part of raw.split(/[،,\/\s]+/)) {
    const day = weekdayFromText(part);
    if (day != null) found.add(day);
  }
  if (!found.size) {
    const whole = weekdayFromText(raw);
    if (whole != null) found.add(whole);
  }
  // "1، 3" or "٠ و ٢": a weekday number typed instead of a name.
  for (const digit of normalizeDigits(raw).match(/\d/g) || []) {
    const n = Number(digit);
    if (n >= 0 && n <= 6) found.add(n);
  }
  return found.size ? found : null;
}

function preferredWindow(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const norm = normalizeDigits(normalizeArabic(raw));
  const range = /(\d{1,2})(?::(\d{2}))?\s*(?:-|–|—|الى|إلى|لحد)\s*(\d{1,2})(?::(\d{2}))?/.exec(norm);
  if (range) {
    const from = Number(range[1]) * 60 + Number(range[2] || 0);
    const to = Number(range[3]) * 60 + Number(range[4] || 0);
    if (to > from) return { from, to };
  }
  const single = /(\d{1,2})(?::(\d{2}))?/.exec(norm);
  if (single) {
    const at = Number(single[1]) * 60 + Number(single[2] || 0);
    // "around nine" is the honest reading of a single number.
    return { from: Math.max(0, at - 60), to: Math.min(24 * 60, at + 60) };
  }
  for (const part of DAY_PARTS) {
    if (part.re.test(norm)) return { from: part.from, to: part.to };
  }
  return null;
}

function matchesPreferences(entry, slot) {
  const days = preferredDayNumbers(entry.preferred_days);
  if (days) {
    const day = Number(weekdayOf(String(slot.startAt).slice(0, 10)));
    if (!days.has(day)) return false;
  }
  const win = preferredWindow(entry.preferred_times) || preferredWindow(entry.preferred_days);
  if (win) {
    const minutes = toMinutes(String(slot.startAt).slice(11, 16));
    if (minutes == null || minutes < win.from || minutes >= win.to) return false;
  }
  return true;
}

function candidatesFor(db, businessId, slot, options) {
  const opts = options || {};
  const alreadyOffered = offeredThisSlot(db, slot.doctorId, slot.startAt);
  const rows = db.prepare(
    `SELECT * FROM waitlist WHERE business_id = ? AND state = 'waiting' AND declines < ?
      ORDER BY priority DESC, created_at, id`
  ).all(businessId, MAX_DECLINES);

  return rows.filter((row) => {
    if (row.service_id && slot.serviceId && row.service_id !== slot.serviceId) return false;
    if (row.doctor_id && slot.doctorId && row.doctor_id !== slot.doctorId) return false;
    // The days and times the patient named come before anything else.
    if (!matchesPreferences(row, slot)) return false;
    if (alreadyOffered.has(row.phone_key)) return false;
    if (opts.excludePhoneKey && row.phone_key === opts.excludePhoneKey) return false;
    if (optout.isOptedOut(db, businessId, row.patient_phone)) return false;
    if (offeredToday(db, businessId, row.phone_key)) return false;
    return true;
  });
}

// The Arabic message the patient receives. Natural Gulf Arabic, the service,
// the day and time, how to confirm, and when the offer ends.
function buildOfferMessage(biz, entry, slot, minutes) {
  const service = slot.serviceName || 'موعد';
  const doctor = slot.doctorName ? ' مع ' + slot.doctorName : '';
  const lines = [
    `هلا ${entry.patient_name}،`,
    `صار عندنا موعد فاضي في ${biz.name}:`,
    `${service}${doctor} — ${slotLabel(slot.startAt)}`,
    `العرض لك ${minutes} دقيقة، وأول واحد يأكد ياخذه.`,
    'رد بـ "1" للتأكيد، أو "2" لو ما يناسبك.',
  ];
  return lines.join('\n');
}

function createOffer(db, biz, entry, slot, options) {
  const opts = options || {};
  const minutes = minutesFrom(biz);
  const message = buildOfferMessage(biz, entry, slot, minutes);
  const expiresAt = utcStamp(Date.now() + minutes * 60000);
  const info = db.prepare(
    `INSERT INTO waitlist_offers (business_id, waitlist_id, patient_name, patient_phone, phone_key,
       freed_booking_id, slot_doctor_id, slot_service_id, slot_start_at, slot_end_at, expires_at, state, message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?)`
  ).run(
    biz.id, entry.id, entry.patient_name, entry.patient_phone, entry.phone_key,
    opts.freedBookingId || null, slot.doctorId, slot.serviceId, slot.startAt, slot.endAt, expiresAt, message
  );
  db.prepare("UPDATE waitlist SET state = 'offered', updated_at = datetime('now') WHERE id = ?").run(entry.id);
  const offer = db.prepare('SELECT * FROM waitlist_offers WHERE id = ?').get(info.lastInsertRowid);
  return Object.assign({}, offer, {
    business_id: biz.id,
    patient_name: entry.patient_name,
    message,
    slot_label: slotLabel(slot.startAt),
    minutes,
  });
}

function slotFromBooking(db, row) {
  const service = serviceOf(db, row.service_id);
  const doctor = doctorOf(db, row.doctor_id);
  return {
    doctorId: row.doctor_id,
    serviceId: row.service_id,
    startAt: row.start_at,
    endAt: row.end_at,
    serviceName: service ? service.name : '',
    doctorName: doctor ? doctor.name : '',
  };
}

// A booking was cancelled: offer the freed slot to the waitlist.
function recoverSlot(db, businessId, cancelled, options) {
  const opts = options || {};
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return { ok: false, error: 'business_not_found' };
  if (!biz.waitlist_enabled) return { ok: true, offers: [], skipped: 'disabled' };

  const slot = cancelled.start_at
    ? slotFromBooking(db, cancelled)
    : Object.assign({}, cancelled, { startAt: cancelled.start_at, endAt: cancelled.end_at });
  if (!slot.startAt || !slot.doctorId || !slot.serviceId) return { ok: false, error: 'slot_incomplete' };

  // A slot in the past is not worth offering. Today is the clinic's own date,
  // read from the same clock as the rest of the booking: a UTC date drifts a
  // day behind Riyadh, and a pinned clock in a test has to reach this line too
  // or the suite passes in the morning and fails the next day.
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  if (String(slot.startAt).slice(0, 10) < today) return { ok: true, offers: [], skipped: 'past' };

  // The slot may already be in someone's hands from an earlier offer: then this
  // cancellation has nothing new to give, and the queue keeps its place.
  if (liveOfferOnSlot(db, slot.doctorId, slot.startAt)) return { ok: true, offers: [], skipped: 'already_offered' };
  const excludePhoneKey = opts.excludePhoneKey != null
    ? opts.excludePhoneKey
    : crm.phoneKey(cancelled.patient_phone || '');
  const candidates = candidatesFor(db, businessId, slot, { excludePhoneKey });
  const batch = candidates.slice(0, opts.batch || BATCH);
  const offers = batch.map((entry) => createOffer(db, biz, entry, slot, { freedBookingId: cancelled.id }));
  return { ok: true, offers, slot };
}

/* ---------------- answering the offer ---------------- */

function liveOfferFor(db, businessId, phone) {
  const key = crm.phoneKey(phone);
  if (!key) return null;
  return db.prepare(
    `SELECT * FROM waitlist_offers WHERE business_id = ? AND phone_key = ? AND state = 'sent'
       ORDER BY id DESC LIMIT 1`
  ).get(businessId, key) || null;
}

// The sweep can take an offer back a heartbeat before the patient's yes arrives.
// The offer is no longer live, but the patient is still a person waiting for an
// answer: the reply path looks back at the offer that just expired so the late
// yes is answered here and never handed to the general assistant. A day is the
// limit, so an old offer does not hijack an ordinary message months later.
function recentlyExpiredFor(db, businessId, phone, now) {
  const key = crm.phoneKey(phone);
  if (!key) return null;
  const row = db.prepare(
    `SELECT * FROM waitlist_offers WHERE business_id = ? AND phone_key = ? AND state = 'expired'
       ORDER BY id DESC LIMIT 1`
  ).get(businessId, key);
  if (!row) return null;
  const when = Date.parse(String(row.resolved_at || row.expires_at || '').replace(' ', 'T') + 'Z');
  if (!Number.isFinite(when)) return null;
  const age = ((now == null ? Date.now() : now) - when) / 3600000;
  return age >= 0 && age <= 24 ? row : null;
}

function isExpired(offer, now) {
  const stamp = Date.parse(String(offer.expires_at).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(stamp)) return false;
  return stamp <= (now == null ? Date.now() : now);
}

// A held booking occupies its time just like a confirmed one: it is a slot the
// clinic has promised to somebody until the morning shift closes it. Reading
// only 'confirmed' here made a held slot look free, and the waitlist would
// offer a time that was already taken.
function slotStillFree(db, doctorId, startAt) {
  return !db.prepare(
    "SELECT 1 FROM bookings WHERE doctor_id = ? AND start_at = ? AND status IN ('confirmed', 'pending')"
  ).get(doctorId, startAt);
}

// One live offer per slot, always. A slot offered to two people at once is two
// patients told they can have an appointment that only one of them can keep.
function liveOfferOnSlot(db, doctorId, startAt) {
  return db.prepare(
    "SELECT * FROM waitlist_offers WHERE slot_doctor_id = ? AND slot_start_at = ? AND state = 'sent' ORDER BY id LIMIT 1"
  ).get(doctorId, startAt) || null;
}

function supersedeOthers(db, offer) {
  const others = db.prepare(
    `SELECT * FROM waitlist_offers WHERE slot_doctor_id = ? AND slot_start_at = ? AND state = 'sent' AND id <> ?`
  ).all(offer.slot_doctor_id, offer.slot_start_at, offer.id);
  for (const other of others) {
    db.prepare("UPDATE waitlist_offers SET state = 'superseded', resolved_at = datetime('now') WHERE id = ?").run(other.id);
    db.prepare("UPDATE waitlist SET state = 'waiting', updated_at = datetime('now') WHERE id = ? AND state = 'offered'").run(other.waitlist_id);
  }
  return others;
}

function confirmOffer(db, businessId, offerId, options) {
  const opts = options || {};
  const run = db.transaction(() => {
    const offer = db.prepare('SELECT * FROM waitlist_offers WHERE id = ? AND business_id = ?').get(offerId, businessId);
    if (!offer) return { ok: false, error: 'offer_not_found' };
    if (offer.state !== 'sent') return { ok: false, error: 'offer_closed', state: offer.state };
    if (isExpired(offer, opts.now)) {
      db.prepare("UPDATE waitlist_offers SET state = 'expired', resolved_at = datetime('now') WHERE id = ?").run(offer.id);
      db.prepare("UPDATE waitlist SET state = 'waiting', updated_at = datetime('now') WHERE id = ? AND state = 'offered'").run(offer.waitlist_id);
      return { ok: false, error: 'offer_expired' };
    }
    if (!slotStillFree(db, offer.slot_doctor_id, offer.slot_start_at)) {
      db.prepare("UPDATE waitlist_offers SET state = 'superseded', resolved_at = datetime('now') WHERE id = ?").run(offer.id);
      db.prepare("UPDATE waitlist SET state = 'waiting', updated_at = datetime('now') WHERE id = ? AND state = 'offered'").run(offer.waitlist_id);
      return { ok: false, error: 'slot_taken' };
    }

    const entry = db.prepare('SELECT * FROM waitlist WHERE id = ?').get(offer.waitlist_id);
    const date = String(offer.slot_start_at).slice(0, 10);
    const time = String(offer.slot_start_at).slice(11, 16);
    const created = booking.createBooking(db, {
      businessId,
      doctorId: offer.slot_doctor_id,
      serviceId: offer.slot_service_id,
      patientName: (entry && entry.patient_name) || offer.patient_name || 'مريض',
      patientPhone: (entry && entry.patient_phone) || offer.patient_phone,
      date,
      time,
      source: 'waitlist',
      notes: 'من قائمة الانتظار',
      nowOverride: opts.nowOverride,
      // The same rule as an overnight booking: a yes outside business hours is
      // a hold the morning shift closes, not a promise nobody is there to keep.
      hold: booking.closedNow(db, businessId),
    });
    if (!created.ok) {
      db.prepare("UPDATE waitlist_offers SET state = 'superseded', resolved_at = datetime('now') WHERE id = ?").run(offer.id);
      db.prepare("UPDATE waitlist SET state = 'waiting', updated_at = datetime('now') WHERE id = ? AND state = 'offered'").run(offer.waitlist_id);
      return { ok: false, error: created.error || 'booking_failed' };
    }
    notifications.emit(db, businessId, {
      kind: 'waitlist',
      title: 'عرض انتظار انحجز',
      titleEn: 'A waitlist offer was taken',
      body: `${(entry && entry.patient_name) || offer.patient_name || 'مريض'} — ${date} ${time}`,
      bodyEn: `${(entry && entry.patient_name) || offer.patient_name || 'A patient'} — ${date} ${time}`,
      entityType: 'offer',
      entityId: offer.id,
      href: '/waitlist',
      patientName: (entry && entry.patient_name) || offer.patient_name || null,
    }, { dedupeKey: 'waitlist:' + offer.id, actorStaffId: opts.actorStaffId });

    db.prepare(
      "UPDATE waitlist_offers SET state = 'confirmed', booking_id = ?, resolved_at = datetime('now') WHERE id = ?"
    ).run(created.booking.id, offer.id);
    db.prepare("UPDATE waitlist SET state = 'booked', updated_at = datetime('now') WHERE id = ?").run(offer.waitlist_id);
    const losers = supersedeOthers(db, offer);
    return { ok: true, offer, booking: created.booking, service: created.service, doctor: created.doctor, losers, held: Boolean(created.held) };
  });
  return run();
}

function declineOffer(db, businessId, offerId, options) {
  const opts = options || {};
  const run = db.transaction(() => {
    const offer = db.prepare('SELECT * FROM waitlist_offers WHERE id = ? AND business_id = ?').get(offerId, businessId);
    if (!offer) return { ok: false, error: 'offer_not_found' };
    if (offer.state !== 'sent') return { ok: false, error: 'offer_closed', state: offer.state };
    db.prepare("UPDATE waitlist_offers SET state = 'declined', resolved_at = datetime('now') WHERE id = ?").run(offer.id);
    db.prepare("UPDATE waitlist SET declines = declines + 1, updated_at = datetime('now') WHERE id = ?").run(offer.waitlist_id);
    const entry = db.prepare('SELECT * FROM waitlist WHERE id = ?').get(offer.waitlist_id);
    const state = entry && entry.declines >= MAX_DECLINES ? 'declined' : 'waiting';
    db.prepare('UPDATE waitlist SET state = ?, updated_at = datetime(\'now\') WHERE id = ?').run(state, offer.waitlist_id);
    return { ok: true, offer, entry, state };
  });
  const result = run();
  // The slot is free again: the next patient in line gets a shot at it.
  if (result.ok && !opts.noNext) {
    result.next = offerNext(db, businessId, {
      doctorId: result.offer.slot_doctor_id,
      serviceId: result.offer.slot_service_id,
      startAt: result.offer.slot_start_at,
      endAt: result.offer.slot_end_at,
    }, opts);
  }
  return result;
}

// Offer a specific slot to the next patient who has not seen it yet.
function offerNext(db, businessId, slot, options) {
  const opts = options || {};
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz || !biz.waitlist_enabled) return [];
  if (!slotStillFree(db, slot.doctorId, slot.startAt)) return [];
  const today = nowParts(biz.timezone || 'Asia/Riyadh').date;
  if (String(slot.startAt).slice(0, 10) < today) return [];
  const enriched = Object.assign({}, slot, {
    serviceName: slot.serviceName || (serviceOf(db, slot.serviceId) || {}).name || '',
    doctorName: slot.doctorName || (doctorOf(db, slot.doctorId) || {}).name || '',
  });
  const candidates = candidatesFor(db, businessId, enriched, opts);
  if (liveOfferOnSlot(db, enriched.doctorId, enriched.startAt)) return [];
  const batch = candidates.slice(0, opts.batch || 1);
  return batch.map((entry) => createOffer(db, biz, entry, enriched, {}));
}

// Expire every offer whose clock ran out, then hand the slot to the next one.
function expireDue(db, options) {
  const opts = options || {};
  const now = opts.now == null ? Date.now() : opts.now;
  const rows = db.prepare("SELECT * FROM waitlist_offers WHERE state = 'sent' ORDER BY id").all();
  const expired = [];
  const offers = [];
  for (const offer of rows) {
    if (!isExpired(offer, now)) continue;
    db.prepare("UPDATE waitlist_offers SET state = 'expired', resolved_at = COALESCE(resolved_at, datetime('now')) WHERE id = ?").run(offer.id);
    db.prepare("UPDATE waitlist SET state = 'waiting', updated_at = datetime('now') WHERE id = ? AND state = 'offered'").run(offer.waitlist_id);
    expired.push(offer);
    const next = offerNext(db, offer.business_id, {
      doctorId: offer.slot_doctor_id,
      serviceId: offer.slot_service_id,
      startAt: offer.slot_start_at,
      endAt: offer.slot_end_at,
    }, opts);
    offers.push(...next);
  }
  return { expired, offers };
}

// Staff action: offer this waiting patient the soonest free slot for their service.
function offerNow(db, businessId, entryId, options) {
  const opts = options || {};
  const entry = entryFor(db, entryId, businessId);
  if (!entry) return { ok: false, error: 'entry_not_found' };
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  const service = entry.service_id
    ? serviceOf(db, entry.service_id)
    : db.prepare('SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id LIMIT 1').get(businessId);
  if (!service) return { ok: false, error: 'no_service' };
  const doctors = entry.doctor_id
    ? [doctorOf(db, entry.doctor_id)].filter(Boolean)
    : db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(businessId);
  if (!doctors.length) return { ok: false, error: 'no_doctor' };

  const days = booking.nextOpenDays(db, {
    businessId, doctorId: doctors[0].id, durationMinutes: service.duration_minutes, count: 1, nowOverride: opts.nowOverride,
  });
  const day = days[0];
  if (!day || !day.slots.length) return { ok: false, error: 'no_slots' };
  const slotTime = day.slots[0];
  const slot = {
    doctorId: doctors[0].id,
    serviceId: service.id,
    startAt: day.date + ' ' + slotTime.time,
    endAt: day.date + ' ' + slotTime.end,
    serviceName: service.name,
    doctorName: doctors[0].name,
  };
  if (!slotStillFree(db, slot.doctorId, slot.startAt)) return { ok: false, error: 'slot_taken' };
  const offer = createOffer(db, biz, entry, slot, {});
  return { ok: true, offer };
}

/* ---------------- the patient's reply ---------------- */

function isYes(text) {
  const clean = normalizeArabic(text).trim();
  if (!clean) return false;
  return YES_WORDS.some((word) => clean === normalizeArabic(word));
}

function isNo(text) {
  const clean = normalizeArabic(text).trim();
  if (!clean) return false;
  return NO_WORDS.some((word) => clean === normalizeArabic(word) || clean.startsWith(normalizeArabic(word) + ' '));
}

// The slot went while the patient was reading. Find the next time that matches
// what they asked for, so the answer to their yes is another offer and not an
// apology.
function nextMatchingOffer(db, businessId, offer) {
  const entry = db.prepare('SELECT * FROM waitlist WHERE id = ?').get(offer.waitlist_id);
  if (!entry) return null;
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  const service = serviceOf(db, offer.slot_service_id);
  const doctor = doctorOf(db, offer.slot_doctor_id);
  if (!biz || !service || !doctor) return null;
  const days = booking.nextOpenDays(db, {
    businessId, doctorId: doctor.id, durationMinutes: service.duration_minutes, count: 5,
  });
  for (const day of days) {
    for (const free of day.slots) {
      const slot = {
        doctorId: doctor.id,
        serviceId: service.id,
        startAt: day.date + ' ' + free.time,
        endAt: day.date + ' ' + free.end,
        serviceName: service.name,
        doctorName: doctor.name,
      };
      if (slot.startAt === offer.slot_start_at) continue;
      if (!matchesPreferences(entry, slot)) continue;
      if (!slotStillFree(db, slot.doctorId, slot.startAt)) continue;
      return createOffer(db, biz, entry, slot, {});
    }
  }
  return null;
}

// Called before the bot answers: if this patient has a live offer and the
// message is a yes or a no, the waitlist handles it instead.
function handleReply(db, businessId, phone, text, options) {
  const offer = liveOfferFor(db, businessId, phone) || recentlyExpiredFor(db, businessId, phone);
  if (!offer) return { handled: false };
  const opts = options || {};

  if (isExpired(offer)) {
    db.prepare("UPDATE waitlist_offers SET state = 'expired', resolved_at = datetime('now') WHERE id = ?").run(offer.id);
    db.prepare("UPDATE waitlist SET state = 'waiting', updated_at = datetime('now') WHERE id = ? AND state = 'offered'").run(offer.waitlist_id);
    // A late yes is a patient who still wants an appointment. Answering nothing,
    // or letting the general assistant improvise, is how he is lost.
    const ended = 'انتهى وقت العرض قبل ما يوصلنا ردك، فما حجزت لك الموعد اللي عرضناه.';
    const next = nextMatchingOffer(db, businessId, offer);
    if (next) {
      return {
        handled: true,
        kind: 'expired',
        replies: [ended + '\nهذا أقرب موعد ثاني يناسبك:', next.message],
        offer: next,
      };
    }
    db.prepare("UPDATE waitlist SET priority = priority + 1, updated_at = datetime('now') WHERE id = ?").run(offer.waitlist_id);
    return {
      handled: true,
      kind: 'expired',
      replies: [ended + '\nما فيه موعد ثاني يناسبك الحين، ورجّعناك في أول قائمة الانتظار: أول ما يفضى موعد يناسبك نعرضه عليك.'],
    };
  }
  if (isNo(text)) {
    const result = declineOffer(db, businessId, offer.id, opts);
    const replies = ['تمام، ما عاد نعرض عليك هذا الموعد. لو تبغى موعد ثاني كلمنا في أي وقت.'];
    return { handled: true, kind: 'declined', replies, result, next: result.next || [] };
  }
  if (!isYes(text)) return { handled: false };

  const result = confirmOffer(db, businessId, offer.id, opts);
  if (!result.ok) {
    if (result.error === 'offer_expired') return { handled: true, kind: 'expired', replies: ['انتهى وقت العرض قبل ما يوصلنا ردك. لو تبغى، اكتب "أبغى موعد" ونساعدك.'] };
    // The slot went between the offer and this yes. Saying "we will offer you
    // something soon" and then going quiet is how a patient waits for a message
    // that never comes, so he is told plainly and handed the next thing that
    // matches, or his place at the front of the queue back.
    const lost = 'الموعد اللي عرضناه عليك انحجز قبلك قبل ما يوصلنا ردك، وما حجزته لك على موعد محجوز.';
    const next = nextMatchingOffer(db, businessId, offer);
    if (next) {
      return {
        handled: true,
        kind: 'moved',
        replies: [lost + '\nهذا أقرب موعد ثاني يناسبك:', next.message],
        result,
        offer: next,
      };
    }
    db.prepare("UPDATE waitlist SET priority = priority + 1, updated_at = datetime('now') WHERE id = ?").run(offer.waitlist_id);
    return {
      handled: true,
      kind: 'failed',
      replies: [lost + '\nما فيه موعد ثاني يناسبك الحين، ورجّعناك في أول قائمة الانتظار: أول ما يفضى موعد يناسبك نعرضه عليك.'],
      result,
    };
  }
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (result.held) {
    return {
      handled: true,
      kind: 'confirmed',
      replies: [
        'تم حفظ الموعد لك ✓\n' +
        'الخدمة: ' + result.service.name + '\n' +
        'الطبيب: ' + result.doctor.name + '\n' +
        'الموعد: ' + slotLabel(result.booking.start_at) + '\n' +
        'العيادة مقفلة الآن، وموظف الاستقبال يثبّت لك الموعد أول ما يفتح. الموعد محفوظ لك.',
      ],
      result,
    };
  }
  const replies = [
    'تم حجز الموعد ✓\n' +
    'الخدمة: ' + result.service.name + '\n' +
    'الطبيب: ' + result.doctor.name + '\n' +
    'الموعد: ' + slotLabel(result.booking.start_at) + '\n' +
    'السعر: ' + money(biz, result.service.price) + '\n' +
    'رقم الحجز: ' + result.booking.id,
    'ننتظرك في ' + biz.name + '.',
  ];
  return { handled: true, kind: 'confirmed', replies, result };
}

// Best effort: put the offer in the patient's thread and send it on WhatsApp
// when the clinic has a connected channel.
// A message the clinic starts rather than answers. Inside the 24-hour window
// free text arrives; outside it WhatsApp refuses it, and an offer that never
// arrives is a slot that sits idle while the patient waits for a message that
// is not coming. Outside the window it goes on the clinic's approved template,
// with the same details in the documented order.
async function sendStarted(db, businessId, phone, text, params, options) {
  const booking = require('./booking');
  const whatsapp = require('./whatsapp');
  const session = booking.findSession(db, businessId, phone);
  const win = booking.freeTextWindow(db, session && session.id);
  if (win.inside) return whatsapp.sendToCustomer(db, businessId, phone, text, options);
  const name = whatsapp.templates(db, businessId).reminder;
  if (!name) return { ok: false, error: 'no_template' };
  return whatsapp.sendTemplate(db, businessId, phone, name, params, options);
}

function offerParams(db, offer) {
  const biz = db.prepare('SELECT name FROM businesses WHERE id = ?').get(offer.business_id) || {};
  const service = serviceOf(db, offer.slot_service_id) || {};
  const startAt = String(offer.slot_start_at || '');
  return [
    offer.patient_name || '',
    biz.name || '',
    service.name || '',
    startAt.slice(0, 10),
    startAt.slice(11, 16),
    '',
  ];
}

async function deliver(db, offers, options) {
  const out = [];
  const bot = require('./bot');
  const whatsapp = require('./whatsapp');
  for (const offer of offers || []) {
    try {
      const thread = whatsapp.sessionForPhone(db, offer.business_id, offer.patient_phone, offer.patient_name);
      bot.addMessage(db, thread.id, 'bot', offer.message);
      const sent = await sendStarted(db, offer.business_id, offer.patient_phone, offer.message, offerParams(db, offer), options);
      out.push({ offerId: offer.id, sessionId: thread.id, sent });
    } catch (err) {
      out.push({ offerId: offer.id, error: err.message });
    }
  }
  return out;
}

async function deliverNotice(db, businessId, phone, body, name, options) {
  const bot = require('./bot');
  const whatsapp = require('./whatsapp');
  try {
    const thread = whatsapp.sessionForPhone(db, businessId, phone, name);
    bot.addMessage(db, thread.id, 'bot', body);
    const sent = await sendStarted(db, businessId, phone, body, [name || '', '', '', '', '', ''], options);
    return { ok: true, sessionId: thread.id, sent };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  liveOfferOnSlot,
  STATE_LABEL,
  OFFER_LABEL,
  MAX_DECLINES,
  DEFAULT_OFFER_MINUTES,
  addEntry,
  entryFor,
  removeEntry,
  listEntries,
  listOffers,
  stats,
  candidatesFor,
  buildOfferMessage,
  recoverSlot,
  confirmOffer,
  declineOffer,
  offerNext,
  offerNow,
  expireDue,
  handleReply,
  liveOfferFor,
  slotLabel,
  slotStillFree,
  weekdayLabel,
  deliver,
  deliverNotice,
  sendStarted,
  minutesFrom,
};
