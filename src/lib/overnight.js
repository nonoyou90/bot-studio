'use strict';
// What happened while the clinic was closed.
//
// A clinic that opens at nine wants one thing on the home screen: what came in
// overnight, and what still needs a person. The window is the last stretch the
// doors were shut, read from the hours the clinic actually recorded, and every
// number is a real query over that window. No hours recorded means no card,
// because a made-up window would put a number on the screen that means nothing.
const { nowParts, toMinutes, addDays, weekdayOf, toInstant, fromMinutes } = require('./time');

const DAYS_BACK = 14;

// The clinic's week, from the same place the bot reads it: the doctors' hours.
// If the card used a different source than the after-hours rule, the card would
// say the doors shut at nine while the bot was answering "we are closed" at
// three in the afternoon.
function weekHours(db, businessId) {
  const rows = db.prepare(
    `SELECT h.weekday, MIN(h.start_time) AS open, MAX(h.end_time) AS close
       FROM doctor_hours h JOIN doctors d ON d.id = h.doctor_id
      WHERE d.business_id = ? AND d.active = 1
      GROUP BY h.weekday`
  ).all(businessId);
  const out = new Map();
  for (const row of rows) out.set(Number(row.weekday), { open: row.open, close: row.close });
  return out;
}

function utcStamp(date, hhmm, tz) {
  const iso = toInstant(date + ' ' + (hhmm || '00:00'), tz);
  if (!iso) return null;
  return iso.slice(0, 19).replace('T', ' ');
}

// now is injectable so a test can stand at 3am on a Friday.
function lastClosedWindow(db, businessId, timezone, opts) {
  const tz = timezone || 'Asia/Riyadh';
  const now = (opts && opts.now) || nowParts(tz);
  const byDay = weekHours(db, businessId);
  if (!byDay.size) return null;

  const today = byDay.get(Number(now.weekday));
  const openNow = Boolean(today) && now.minutes >= toMinutes(today.open) && now.minutes < toMinutes(today.close);

  // The last day the clinic closed its doors, looking back from today. A day
  // that has not closed yet cannot be the last close.
  let startDate = null;
  let startTime = null;
  for (let i = 0; i <= DAYS_BACK; i += 1) {
    const date = addDays(now.date, -i);
    const row = byDay.get(Number(weekdayOf(date)));
    if (!row) continue;
    if (i === 0 && now.minutes < toMinutes(row.close)) continue;
    startDate = date;
    startTime = row.close;
    break;
  }
  if (!startDate) return null;

  const endDate = now.date;
  const endTime = openNow ? today.open : fromMinutes(now.minutes);
  const start = utcStamp(startDate, startTime, tz);
  const end = utcStamp(endDate, endTime, tz);
  if (!start || !end || start >= end) return null;

  return {
    start,
    end,
    openNow,
    startWall: { date: startDate, time: startTime },
    endWall: { date: endDate, time: endTime },
  };
}

// The three numbers the card prints. A booking that was cancelled overnight is
// not a booking the clinic still has to plan for.
function counts(db, businessId, win) {
  if (!win) return null;
  const one = (sql) => db.prepare(sql).get(businessId, win.start, win.end).c;
  return {
    conversations: one(
      'SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND created_at >= ? AND created_at < ?'
    ),
    bookings: one(
      `SELECT COUNT(*) c FROM bookings WHERE business_id = ? AND created_at >= ? AND created_at < ?
        AND status NOT IN ('cancelled','canceled','no_show','noshow')`
    ),
    needs: one(
      "SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'needs' AND updated_at >= ? AND updated_at < ?"
    ),
  };
}

module.exports = { lastClosedWindow, counts };
