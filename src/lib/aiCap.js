'use strict';
// What one clinic is allowed to spend on the model in a day.
//
// Every reply from the model costs money, and a clinic with a stuck loop, a
// runaway automation or a very busy day can spend a month's budget in an
// afternoon. The cap is a count of model calls per clinic per day, not a guess at
// tokens: a call is what the provider bills, and a count is something the clinic
// can understand.
//
// Over the cap the model is simply not handed out. The bot keeps answering — with
// the rules, which cost nothing — so a clinic over budget loses the polish of the
// reply, not the reply.

const DEFAULT_DAILY_CALLS = 500;

function capFor() {
  const env = Number(process.env.AI_DAILY_CALL_CAP);
  if (Number.isFinite(env) && env > 0) return Math.floor(env);
  return DEFAULT_DAILY_CALLS;
}

function dayOf(nowMs) {
  const at = Number.isFinite(nowMs) ? nowMs : Date.now();
  return new Date(at).toISOString().slice(0, 10);
}

function ensureTable(db) {
  db.prepare(`CREATE TABLE IF NOT EXISTS ai_usage (
    business_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    calls INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, day)
  )`).run();
}

function used(db, businessId, nowMs) {
  ensureTable(db);
  const row = db.prepare('SELECT calls FROM ai_usage WHERE business_id = ? AND day = ?')
    .get(Number(businessId), dayOf(nowMs));
  return Number(row && row.calls) || 0;
}

function state(db, businessId, nowMs) {
  const cap = capFor();
  const calls = used(db, businessId, nowMs);
  return { day: dayOf(nowMs), calls, cap, left: Math.max(0, cap - calls), blocked: calls >= cap };
}

// Called once for every model call the platform is about to make. It answers
// false and counts nothing when the clinic is already at its cap, so the cap can
// never be passed by a burst of messages arriving together.
function take(db, businessId, nowMs) {
  const now = state(db, businessId, nowMs);
  if (now.blocked) return false;
  db.prepare(`INSERT INTO ai_usage (business_id, day, calls) VALUES (?, ?, 1)
    ON CONFLICT(business_id, day) DO UPDATE SET calls = calls + 1`)
    .run(Number(businessId), now.day);
  return true;
}

module.exports = { DEFAULT_DAILY_CALLS, capFor, state, used, take };
