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

function utcStamp(date, hhmm, tz) {
  const iso = toInstant(date + ' ' + (hhmm || '00:00'), tz);
  if (!iso) return null;
  return iso.slice(0, 19).replace('T', ' ');
}

// now is injectable so a test can stand at 3am on a Friday.
function lastClosedWindow(db, businessId, timezone, opts) {
  const tz = timezone || 'Asia/Riyadh';
  const now = (opts && opts.now) || nowParts(tz);
  const rows = db.prepare(
    'SELECT weekday, is_open, start_time, end_time FROM business_hours WHERE business_id = ?'
  ).all(businessId);
  if (!rows.length) return null;
  const byDay = new Map(rows.map((row) => [Number(row.weekday), row]));

  const today = byDay.get(Number(now.weekday));
  const todayOpen = Boolean(today && today.is_open);
  const openNow = todayOpen && now.minutes >= toMinutes(today.start_time) && now.minutes < toMinutes(today.end_time);

  // The last day the clinic closed its doors, looking back from today. A day
  // that has not closed yet cannot be the last close.
  let startDate = null;
  let startTime = null;
  for (let i = 0; i <= DAYS_BACK; i += 1) {
    const date = addDays(now.date, -i);
    const row = byDay.get(Number(weekdayOf(date)));
    if (!row || !row.is_open) continue;
    if (i === 0 && now.minutes < toMinutes(row.end_time)) continue;
    startDate = date;
    startTime = row.end_time;
    break;
  }
  if (!startDate) return null;

  const endDate = now.date;
  const endTime = openNow ? today.start_time : fromMinutes(now.minutes);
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
