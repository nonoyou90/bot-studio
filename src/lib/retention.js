'use strict';
// How long the raw payload of an incoming webhook is kept.
//
// Every POST that reaches the webhook is recorded before anything else is
// decided, so "did Meta send anything, and what did it send" has an answer. That
// record carries the patient's phone, name and message body, which makes it the
// most sensitive table in the database. It is kept to diagnose a delivery problem
// a clinic reports late, and no longer than that.
//
// Thirty days covers a problem reported at the end of a month and is short enough
// to defend if a clinic ever asks how long their patients' messages are kept.
const KEEP_DAYS = 30;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// created_at is written by SQLite's datetime('now'), which is UTC in
// 'YYYY-MM-DD HH:MM:SS' form, so the cutoff is written the same way and the
// comparison stays a plain string comparison.
function cutoff(nowMs) {
  const at = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(at - KEEP_DAYS * ONE_DAY_MS).toISOString().slice(0, 19).replace('T', ' ');
}

let lastDay = '';

function dayOf(nowMs) {
  const at = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(at).toISOString().slice(0, 10);
}

// Once a day, not once a minute: the sweep runs inside a tick that fires every
// minute, and this is what keeps it to one run a day.
function due(nowMs) {
  return lastDay !== dayOf(nowMs);
}

function sweep(db, nowMs) {
  const at = Number.isFinite(nowMs) ? nowMs : Date.now();
  const before = cutoff(at);
  const info = db.prepare('DELETE FROM webhook_hits WHERE created_at <= ?').run(before);
  lastDay = dayOf(at);
  // The count is what is reported; what was in the rows is not, and never
  // reaches a log line.
  return { removed: Number(info.changes) || 0, keepDays: KEEP_DAYS, cutoff: before };
}

module.exports = { KEEP_DAYS, cutoff, due, sweep };
