'use strict';

// This module prints migration lines; they go through the same scrubber as
// every other line, even when nothing else in the app was loaded first.
require('./lib/safelog').install();
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'botstudio.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  city TEXT,
  address TEXT,
  phone TEXT,
  whatsapp TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Riyadh',
  currency TEXT NOT NULL DEFAULT 'SAR',
  vertical TEXT NOT NULL DEFAULT 'clinic',
  serial TEXT NOT NULL UNIQUE,
  bot_enabled INTEGER NOT NULL DEFAULT 1,
  customization_open INTEGER NOT NULL DEFAULT 0,
  bot_name TEXT NOT NULL DEFAULT 'سارة',
  greeting TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS doctors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  specialty TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS doctor_hours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS days_off (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  doctor_id INTEGER,
  date TEXT NOT NULL,
  reason TEXT
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  service_id INTEGER NOT NULL REFERENCES services(id),
  patient_name TEXT NOT NULL,
  patient_phone TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  source TEXT NOT NULL DEFAULT 'chat',
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_bookings_slot
  ON bookings(doctor_id, start_at) WHERE status = 'confirmed';
CREATE INDEX IF NOT EXISTS ix_bookings_business ON bookings(business_id, start_at);

CREATE TABLE IF NOT EXISTS offsite_copies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  destination TEXT NOT NULL,
  file TEXT NOT NULL,
  bytes INTEGER,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT 'booking.created,booking.cancelled',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_webhooks_business ON webhooks(business_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  status_code INTEGER,
  error TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_webhook_deliveries_hook ON webhook_deliveries(webhook_id, id);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_api_keys_business ON api_keys(business_id);

CREATE TABLE IF NOT EXISTS staff_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT '{}',
  customer_name TEXT,
  customer_phone TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS knowledge_bases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_kb_business ON knowledge_bases(business_id);

CREATE TABLE IF NOT EXISTS knowledge_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  knowledge_base_id INTEGER NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'note',
  title TEXT,
  body TEXT,
  question TEXT,
  answer TEXT,
  source TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_kbe_kb ON knowledge_entries(knowledge_base_id);

CREATE TABLE IF NOT EXISTS bot_knowledge (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  knowledge_base_id INTEGER NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  PRIMARY KEY (business_id, knowledge_base_id)
);

CREATE TABLE IF NOT EXISTS personas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bot_name TEXT,
  tone TEXT,
  dialect TEXT,
  greeting TEXT,
  reply_length TEXT,
  use_emoji INTEGER NOT NULL DEFAULT 1,
  shared INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bot_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  summary TEXT,
  snapshot TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_versions_business ON bot_versions(business_id, id);

CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'off',
  phone_number_id TEXT,
  waba_id TEXT,
  token_enc TEXT,
  verify_token TEXT,
  app_secret_enc TEXT,
  display_phone TEXT,
  display_name TEXT,
  quality TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, kind)
);
CREATE INDEX IF NOT EXISTS ix_channels_phone ON channels(phone_number_id);
CREATE INDEX IF NOT EXISTS ix_channels_verify ON channels(verify_token);

CREATE TABLE IF NOT EXISTS channel_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_channel_events_business ON channel_events(business_id, id);

CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  delay_minutes INTEGER NOT NULL DEFAULT 60,
  template TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, kind)
);

CREATE TABLE IF NOT EXISTS automation_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  automation_id INTEGER NOT NULL,
  kind TEXT,
  target TEXT,
  ref TEXT NOT NULL,
  body TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (automation_id, ref)
);
CREATE INDEX IF NOT EXISTS ix_automation_log_business ON automation_log(business_id, id);

-- Who changed what, with the old and the new value side by side. A clinic that
-- breaks its own bot on a Friday night needs to see what changed and undo it.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  area TEXT NOT NULL,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  actor TEXT,
  actor_kind TEXT NOT NULL DEFAULT 'person',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_audit_business ON audit_log(business_id, id);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  price_monthly REAL,
  message_allowance INTEGER,
  trial_days INTEGER NOT NULL DEFAULT 14,
  sort INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
  plan_key TEXT NOT NULL DEFAULT 'starter',
  status TEXT NOT NULL DEFAULT 'trial',
  trial_ends_at TEXT,
  period_start TEXT,
  period_end TEXT,
  grace_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  number TEXT NOT NULL UNIQUE,
  plan_key TEXT NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'due',
  period_label TEXT,
  reference TEXT,
  issued_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_invoices_business ON invoices(business_id, id);

CREATE TABLE IF NOT EXISTS subscription_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  detail TEXT,
  actor TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  segment TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft',
  scheduled_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_campaigns_business ON campaigns(business_id, id);

CREATE TABLE IF NOT EXISTS campaign_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  phone_key TEXT,
  name TEXT,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_campaign_targets ON campaign_targets(campaign_id, id);

CREATE TABLE IF NOT EXISTS opt_outs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, phone)
);

CREATE TABLE IF NOT EXISTS assistant_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  request TEXT,
  action TEXT NOT NULL,
  summary TEXT,
  before_text TEXT,
  after_text TEXT,
  undo TEXT,
  version_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_assistant_changes ON assistant_changes(business_id, id);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT,
  phone TEXT NOT NULL,
  phone_key TEXT NOT NULL,
  birth_date TEXT,
  file_number TEXT,
  insurance TEXT,
  notes TEXT,
  tags TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_phone ON customers(business_id, phone_key);
CREATE INDEX IF NOT EXISTS ix_customers_business ON customers(business_id);

CREATE TABLE IF NOT EXISTS handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  session_id TEXT,
  question TEXT,
  context TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Smart waitlist: a cancelled slot is offered to the people already waiting
-- for it, oldest first, and the first to confirm takes it.
CREATE TABLE IF NOT EXISTS waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  patient_name TEXT NOT NULL,
  patient_phone TEXT NOT NULL,
  phone_key TEXT NOT NULL,
  service_id INTEGER REFERENCES services(id),
  doctor_id INTEGER REFERENCES doctors(id),
  preferred_days TEXT,
  preferred_times TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'staff',
  state TEXT NOT NULL DEFAULT 'waiting',
  declines INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_waitlist_business ON waitlist(business_id, state, id);
CREATE INDEX IF NOT EXISTS ix_waitlist_phone ON waitlist(business_id, phone_key);

-- One row per clinic per day: the message it got when it opened, or why it did
-- not get one. The unique day is what keeps the sweep from sending twice.
CREATE TABLE IF NOT EXISTS nightly_digests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  conversations INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  waiting INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, day)
);

CREATE TABLE IF NOT EXISTS waitlist_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  waitlist_id INTEGER NOT NULL REFERENCES waitlist(id) ON DELETE CASCADE,
  patient_name TEXT,
  patient_phone TEXT NOT NULL,
  phone_key TEXT NOT NULL,
  freed_booking_id INTEGER,
  slot_doctor_id INTEGER NOT NULL,
  slot_service_id INTEGER NOT NULL,
  slot_start_at TEXT NOT NULL,
  slot_end_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'sent',
  message TEXT,
  booking_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_offers_business ON waitlist_offers(business_id, state, id);
CREATE INDEX IF NOT EXISTS ix_offers_slot ON waitlist_offers(slot_doctor_id, slot_start_at);

-- What patients asked for and did not get, and the decisions the clinic took
-- on the cards built from it.
CREATE TABLE IF NOT EXISTS insight_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  topic TEXT,
  topic_key TEXT,
  detail TEXT,
  session_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_insight_events ON insight_events(business_id, kind, id);

CREATE TABLE IF NOT EXISTS insight_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  action TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, key)
);

-- Every copy of the database, taken or attempted: what it produced, how big it
-- was, whether it passed SQLite's own check, and why it failed when it did.
CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  path TEXT,
  bytes INTEGER,
  businesses INTEGER,
  bookings INTEGER,
  error TEXT,
  trigger_by TEXT
);
CREATE INDEX IF NOT EXISTS ix_backups_status ON backups(status, id);
`;

// Small migrations for databases created by an earlier version.

// Notifications: one row per event worth a human's attention, the per-clinic
// preferences that decide where it goes, and a log of every outbound attempt so
// the owner can see what was actually sent and when.
const NOTIFICATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  entity_type TEXT,
  entity_id TEXT,
  href TEXT,
  patient_name TEXT,
  service_name TEXT,
  inapp INTEGER NOT NULL DEFAULT 1,
  dedupe_key TEXT,
  day TEXT NOT NULL,
  at_local TEXT NOT NULL,
  read_at TEXT,
  read_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_notifications_feed ON notifications(business_id, inapp, id);
CREATE INDEX IF NOT EXISTS ix_notifications_day ON notifications(business_id, day);
CREATE UNIQUE INDEX IF NOT EXISTS ix_notifications_dedupe ON notifications(business_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification_settings (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  quiet_from TEXT,
  quiet_to TEXT,
  digest_hour TEXT,
  digest_last_date TEXT,
  daily_cap INTEGER NOT NULL DEFAULT 20,
  whatsapp_optin INTEGER NOT NULL DEFAULT 0,
  email_optin INTEGER NOT NULL DEFAULT 0,
  notify_phone TEXT,
  notify_email TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS notification_prefs (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  inapp INTEGER NOT NULL DEFAULT 1,
  whatsapp INTEGER NOT NULL DEFAULT 0,
  email INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, kind)
);

CREATE TABLE IF NOT EXISTS notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  notification_id INTEGER,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  detail TEXT,
  day TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_notification_log ON notification_log(business_id, id);

-- One row per device that agreed to receive push. The endpoint is the device's
-- address at its push service; p256dh and auth are the keys it handed us.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  staff_id INTEGER,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  ua TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_push_subs_staff ON push_subscriptions(business_id, staff_id);

-- A conversation someone asked to stop hearing about, for one staff member or
-- for the whole clinic. until_at NULL means until they turn it back on.
CREATE TABLE IF NOT EXISTS notification_mutes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  staff_id INTEGER,
  until_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_notif_mute ON notification_mutes(business_id, session_id, IFNULL(staff_id, 0));

-- Every handoff that sat unanswered past the window and went up to the owner.
CREATE TABLE IF NOT EXISTS notification_escalations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  notification_id INTEGER NOT NULL,
  session_id TEXT,
  to_name TEXT,
  to_phone TEXT,
  reason TEXT,
  status TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_notif_escalations ON notification_escalations(business_id, id);

-- Keys the app mints for itself on first boot (the VAPID pair), so they live in
-- the clinic's own database and never in the repo.
CREATE TABLE IF NOT EXISTS app_keys (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A signed-in person's session, kept out of the process's memory so a restart
-- does not sign the clinic out, and nothing grows without an expiry.
CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sessions_expires ON sessions(expires_at);

-- Every POST that reaches /webhook/whatsapp, recorded before anything else is
-- decided, so "is Meta posting at all" has an answer with a timestamp.
CREATE TABLE IF NOT EXISTS webhook_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'whatsapp',
  outcome TEXT,
  phone_number_id TEXT,
  from_handle TEXT,
  sender_name TEXT,
  message_id TEXT,
  body TEXT,
  raw TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_webhook_hits ON webhook_hits(business_id, id);

-- One row per inbound message or receipt we have already acted on, so a retried
-- delivery cannot answer the customer a second time. Two keys per message: the
-- provider's delivery id when it sends one, and a fingerprint of the message
-- itself, which survives a retry that carries a fresh delivery id.
CREATE TABLE IF NOT EXISTS webhook_seen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER,
  key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_webhook_seen_created ON webhook_seen(created_at);

-- One address per person per channel, with its own proof state. A number typed
-- into a staff record is a claim until an OTP comes back from it.
CREATE TABLE IF NOT EXISTS contact_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES staff_contacts(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  address TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'unverified',
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_contact_target ON contact_targets(business_id, staff_id, channel);

-- The code itself is never stored: a hash and a per-code salt are.
CREATE TABLE IF NOT EXISTS contact_otps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  target_id INTEGER NOT NULL REFERENCES contact_targets(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  address TEXT NOT NULL,
  salt TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_contact_otps_target ON contact_otps(target_id, id);
`;

// The platform layer: what the owner's console needs on top of one clinic's
// data. Opening hours per clinic, the review queue that guards changes the bot
// answers from, support tickets, the activation serials, and password resets.
const PLATFORM_SCHEMA = `
CREATE TABLE IF NOT EXISTS business_hours (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL,
  is_open INTEGER NOT NULL DEFAULT 1,
  start_time TEXT NOT NULL DEFAULT '09:00',
  end_time TEXT NOT NULL DEFAULT '21:00',
  PRIMARY KEY (business_id, weekday)
);

-- One row per change a clinic asked for that the owner has to decide on.
-- hours are held here because a change made under 30 minutes before opening
-- changes what the bot promises today, so it waits for the owner.
CREATE TABLE IF NOT EXISTS review_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT,
  before_text TEXT,
  after_text TEXT,
  payload TEXT,
  impact TEXT,
  requested_by TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  priority TEXT NOT NULL DEFAULT 'normal',
  note TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_review_queue ON review_requests(status, id);
CREATE INDEX IF NOT EXISTS ix_review_business ON review_requests(business_id, id);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee TEXT,
  opened_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_tickets_status ON tickets(status, id);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  author TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_ticket_messages ON ticket_messages(ticket_id, id);

-- An activation serial: minted by the owner, handed to a clinic, redeemed by
-- the clinic's own number and email. The redemption is what creates the
-- clinic account, and the account is scoped to this serial for its whole life.
CREATE TABLE IF NOT EXISTS serials (
  serial TEXT PRIMARY KEY,
  plan_key TEXT NOT NULL DEFAULT 'starter',
  note TEXT,
  status TEXT NOT NULL DEFAULT 'unused',
  business_id INTEGER REFERENCES businesses(id),
  contact_name TEXT,
  contact_phone TEXT,
  contact_email TEXT,
  city TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  redeemed_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_serials_status ON serials(status, created_at);

-- A password reset is a one-time token with an expiry, stored as a hash.
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  staff_id INTEGER,
  address TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'email',
  token_hash TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'sent',
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_password_resets ON password_resets(address, state);

-- One connection a clinic made to an outside service: a calendar, a mail sender.
-- The secret column holds an encrypted JSON blob (tokens or an SMTP password) and
-- is never selected into a page, a log or a report. One row per (clinic, kind,
-- provider), so a clinic can hold its own Google account and its own SMTP.
CREATE TABLE IF NOT EXISTS integrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'off',
  account TEXT,
  secret TEXT,
  meta TEXT,
  last_error TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (business_id, kind, provider)
);
CREATE INDEX IF NOT EXISTS ix_integrations ON integrations(business_id, kind);

-- Everything the platform tried to send, and what the provider answered. The
-- action that triggered a message never depends on this table succeeding.
CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  booking_id INTEGER,
  recipient TEXT NOT NULL,
  subject TEXT,
  sender TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_mail_log ON mail_log(business_id, created_at);

-- Messages that must go out at a time that has not come yet: reminders above
-- all. The row is the promise, so a restart, a crash or a night with the box off
-- loses nothing: the sweep reads what is due from the table, not from memory.
CREATE TABLE IF NOT EXISTS mail_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  recipient TEXT NOT NULL,
  payload TEXT,
  due_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_mail_queue_due ON mail_queue(state, due_at);
-- Requests from the public site: a clinic that filled the form on /start.
-- It is a lead, not a tenant. Nothing is created until the owner calls them.
CREATE TABLE IF NOT EXISTS site_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_name TEXT NOT NULL,
  city TEXT,
  phone TEXT NOT NULL,
  need TEXT,
  page TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_site_leads ON site_leads(status, created_at);

-- Which mind answers the patient: the platform's model, the clinic's own key,
-- or the rules alone. One row per clinic, and the key is stored encrypted
-- (src/lib/secrets.js) so a copy of the database is not a copy of the keys.
-- The platform's own identity on an invoice: who is selling, the VAT number a
-- clinic's accountant will check, and the rate. One row per key so a new field
-- never needs a migration.
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS bot_models (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'platform',
  provider TEXT,
  model TEXT,
  key_cipher TEXT,
  key_last4 TEXT,
  check_at TEXT,
  check_status TEXT,
  check_note TEXT,
  last_ok_at TEXT,
  fallback_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

function migrate(db) {
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const add = (table, column, ddl) => {
    if (!columns(table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  // A branch is the same account in another place: its own address, phone,
  // doctors, hours and bookings. The row the others hang from carries NULL.
  add('businesses', 'parent_id', 'parent_id INTEGER');
  // The clinic's own daily token figure for the model. NULL means its owner never
  // set one, and the platform default applies: the screen says which is in force.
  add('businesses', 'ai_daily_tokens', 'ai_daily_tokens INTEGER');
  // 'separate' (a number and a page per branch) or 'one_number' (the bot asks
  // which branch before it asks for a service).
  add('businesses', 'branch_mode', "branch_mode TEXT NOT NULL DEFAULT 'separate'");
  add('chat_sessions', 'status', "status TEXT NOT NULL DEFAULT 'open'");
  add('chat_sessions', 'handled_at', 'handled_at TEXT');
  add('chat_sessions', 'channel', "channel TEXT NOT NULL DEFAULT 'chat'");
  add('chat_sessions', 'last_staff_reply_at', 'last_staff_reply_at TEXT');
  // Who said it, for staff replies: the thread draws their avatar from it.
  add('chat_messages', 'author', 'author TEXT');
  // A staff member's own picture. No upload screen yet: the column is what
  // the avatar resolver reads first, and it stays empty until one exists.
  add('staff_contacts', 'photo', 'photo TEXT');
  // A clinic signs in with its serial and a password its owner set. The phone
  // number is not a key: it is printed on every advert and it identifies a
  // person to call, not a person allowed in.
  add('staff_contacts', 'password_hash', 'password_hash TEXT');
  add('staff_contacts', 'password_set_at', 'password_set_at TEXT');
  // Bumped when someone signs out everywhere: a session carries the number it
  // was opened with, so every older session stops matching at once.
  add('staff_contacts', 'session_epoch', 'session_epoch INTEGER NOT NULL DEFAULT 0');
  // A clinic can be told to move off the serial-and-phone door. Until it sets a
  // password, every staff request lands on the set-password screen.
  add('businesses', 'password_required', 'password_required INTEGER NOT NULL DEFAULT 0');
  // Recorded gender, read by the avatar set so a woman never lands on a
  // bearded face. Null means unknown, and unknown means no filtering.
  add('customers', 'gender', 'gender TEXT');
  // Who closed an overnight hold, and when. A morning shift that confirms six
  // bookings should be able to say who promised the patient what.
  add('bookings', 'confirmed_by', 'confirmed_by TEXT');
  add('bookings', 'confirmed_at', 'confirmed_at TEXT');
  // A notification is written once, in Arabic, and read by whoever is on the
  // desk. The English twin sits beside it so an English screen shows a
  // sentence instead of an Arabic one; a row written before these columns
  // existed has none and reads in Arabic.
  add('notifications', 'title_en', 'title_en TEXT');
  add('notifications', 'body_en', 'body_en TEXT');
  // What the patient needs on the day: how early to come, and what to bring.
  // Both are the clinic's own words and stay empty until the owner writes them,
  // so the confirmation never states a policy nobody set.
  add('businesses', 'arrive_minutes', 'arrive_minutes INTEGER');
  add('businesses', 'bring_note', 'bring_note TEXT');
  // Minutes before the appointment after which the patient's own link stops
  // changing it. Empty or zero means the link keeps working until the start.
  add('businesses', 'change_cutoff_minutes', 'change_cutoff_minutes INTEGER');
  // A repeating appointment keeps the id of the series it came from, so the desk
  // can cancel or move the whole series instead of six separate bookings.
  add('bookings', 'series_id', 'series_id TEXT');
  // A hold nobody confirms must not block a slot forever. 0 means "leave it",
  // and the clinic chooses; nothing here releases a booking on its own until
  // the number is set.
  const hadRelease = columns('businesses').includes('hold_release_hours');
  add('businesses', 'hold_release_hours', 'hold_release_hours INTEGER NOT NULL DEFAULT 12');
  // A hold nobody confirms must not block a slot for days. Twelve hours covers a
  // night and a morning shift; a clinic that wants them left alone sets 0.
  if (!hadRelease) db.prepare('UPDATE businesses SET hold_release_hours = 12').run();
  // The release policy belongs to the clinic, not to us: warn the desk first,
  // tell the patient, and only then let the slot go. 'manual' keeps the slot
  // until a person decides, and nothing frees itself.
  add('businesses', 'hold_release_policy', "hold_release_policy TEXT NOT NULL DEFAULT 'auto'");
  add('businesses', 'hold_warn_hours', 'hold_warn_hours INTEGER NOT NULL DEFAULT 6');
  // A hold that is let go has to say why, by whom and when. Without these three
  // the patient's slot disappears and nobody can answer for it.
  add('bookings', 'hold_warned_at', 'hold_warned_at TEXT');
  add('bookings', 'hold_notice_at', 'hold_notice_at TEXT');
  // The notice is the one step that fails for reasons the clinic cannot see.
  // Its attempts, its last error and the time of the next try live on the row,
  // so the held card can say what happened instead of the bell being the only
  // place that knows.
  add('bookings', 'hold_notice_attempts', 'hold_notice_attempts INTEGER NOT NULL DEFAULT 0');
  add('bookings', 'hold_notice_error', 'hold_notice_error TEXT');
  add('bookings', 'hold_notice_next_at', 'hold_notice_next_at TEXT');
  // Overlaps that were in the data before the triggers existed are not erased by
  // them, and a clinic can hold two confirmed bookings for one doctor without
  // anyone seeing it. The desk can say "I know about this pair", and that
  // decision is recorded instead of the warning being ignored forever.
  // Every booking change that a person or the system makes, with who and why.
  // Phase one needs it for the manual resends and the conflict decisions; the
  // timeline in phase two reads the same table instead of inventing a second one.
  db.exec(`CREATE TABLE IF NOT EXISTS booking_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    booking_id INTEGER,
    kind TEXT NOT NULL,
    actor TEXT,
    actor_kind TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS ix_booking_events_booking ON booking_events(business_id, booking_id, id)');
  add('bookings', 'hold_notice_last_by', 'hold_notice_last_by TEXT');
  // A reminder is not one message: a clinic wants a day before and again a
  // couple of hours before, so the lead times live in their own column.
  add('automations', 'lead_minutes', 'lead_minutes TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS overlap_acks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    pair_key TEXT NOT NULL,
    ack_by TEXT,
    ack_at TEXT NOT NULL DEFAULT (datetime('now')),
    note TEXT,
    UNIQUE(business_id, pair_key)
  )`);
  add('bookings', 'released_at', 'released_at TEXT');
  add('bookings', 'released_by', 'released_by TEXT');
  add('bookings', 'released_reason', 'released_reason TEXT');
  // A retried request must land on the row it already made, not on a second
  // one. The key comes from the inbound message, so a re-delivery is a lookup.
  add('bookings', 'idempotency_key', 'idempotency_key TEXT');
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_bookings_idem ON bookings(business_id, idempotency_key) WHERE idempotency_key IS NOT NULL");
  // ux_bookings_slot stays exactly as it was (confirmed only). Widening it to
  // pending would rebuild the index on every existing database at startup, and
  // a clinic whose data already holds a hold beside a booking would fail to
  // open. The overlap triggers below cover holds without touching that index.

  // Two appointments for one doctor may not overlap, whatever their lengths. A
  // unique index on the start time only catches an exact repeat; this catches a
  // 30-minute booking dropped inside a 60-minute one. It lives in the database
  // so a path that forgets to check still cannot write the row.
  db.exec(`
    DROP TRIGGER IF EXISTS bookings_no_overlap_ins;
    CREATE TRIGGER bookings_no_overlap_ins BEFORE INSERT ON bookings
    WHEN NEW.status IN ('confirmed', 'pending')
     AND EXISTS (SELECT 1 FROM bookings b
                  WHERE b.doctor_id = NEW.doctor_id
                    AND b.status IN ('confirmed', 'pending')
                    AND NEW.start_at < b.end_at AND NEW.end_at > b.start_at)
    BEGIN SELECT RAISE(ABORT, 'slot_overlap'); END;
  `);
  db.exec(`
    DROP TRIGGER IF EXISTS bookings_no_overlap_upd;
    CREATE TRIGGER bookings_no_overlap_upd BEFORE UPDATE OF start_at, end_at, doctor_id, status ON bookings
    WHEN NEW.status IN ('confirmed', 'pending')
     AND EXISTS (SELECT 1 FROM bookings b
                  WHERE b.doctor_id = NEW.doctor_id AND b.id <> NEW.id
                    AND b.status IN ('confirmed', 'pending')
                    AND NEW.start_at < b.end_at AND NEW.end_at > b.start_at)
    BEGIN SELECT RAISE(ABORT, 'slot_overlap'); END;
  `);

  // the bot editor
  add('businesses', 'bot_notes', 'bot_notes TEXT');
  add('businesses', 'abilities', 'abilities TEXT');
  add('businesses', 'tone', "tone TEXT DEFAULT 'ودود'");
  add('businesses', 'dialect', "dialect TEXT DEFAULT 'خليجي'");
  add('businesses', 'reply_length', "reply_length TEXT DEFAULT 'قصير'");
  add('businesses', 'use_emoji', 'use_emoji INTEGER NOT NULL DEFAULT 1');
  add('businesses', 'after_hours', "after_hours TEXT DEFAULT 'reply'");
  add('businesses', 'silence_minutes', 'silence_minutes INTEGER NOT NULL DEFAULT 0');
  add('businesses', 'handoff_after', 'handoff_after INTEGER NOT NULL DEFAULT 2');
  add('businesses', 'persona_id', 'persona_id INTEGER');
  // quiet hours for automations, and the link used in the review request
  add('businesses', 'quiet_start', "quiet_start TEXT DEFAULT '22:00'");
  add('businesses', 'quiet_end', "quiet_end TEXT DEFAULT '07:00'");
  add('businesses', 'review_link', 'review_link TEXT');
  add('subscriptions', 'chosen_at', 'chosen_at TEXT');
  add('campaign_targets', 'phone_key', 'phone_key TEXT');

  // the smart waitlist: how long an offer stays open
  const hadOfferMinutes = columns('businesses').includes('waitlist_offer_minutes');
  add('businesses', 'waitlist_offer_minutes', 'waitlist_offer_minutes INTEGER NOT NULL DEFAULT 15');
  // Fifteen minutes is the number the clinic was told. Anything still on the old
  // default moves with it; a clinic that picked its own number keeps it.
  if (hadOfferMinutes) db.prepare('UPDATE businesses SET waitlist_offer_minutes = 15 WHERE waitlist_offer_minutes = 30').run();
  add('businesses', 'waitlist_enabled', 'waitlist_enabled INTEGER NOT NULL DEFAULT 1');
  // A patient whose yes lost the race goes to the front of the queue, not the
  // back of it, so the queue has to remember that he was already at the front.
  add('waitlist', 'priority', 'priority INTEGER NOT NULL DEFAULT 0');

  // the structured handoff card the staff reads at the top of a conversation
  add('handoffs', 'service_name', 'service_name TEXT');
  add('handoffs', 'suggested_times', 'suggested_times TEXT');
  add('handoffs', 'patient_choice', 'patient_choice TEXT');
  add('handoffs', 'followup', 'followup TEXT');
  add('handoffs', 'handled_by', 'handled_by TEXT');
  // The public demo clinic: one tenant, marked, never mixed with real data.
  add('businesses', 'is_demo', 'is_demo INTEGER NOT NULL DEFAULT 0');
  add('businesses', 'demo_seeded_at', 'demo_seeded_at TEXT');
  // Why the bot handed the conversation over, so the inbox can show it.
  add('handoffs', 'reason', 'reason TEXT');
  // The clinic's own calendar, reflected on the booking it belongs to. 'off'
  // means the clinic connected no calendar; 'pending' is a push in flight.
  add('bookings', 'calendar_state', "calendar_state TEXT NOT NULL DEFAULT 'off'");
  add('bookings', 'calendar_error', 'calendar_error TEXT');
  add('bookings', 'calendar_event_id', 'calendar_event_id TEXT');
  add('bookings', 'calendar_synced_at', 'calendar_synced_at TEXT');
  // Email is the extra copy, never the confirmation itself: a booking carries
  // whatever the patient chose to give us, and its own state for the screen.
  add('bookings', 'patient_email', 'patient_email TEXT');
  add('bookings', 'email_state', "email_state TEXT NOT NULL DEFAULT 'off'");
  add('bookings', 'email_error', 'email_error TEXT');
  add('mail_log', 'booking_id', 'booking_id INTEGER');
  // What the clinic answers about insurance. Empty means the bot says plainly
  // that it does not know instead of guessing.
  add('businesses', 'insurance_info', 'insurance_info TEXT');

  // notifications v2: who owns a conversation, who acted, what was muted,
  // what escalated, and the device push channel
  add('chat_sessions', 'assigned_staff_id', 'assigned_staff_id INTEGER');
  add('chat_sessions', 'assigned_at', 'assigned_at TEXT');
  add('staff_contacts', 'role', "role TEXT DEFAULT 'staff'");
  // Phase two: three real levels (owner / reception / staff). A role this build
  // does not recognise becomes the lowest one, and the rows are printed once so
  // no account changes level without somebody seeing it.
  const unknownRoles = db.prepare(
    "SELECT id, business_id, role FROM staff_contacts WHERE role IS NULL OR role NOT IN ('owner','reception','staff')"
  ).all();
  if (unknownRoles.length) {
    db.prepare("UPDATE staff_contacts SET role = 'staff' WHERE role IS NULL OR role NOT IN ('owner','reception','staff')").run();
    console.log('  staff roles set to the lowest level (staff): ' +
      unknownRoles.map((r) => 'staff#' + r.id + ' in business#' + r.business_id + ' (was ' + JSON.stringify(r.role) + ')').join(', '));
  }
  add('notifications', 'session_id', 'session_id TEXT');
  add('notifications', 'assignee_staff_id', 'assignee_staff_id INTEGER');
  add('notifications', 'assignee_name', 'assignee_name TEXT');
  add('notifications', 'ack_at', 'ack_at TEXT');
  add('notifications', 'escalated_at', 'escalated_at TEXT');
  add('notifications', 'escalated_to', 'escalated_to TEXT');
  add('notifications', 'muted', 'muted INTEGER NOT NULL DEFAULT 0');
  add('notifications', 'mute_until', 'mute_until TEXT');
  add('notifications', 'actor_staff_id', 'actor_staff_id INTEGER');
  add('notification_prefs', 'push', 'push INTEGER NOT NULL DEFAULT 1');
  add('notification_settings', 'base_url', 'base_url TEXT');
  add('notification_settings', 'escalate_minutes', 'escalate_minutes INTEGER NOT NULL DEFAULT 5');
  add('channel_events', 'action', 'action TEXT');
  add('channel_events', 'http_status', 'http_status INTEGER');
  add('channel_events', 'error_code', 'error_code INTEGER');
  add('channel_events', 'error_message', 'error_message TEXT');
  add('channel_events', 'message_id', 'message_id TEXT');
  add('channel_events', 'raw', 'raw TEXT');
  add('channel_events', 'recipient', 'recipient TEXT');
  add('notification_settings', 'wa_template_auth', 'wa_template_auth TEXT');
  add('notification_settings', 'wa_template_alert', 'wa_template_alert TEXT');
  // The template reminders go out on once the 24-hour window has closed.
  add('notification_settings', 'wa_template_reminder', 'wa_template_reminder TEXT');
  // The opening summary the owner gets: clinic, conversations, bookings, patients.
  add('notification_settings', 'wa_template_night', 'wa_template_night TEXT');
  add('handoffs', 'handled_at', 'handled_at TEXT');
  add('handoffs', 'updated_at', 'updated_at TEXT');

  // What actually happened to each outbound message. A WhatsApp reply is not
  // "done" because we stored it: it is sent when Meta answered with a wamid,
  // delivered when the receipt arrives, and failed with the code Meta gave.
  add('chat_messages', 'channel', 'channel TEXT');
  add('chat_messages', 'status', "status TEXT NOT NULL DEFAULT 'local'");
  add('chat_messages', 'wa_message_id', 'wa_message_id TEXT');
  add('chat_messages', 'error_code', 'error_code INTEGER');
  add('chat_messages', 'error_text', 'error_text TEXT');
  add('chat_messages', 'sent_at', 'sent_at TEXT');
  add('chat_messages', 'delivered_at', 'delivered_at TEXT');

  // The public HTTPS base the operator gave us, so the platform can hand Meta
  // its own callback URL after a tunnel restart instead of a dashboard edit.
  add('channels', 'public_base', 'public_base TEXT');

  // Which Cloud API host this channel talks to. Meta directly, or a
  // Cloud-API-compatible host (Kapso) that mirrors Meta's shapes with its own
  // base URL and auth header.
  add('channels', 'provider', "provider TEXT NOT NULL DEFAULT 'meta'");
  add('channels', 'api_base', 'api_base TEXT');
  add('channels', 'auth_style', "auth_style TEXT DEFAULT 'bearer'");
  add('channels', 'verify_signature', 'verify_signature INTEGER NOT NULL DEFAULT 1');

  // Every clinic gets a full week of opening hours the first time it is seen,
  // so the hours editor opens on a real week instead of seven empty rows.
  const noHours = db.prepare(
    'SELECT b.id FROM businesses b WHERE NOT EXISTS (SELECT 1 FROM business_hours h WHERE h.business_id = b.id)'
  ).all();
  if (noHours.length) {
    const insert = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)');
    for (const row of noHours) {
      for (let weekday = 0; weekday < 7; weekday++) {
        const closed = weekday === 5;
        insert.run(row.id, weekday, closed ? 0 : 1, '09:00', weekday === 4 ? '18:00' : '21:00');
      }
    }
  }
}

function open(dbPath) {
  const file = dbPath || DB_PATH;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  db.exec(NOTIFICATIONS_SCHEMA);
  db.exec(PLATFORM_SCHEMA);
  migrate(db);
  // Indexes go on after the migrations: some of them cover columns an older
  // database only gets from migrate().
  db.exec(`CREATE INDEX IF NOT EXISTS ix_sessions_business ON chat_sessions(business_id, created_at);
CREATE INDEX IF NOT EXISTS ix_sessions_status ON chat_sessions(business_id, status);
CREATE INDEX IF NOT EXISTS ix_messages_session ON chat_messages(session_id, id);
CREATE INDEX IF NOT EXISTS ix_messages_wamid ON chat_messages(wa_message_id);
CREATE INDEX IF NOT EXISTS ix_bookings_created ON bookings(business_id, created_at);
CREATE INDEX IF NOT EXISTS ix_handoffs_business ON handoffs(business_id, created_at);
CREATE INDEX IF NOT EXISTS ix_insight_events_created ON insight_events(business_id, created_at);`);
  // One increment per prepared statement: the query count a page costs.
  if (process.env.QUERY_STATS) {
    const stats = { count: 0 };
    const prepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      stats.count += 1;
      return prepare(sql);
    };
    db.__stats = stats;
  }
  return db;
}

function makeSerial(db) {
  for (let i = 0; i < 50; i++) {
    const serial = 'BS-' + String(Math.floor(100000 + Math.random() * 900000));
    const hit = db.prepare('SELECT 1 FROM businesses WHERE serial = ?').get(serial);
    if (!hit) return serial;
  }
  throw new Error('could not generate serial');
}

function slugify(name) {
  const base = String(name || 'clinic')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'clinic';
}

module.exports = { open, makeSerial, slugify, DB_PATH };
