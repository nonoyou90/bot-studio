'use strict';
// The platform layer: the owner's console across every clinic. One clinic's own
// pages read their rows through their scope; these queries are the ones that
// deliberately cross clinics, so every caller here must be the platform owner.
//
// Nothing in this file decides permission. Routes call staff.effectiveScope or
// requireAdmin first, and pass a businessId only when it is theirs.

const { nowParts, addDays, weekdayOf, formatDateAr, formatTimeAr, AR_WEEKDAYS } = require('./time');

const CANCELED = ['cancelled', 'canceled', 'no_show', 'noshow'];
const isCanceled = (status) => CANCELED.includes(String(status || ''));

function monthStart(today) {
  return today.slice(0, 8) + '01';
}

function money(value, currency) {
  const n = Number(value || 0);
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' ' + (currency === 'SAR' ? 'ر.س' : currency || 'ر.س');
}

// The bot's health for one clinic: of the conversations that started in the
// last 30 days, the share that got any reply at all (bot or staff). A clinic
// with no conversations has no health to report, and says so instead of 0%.
function health(db, businessId, today) {
  const from = addDays(today, -30) + ' 00:00';
  const total = db.prepare(
    'SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND created_at >= ?'
  ).get(businessId, from).c;
  if (!total) return null;
  const answered = db.prepare(
    `SELECT COUNT(DISTINCT s.id) c FROM chat_sessions s
       JOIN chat_messages m ON m.session_id = s.id AND m.role <> 'user'
      WHERE s.business_id = ? AND s.created_at >= ?`
  ).get(businessId, from).c;
  return Math.round((answered / total) * 1000) / 10;
}

// One row per clinic for the businesses list. Filters are applied in SQL, not
// in the template, so the tab counts and the rows always agree.
function listBusinesses(db, opts) {
  const options = opts || {};
  const today = options.today || nowParts('Asia/Riyadh').date;
  const q = String(options.q || '').trim();
  const tab = String(options.tab || 'all');

  const rows = db.prepare(
    `SELECT b.*,
            s.plan_key AS plan_key, s.status AS plan_status, s.trial_ends_at,
            (SELECT COUNT(*) FROM chat_sessions cs WHERE cs.business_id = b.id AND cs.created_at >= ?) AS conversations_month,
            (SELECT COUNT(*) FROM bookings bk WHERE bk.business_id = b.id AND bk.start_at >= ?) AS bookings_month,
            (SELECT COUNT(*) FROM bookings bk WHERE bk.business_id = b.id AND bk.start_at >= ? AND bk.status = 'confirmed') AS bookings_confirmed,
            (SELECT MAX(cs.updated_at) FROM chat_sessions cs WHERE cs.business_id = b.id) AS last_seen,
            (SELECT COUNT(*) FROM review_requests rr WHERE rr.business_id = b.id AND rr.status = 'pending') AS pending_reviews,
            (SELECT COUNT(*) FROM tickets t WHERE t.business_id = b.id AND t.status <> 'closed') AS open_tickets,
            (SELECT status FROM channels ch WHERE ch.business_id = b.id AND ch.kind = 'whatsapp') AS channel_status
       FROM businesses b
       LEFT JOIN subscriptions s ON s.business_id = b.id
      ORDER BY b.id`
  ).all(monthStart(today) + ' 00:00', monthStart(today) + ' 00:00', today + ' 00:00');

  const list = rows.map((row) => {
    const status = row.plan_status === 'active' ? 'active'
      : row.plan_status === 'trial' || !row.plan_status ? 'trial'
        : row.plan_status === 'paused' || row.plan_status === 'canceled' ? 'stopped'
          : row.plan_status;
    return Object.assign({}, row, {
      status,
      plan: row.plan_key || 'starter',
      health: health(db, row.id, today),
      attention: (row.pending_reviews || 0) > 0 || (row.open_tickets || 0) > 0
        || !row.bot_enabled || row.channel_status !== 'connected',
    });
  });

  const matches = (row) => {
    if (q) {
      const hay = [row.name, row.city, row.serial, row.phone, row.whatsapp].join(' ').toLowerCase();
      if (!hay.includes(q.toLowerCase())) return false;
    }
    if (options.vertical && options.vertical !== 'all' && row.vertical !== options.vertical) return false;
    if (tab === 'active') return row.status === 'active';
    if (tab === 'trial') return row.status === 'trial';
    if (tab === 'stopped') return row.status === 'stopped';
    if (tab === 'attention') return row.attention;
    return true;
  };

  const filtered = list.filter(matches);
  const counts = {
    all: list.length,
    active: list.filter((r) => r.status === 'active').length,
    trial: list.filter((r) => r.status === 'trial').length,
    stopped: list.filter((r) => r.status === 'stopped').length,
    attention: list.filter((r) => r.attention).length,
  };
  return { rows: filtered, counts, total: list.length };
}

function getBusiness(db, businessId) {
  return db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId) || null;
}

function hours(db, businessId) {
  const rows = db.prepare('SELECT * FROM business_hours WHERE business_id = ? ORDER BY weekday').all(businessId);
  const byDay = new Map(rows.map((row) => [row.weekday, row]));
  return AR_WEEKDAYS.map((label, weekday) => {
    const row = byDay.get(weekday) || { weekday, is_open: 0, start_time: '09:00', end_time: '21:00' };
    return { weekday, label, isOpen: Boolean(row.is_open), start: row.start_time, end: row.end_time };
  });
}

function services(db, businessId) {
  return db.prepare('SELECT * FROM services WHERE business_id = ? ORDER BY sort, id').all(businessId);
}

function team(db, businessId) {
  const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ? ORDER BY id').all(businessId).map((doc) => {
    const ranges = db.prepare('SELECT * FROM doctor_hours WHERE doctor_id = ? ORDER BY weekday, start_time').all(doc.id);
    return Object.assign({}, doc, { kind: 'doctor', ranges, hoursLabel: hoursLabel(ranges) });
  });
  const staffRows = db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? ORDER BY id').all(businessId)
    .map((row) => Object.assign({}, row, { kind: 'staff', ranges: [], hoursLabel: row.role === 'owner' ? 'مدير العيادة' : 'فريق الاستقبال' }));
  return doctors.concat(staffRows);
}

// A doctor's week in words a person reads at a glance: runs of days that share
// the same shift are said once, and a day that differs is said on its own.
function hoursLabel(ranges) {
  if (!ranges || !ranges.length) return 'بلا ساعات محددة';
  const { formatTimeAr } = require('./time');
  const byDay = {};
  for (const row of ranges) byDay[row.weekday] = row;
  const runs = [];
  for (let day = 0; day < 7; day += 1) {
    const row = byDay[day];
    if (!row) continue;
    const key = row.start_time + '-' + row.end_time;
    const last = runs[runs.length - 1];
    if (last && last.key === key && last.to === day - 1) {
      last.to = day;
    } else {
      runs.push({ key, from: day, to: day, start: row.start_time, end: row.end_time });
    }
  }
  const days = (run) => (run.from === run.to
    ? AR_WEEKDAYS[run.from]
    : AR_WEEKDAYS[run.from] + '–' + AR_WEEKDAYS[run.to]);
  return runs
    .map((run) => days(run) + ' ' + formatTimeAr(run.start) + ' – ' + formatTimeAr(run.end))
    .join(' · ');
}

// Bookings for the list view, newest first, with the filters the screen shows.
function bookingRows(db, businessId, opts) {
  const options = opts || {};
  const where = ['b.business_id = ?'];
  const params = [businessId];
  if (options.status && options.status !== 'all') {
    if (options.status === 'cancelled') {
      where.push("b.status IN ('cancelled','canceled','no_show','noshow')");
    } else {
      where.push('b.status = ?');
      params.push(options.status);
    }
  }
  if (options.doctor) {
    where.push('b.doctor_id = ?');
    params.push(Number(options.doctor));
  }
  if (options.q) {
    where.push('(b.patient_name LIKE ? OR b.patient_phone LIKE ?)');
    params.push('%' + options.q + '%', '%' + options.q + '%');
  }
  if (options.from) {
    where.push('b.start_at >= ?');
    params.push(options.from + ' 00:00');
  }
  if (options.to) {
    where.push('b.start_at <= ?');
    params.push(options.to + ' 23:59');
  }
  const rows = db.prepare(
    `SELECT b.*, s.name AS service_name, s.price AS price, d.name AS doctor_name
       FROM bookings b
       JOIN services s ON s.id = b.service_id
       JOIN doctors d ON d.id = b.doctor_id
      WHERE ${where.join(' AND ')}
      ORDER BY b.start_at ASC`
  ).all(...params);
  return rows;
}

// The day view: the clinic's week, then one day's appointments per doctor.
function weekOf(db, businessId, date) {
  const start = addDays(date, -((weekdayOf(date) + 1) % 7));
  const days = [];
  for (let i = 0; i < 7; i++) {
    const day = addDays(start, i);
    const count = db.prepare(
      "SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND start_at LIKE ? AND status NOT IN ('cancelled','canceled','no_show','noshow')"
    ).get(businessId, day + '%').c;
    const open = db.prepare('SELECT is_open FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekdayOf(day));
    days.push({ date: day, count, closed: open ? !open.is_open : false, isToday: day === date });
  }
  return days;
}

function dayView(db, businessId, date) {
  const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(businessId);
  const bookings = db.prepare(
    `SELECT b.*, s.name AS service_name, s.duration_minutes, s.price AS price, d.name AS doctor_name
       FROM bookings b
       JOIN services s ON s.id = b.service_id
       JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? AND b.start_at LIKE ?
      ORDER BY b.start_at`
  ).all(businessId, date + '%');

  // The timeline runs from the clinic's earliest opening to its latest closing
  // on that day, in whole hours, so the grid always fits what it holds.
  const open = db.prepare('SELECT * FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekdayOf(date));
  let startHour = open && open.is_open ? Number(String(open.start_time).slice(0, 2)) : 9;
  let endHour = open && open.is_open ? Math.max(startHour + 1, Number(String(open.end_time).slice(0, 2)) || 21) : 21;
  // A booking can sit outside the published hours: made before the hours
  // changed, or taken by hand at the counter. The grid has to hold everything
  // it draws, or the first appointment of the day renders on top of row one.
  for (const row of bookings) {
    const from = Number(String(row.start_at).slice(11, 13));
    const to = Number(String(row.end_at).slice(11, 13)) + (Number(String(row.end_at).slice(14, 16)) > 0 ? 1 : 0);
    if (Number.isFinite(from)) startHour = Math.max(0, Math.min(startHour, from));
    if (Number.isFinite(to)) endHour = Math.max(endHour, to);
  }

  const columns = doctors.map((doc) => ({
    doctor: doc,
    items: bookings.filter((b) => b.doctor_id === doc.id).map((b) => {
      const startMinutes = Number(b.start_at.slice(11, 13)) * 60 + Number(b.start_at.slice(14, 16));
      const endMinutes = Number(b.end_at.slice(11, 13)) * 60 + Number(b.end_at.slice(14, 16));
      return Object.assign({}, b, {
        offsetMinutes: startMinutes - startHour * 60,
        durationMinutes: Math.max(15, endMinutes - startMinutes),
        timeLabel: b.start_at.slice(11, 16),
      });
    }),
  }));

  const rows = [];
  for (let hour = startHour; hour < endHour; hour++) {
    rows.push({ hour, label: formatTimeAr(String(hour).padStart(2, '0') + ':00') });
  }

  const summary = {
    total: bookings.length,
    confirmed: bookings.filter((b) => b.status === 'confirmed').length,
    pending: bookings.filter((b) => b.status === 'pending').length,
    cancelled: bookings.filter((b) => isCanceled(b.status)).length,
    first: bookings.length ? bookings[0].start_at.slice(11, 16) : '',
    value: bookings.filter((b) => !isCanceled(b.status)).reduce((sum, b) => sum + Number(b.price || 0), 0),
  };

  return { date, dateLabel: formatDateAr(date), columns, rows, startHour, endHour, summary, bookings, doctors };
}

function bookingsPending(db, businessId) {
  return db.prepare(
    `SELECT b.*, s.name AS service_name, d.name AS doctor_name
       FROM bookings b
       JOIN services s ON s.id = b.service_id
       JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? AND b.status = 'pending'
      ORDER BY b.start_at LIMIT 6`
  ).all(businessId);
}

// The review queue: everything a clinic changed that the owner has to decide on.
function reviewQueue(db, opts) {
  const options = opts || {};
  const status = options.status || 'pending';
  const rows = db.prepare(
    `SELECT r.*, b.name AS business_name, b.serial AS business_serial, b.city AS business_city
       FROM review_requests r JOIN businesses b ON b.id = r.business_id
      WHERE r.status = ? ${options.businessId ? 'AND r.business_id = ?' : ''}
      ORDER BY CASE r.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, r.id DESC`
  ).all(...(options.businessId ? [status, options.businessId] : [status]));
  const counts = db.prepare(
    "SELECT status, COUNT(*) c FROM review_requests GROUP BY status"
  ).all().reduce((acc, row) => Object.assign(acc, { [row.status]: row.c }), {});
  return { rows, counts };
}

module.exports = {
  monthStart, money, health, isCanceled, listBusinesses, getBusiness, hours, services, team,
  bookingRows, weekOf, dayView, bookingsPending, reviewQueue, hoursLabel,
};
