'use strict';
// What one clinic is allowed to spend on the model in a day.
//
// The unit is tokens, not calls: a call is not what the provider bills. One long
// thread with the whole price list in the prompt costs many times a one-word
// reply, and a cap counted in calls lets the expensive day through. The count of
// calls is kept beside it, because it is the thing a person can see happening on
// the screen while the tokens climb.
//
// The number itself belongs to the clinic. Its owner can set a daily token figure
// for the clinic; when it is not set, the platform's own default applies, and the
// screen says which of the two is in force. Nothing here invents a figure for a
// clinic that never chose one: an unset figure reads as unset.
//
// Over the cap the model is simply not handed out. The bot keeps answering — with
// the rules, which cost nothing — so a clinic over budget loses the polish of the
// reply, not the reply.

const DEFAULT_DAILY_TOKENS = 750000;

function envTokens() {
  const env = Number(process.env.AI_DAILY_TOKEN_CAP);
  return Number.isFinite(env) && env > 0 ? Math.floor(env) : 0;
}

// The clinic's own figure, or 0 when its owner has not set one.
function clinicTokens(db, businessId) {
  const id = Number(businessId);
  if (!id) return 0;
  try {
    const row = db.prepare('SELECT ai_daily_tokens FROM businesses WHERE id = ?').get(id);
    const own = Number(row && row.ai_daily_tokens);
    return Number.isFinite(own) && own > 0 ? Math.floor(own) : 0;
  } catch (err) {
    return 0;
  }
}

function capFor(db, businessId) {
  const own = clinicTokens(db, businessId);
  if (own) return own;
  const env = envTokens();
  if (env) return env;
  return DEFAULT_DAILY_TOKENS;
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
    tokens INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, day)
  )`).run();
  // A database that was counting calls before this change has the table already.
  const columns = db.prepare('PRAGMA table_info(ai_usage)').all().map((c) => c.name);
  if (!columns.includes('tokens')) {
    db.exec('ALTER TABLE ai_usage ADD COLUMN tokens INTEGER NOT NULL DEFAULT 0');
  }
}

function rowFor(db, businessId, nowMs) {
  ensureTable(db);
  return db.prepare('SELECT calls, tokens FROM ai_usage WHERE business_id = ? AND day = ?')
    .get(Number(businessId), dayOf(nowMs)) || { calls: 0, tokens: 0 };
}

function used(db, businessId, nowMs) {
  const row = rowFor(db, businessId, nowMs);
  return { calls: Number(row.calls) || 0, tokens: Number(row.tokens) || 0 };
}

function state(db, businessId, nowMs) {
  const cap = capFor(db, businessId);
  const { calls, tokens } = used(db, businessId, nowMs);
  return {
    day: dayOf(nowMs),
    calls,
    tokens,
    cap,
    own: clinicTokens(db, businessId) > 0,
    left: Math.max(0, cap - tokens),
    blocked: tokens >= cap,
  };
}

// Called before a model call. It answers false when the clinic has already spent
// its day, so a burst of messages arriving together cannot pass the cap. The
// tokens themselves are counted after the reply, when the provider says how many
// it used.
function allow(db, businessId, nowMs) {
  return !state(db, businessId, nowMs).blocked;
}

// Called once per model reply with what the provider reported. A provider that
// reports nothing still counts the call, so the screen never claims a day with no
// activity while the bot is answering.
function record(db, businessId, usage, nowMs) {
  const u = usage || {};
  const input = Number(u.input) || 0;
  const output = Number(u.output) || 0;
  const tokens = Number(u.total) || (input + output) || 0;
  const day = dayOf(nowMs);
  ensureTable(db);
  db.prepare(`INSERT INTO ai_usage (business_id, day, calls, tokens) VALUES (?, ?, 1, ?)
    ON CONFLICT(business_id, day) DO UPDATE SET calls = calls + 1, tokens = tokens + excluded.tokens`)
    .run(Number(businessId), day, Math.max(0, Math.floor(tokens)));
  return tokens;
}

// The owner's own figure, or 0 to go back to the platform default. Stored on the
// clinic row so every screen reads one number.
function setClinicTokens(db, businessId, value) {
  const n = Math.floor(Number(value));
  const clean = Number.isFinite(n) && n > 0 ? n : null;
  db.prepare('UPDATE businesses SET ai_daily_tokens = ? WHERE id = ?').run(clean, Number(businessId));
  return clean || 0;
}

module.exports = {
  DEFAULT_DAILY_TOKENS, capFor, clinicTokens, state, used, allow, record, setClinicTokens, dayOf,
};
