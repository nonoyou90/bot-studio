'use strict';
// Plans, subscription state and invoices. Three fixed monthly plans in SAR,
// a 14-day trial with no card, and limits that actually stop the bot when a
// clinic goes over them. Activation is manual for now: the owner marks an
// invoice paid with a reference, and the page says so honestly.

// Two starter plans, with the amounts left blank on purpose: what a clinic pays
// is the platform owner's decision, not something this code invents. He sets the
// price, the message allowance and the trial length from the admin screens.
const STARTERS = [
  { key: 'starter', name: 'الأساسية', tagline: 'لعيادة وحدة تبدأ', sort: 0 },
  { key: 'growth', name: 'النمو', tagline: 'لعيادة تكبر', sort: 1 },
];

const PLANS = [
  {
    key: 'starter',
    name: 'الأساسية',
    price: null,
    tagline: 'لعيادة وحدة تبدأ',
    limits: { conversations: 300, channels: 1, staff: 2, knowledge: 2, automations: 1 },
    features: ['واتساب', 'قاعدة معرفة وحدة', 'أتمتة وحدة', 'تقرير شهري بسيط'],
  },
  {
    key: 'growth',
    name: 'النمو',
    price: null,
    tagline: 'الأكثر طلبًا',
    limits: { conversations: 1000, channels: 2, staff: 5, knowledge: 5, automations: 4 },
    features: ['قناتين', 'خمس قواعد معرفة', 'الأتمتة الأربع كاملة', 'شخصيات وأسلوب البوت', 'سجل النسخ'],
  },
  {
    key: 'pro',
    name: 'الاحترافية',
    price: null,
    tagline: 'لعيادات متعددة',
    limits: { conversations: 5000, channels: 4, staff: 20, knowledge: 20, automations: 4 },
    features: ['كل القنوات', '٢٠ قاعدة معرفة', '٢٠ حساب فريق', 'تقارير وحملات', 'أولوية في الدعم'],
  },
];

const PLAN_MAP = PLANS.reduce((out, plan) => Object.assign(out, { [plan.key]: plan }), {});
const TRIAL_DAYS = 14;
const TRIAL_LIMITS = { conversations: 100, channels: 1, staff: 2, knowledge: 2, automations: 1 };
const GRACE_DAYS = 7;

const LIMIT_LABEL = {
  conversations: 'المحادثات شهريًا',
  channels: 'القنوات',
  staff: 'حسابات الفريق',
  knowledge: 'قواعد المعرفة',
  automations: 'الأتمتة',
};

// The plan rows live in the database because the amounts are the platform
// owner's to set. This module keeps the shape (what each plan allows) and reads
// the money from the table.
let CATALOG = null;

function ensurePlans(db) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM plans').get().c;
  if (!count) {
    const ins = db.prepare(
      'INSERT OR IGNORE INTO plans (key, name, price_monthly, message_allowance, trial_days, sort) VALUES (?, ?, NULL, NULL, ?, ?)'
    );
    for (const starter of STARTERS) ins.run(starter.key, starter.name, TRIAL_DAYS, starter.sort);
  }
  CATALOG = {};
  for (const row of db.prepare('SELECT * FROM plans ORDER BY sort, id').all()) {
    CATALOG[row.key] = {
      key: row.key,
      name: row.name,
      price: row.price_monthly,
      messageAllowance: row.message_allowance,
      trialDays: row.trial_days,
    };
  }
  return CATALOG;
}

function planRows(db) {
  ensurePlans(db);
  return db.prepare('SELECT * FROM plans ORDER BY sort, id').all();
}

function savePlan(db, key, fields, actor) {
  ensurePlans(db);
  const name = String(fields.name || '').trim().slice(0, 60);
  if (!name) return { ok: false, error: 'name' };
  const price = fields.price_monthly === '' || fields.price_monthly == null ? null : Number(fields.price_monthly);
  const allowance = fields.message_allowance === '' || fields.message_allowance == null ? null : Math.max(0, Math.floor(Number(fields.message_allowance)));
  const trial = fields.trial_days === '' || fields.trial_days == null ? null : Math.max(0, Math.floor(Number(fields.trial_days)));
  if (price != null && (!Number.isFinite(price) || price < 0)) return { ok: false, error: 'price' };
  if (allowance != null && !Number.isFinite(allowance)) return { ok: false, error: 'allowance' };
  if (trial != null && !Number.isFinite(trial)) return { ok: false, error: 'trial' };
  const existing = db.prepare('SELECT * FROM plans WHERE key = ?').get(key);
  if (existing) {
    db.prepare('UPDATE plans SET name = ?, price_monthly = ?, message_allowance = ?, trial_days = ?, updated_at = datetime(\'now\') WHERE key = ?')
      .run(name, price, allowance, trial == null ? existing.trial_days : trial, key);
  } else {
    const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM plans').get().s;
    db.prepare('INSERT INTO plans (key, name, price_monthly, message_allowance, trial_days, sort) VALUES (?, ?, ?, ?, ?, ?)')
      .run(key, name, price, allowance, trial == null ? TRIAL_DAYS : trial, sort);
  }
  ensurePlans(db);
  if (actor) recordEvent(db, null, 'plan_saved', 'خطة ' + name, actor);
  return { ok: true, plan: planOf(key) };
}

function planOf(key) {
  const base = PLAN_MAP[key] || PLANS[0];
  const row = CATALOG && CATALOG[key];
  if (!row) return base;
  return Object.assign({}, base, {
    name: row.name,
    price: row.price,
    messageAllowance: row.messageAllowance,
    trialDays: row.trialDays,
  });
}

function trialDays() {
  const plan = planOf('starter');
  return Number.isFinite(Number(plan.trialDays)) ? Number(plan.trialDays) : TRIAL_DAYS;
}

function monthStart(db) {
  return db.prepare("SELECT date('now', 'start of month') AS d").get().d;
}

function get(db, businessId) {
  let row = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(businessId);
  if (!row) {
    db.prepare(
      `INSERT INTO subscriptions (business_id, plan_key, status, trial_ends_at, period_start, period_end)
       VALUES (?, 'starter', 'trial', datetime('now', '+' || ? || ' days'), ?, datetime('now', '+30 days'))`
    ).run(businessId, trialDays(), monthStart(db));
    row = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(businessId);
  }
  return row;
}

function usage(db, businessId) {
  const conversations = db.prepare(
    "SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND created_at >= ?"
  ).get(businessId, monthStart(db)).c;
  const realChannels = db.prepare(
    "SELECT COUNT(*) c FROM channels WHERE business_id = ? AND kind <> 'web' AND status = 'connected'"
  ).get(businessId).c;
  const staffCount = db.prepare('SELECT COUNT(*) c FROM staff_contacts WHERE business_id = ?').get(businessId).c;
  const knowledgeCount = db.prepare('SELECT COUNT(*) c FROM knowledge_bases WHERE business_id = ?').get(businessId).c;
  const automations = db.prepare('SELECT COUNT(*) c FROM automations WHERE business_id = ? AND enabled = 1').get(businessId).c;
  // Messages, not conversations: what goes out on WhatsApp this calendar month.
  // What actually went out to patients this calendar month: every message the
  // bot or a person sent on the clinic's behalf, not only the automations.
  const messages = db.prepare(
    `SELECT COUNT(*) c FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.business_id = ? AND m.role <> 'user' AND m.created_at >= date('now', 'start of month')`
  ).get(businessId).c;
  return {
    messages,
    conversations,
    channels: realChannels + 1, // the website chat is always there
    staff: staffCount,
    knowledge: knowledgeCount,
    automations,
  };
}

function trialDaysLeft(row) {
  const ms = Date.parse(String(row.trial_ends_at || '').replace(' ', 'T') + 'Z');
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.ceil((ms - Date.now()) / 86400000));
}

// trial | active | past_due | suspended | expired
function state(db, businessId) {
  ensurePlans(db);
  const row = get(db, businessId);
  let status = row.status;
  if (status === 'trial') {
    const ms = Date.parse(String(row.trial_ends_at || '').replace(' ', 'T') + 'Z');
    if (Number.isFinite(ms) && ms < Date.now()) {
      db.prepare("UPDATE subscriptions SET status = 'expired', updated_at = datetime('now') WHERE id = ?").run(row.id);
      status = 'expired';
    }
  }
  const plan = planOf(row.plan_key);
  // Trial limits only until the clinic actually picks a plan; after that the
  // chosen plan's limits apply immediately, even while the first invoice is due.
  const limits = (status === 'trial' && !row.chosen_at) ? TRIAL_LIMITS : plan.limits;
  const used = usage(db, businessId);
  const allowance = plan.messageAllowance;
  const over = Object.keys(limits).filter((key) => used[key] > limits[key]);
  if (allowance != null && used.messages > allowance) over.push('messages');
  return {
    businessId,
    plan,
    planKey: row.plan_key,
    status,
    trialEndsAt: row.trial_ends_at,
    trialDaysLeft: trialDaysLeft(row),
    periodStart: row.period_start,
    periodEnd: row.period_end,
    graceUntil: row.grace_until,
    limits,
    messageAllowance: plan.messageAllowance,
    used,
    over,
    label: {
      trial: 'تجربة',
      active: 'نشط',
      past_due: 'متأخر',
      suspended: 'موقوف',
      expired: 'انتهت التجربة',
    }[status] || status,
  };
}

// The gate the bot asks before it answers anything.
function canRespond(db, businessId) {
  const s = state(db, businessId);
  if (s.status === 'suspended') {
    return { ok: false, reason: 'suspended', message: 'تم إيقاف الردود مؤقتًا لهذي العيادة. للتفعيل تواصل معنا.', state: s };
  }
  if (s.status === 'expired') {
    return { ok: false, reason: 'trial_ended', message: 'انتهت فترة التجربة، وتم إيقاف الردود مؤقتًا. للتفعيل تواصل معنا.', state: s };
  }
  if (s.status === 'past_due') {
    const ms = Date.parse(String(s.graceUntil || '').replace(' ', 'T') + 'Z');
    if (Number.isFinite(ms) && ms < Date.now()) {
      db.prepare("UPDATE subscriptions SET status = 'suspended', updated_at = datetime('now') WHERE business_id = ?").run(businessId);
      return { ok: false, reason: 'suspended', message: 'تم إيقاف الردود مؤقتًا لهذي العيادة. للتفعيل تواصل معنا.', state: state(db, businessId) };
    }
  }
  if (s.over.includes('conversations')) {
    return {
      ok: false,
      reason: 'limit_conversations',
      message: 'وصلنا حد المحادثات في خطتكم هذا الشهر، وتم إيقاف الردود مؤقتًا. للترقية تواصل معنا.',
      state: s,
    };
  }
  return { ok: true, reason: null, state: s };
}

function invoiceNumber(db) {
  const year = new Date().getUTCFullYear();
  const count = db.prepare('SELECT COUNT(*) c FROM invoices').get().c;
  let seq = count + 1;
  let number = 'INV-' + year + '-' + String(seq).padStart(4, '0');
  while (db.prepare('SELECT 1 AS ok FROM invoices WHERE number = ?').get(number)) {
    seq += 1;
    number = 'INV-' + year + '-' + String(seq).padStart(4, '0');
  }
  return number;
}

function createInvoice(db, businessId, options) {
  const opts = options || {};
  const plan = planOf(opts.planKey || get(db, businessId).plan_key);
  const amount = opts.amount != null ? Number(opts.amount) : plan.price;
  if (amount == null || !Number.isFinite(amount)) return null; // no price, no invoice
  const info = db.prepare(
    `INSERT INTO invoices (business_id, number, plan_key, amount, status, period_label)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    businessId,
    invoiceNumber(db),
    plan.key,
    amount,
    opts.status || 'due',
    opts.periodLabel || new Date().toISOString().slice(0, 7)
  );
  return db.prepare('SELECT * FROM invoices WHERE id = ?').get(info.lastInsertRowid);
}

function recordEvent(db, businessId, kind, detail, actor) {
  db.prepare('INSERT INTO subscription_events (business_id, kind, detail, actor) VALUES (?, ?, ?, ?)')
    .run(businessId, kind, String(detail || '').slice(0, 400), actor || null);
}

// Changing the plan takes effect immediately: the limits change now, and the
// change is recorded with an invoice for the new price.
function setPlan(db, businessId, planKey, actor) {
  if (!PLAN_MAP[planKey]) return null;
  const row = get(db, businessId);
  db.prepare("UPDATE subscriptions SET plan_key = ?, chosen_at = COALESCE(chosen_at, datetime('now')), updated_at = datetime('now') WHERE id = ?").run(planKey, row.id);
  recordEvent(db, businessId, 'plan_changed', 'الخطة: ' + planOf(row.plan_key).name + ' ← ' + planOf(planKey).name, actor);
  const invoice = createInvoice(db, businessId, { planKey, periodLabel: new Date().toISOString().slice(0, 7) });
  return { plan: planOf(planKey), invoice, state: state(db, businessId) };
}

// Manual activation: the owner marks the invoice paid with a transfer reference.
function markPaid(db, businessId, invoiceId, reference, actor) {
  get(db, businessId); // make sure the subscription row exists before we touch it
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!invoice || invoice.business_id !== businessId) return null;
  if (invoice.status === 'paid') return { ok: true, invoice };
  db.prepare("UPDATE invoices SET status = 'paid', reference = ?, paid_at = datetime('now') WHERE id = ?")
    .run(String(reference || '').slice(0, 120) || null, invoice.id);
  db.prepare(
    `UPDATE subscriptions SET status = 'active', plan_key = ?, period_start = date('now'),
       period_end = datetime('now', '+30 days'), grace_until = NULL, updated_at = datetime('now')
     WHERE business_id = ?`
  ).run(invoice.plan_key, businessId);
  recordEvent(db, businessId, 'invoice_paid', 'سداد ' + invoice.number + ' — ' + invoice.amount + ' ريال', actor);
  return { ok: true, invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoice.id), state: state(db, businessId) };
}

function setStatus(db, businessId, status, actor) {
  if (!['trial', 'active', 'past_due', 'suspended', 'expired'].includes(status)) return null;
  get(db, businessId);
  const grace = status === 'past_due' ? new Date(Date.now() + GRACE_DAYS * 86400000).toISOString().slice(0, 19).replace('T', ' ') : null;
  db.prepare("UPDATE subscriptions SET status = ?, grace_until = ?, updated_at = datetime('now') WHERE business_id = ?")
    .run(status, grace, businessId);
  recordEvent(db, businessId, 'status_changed', 'الحالة: ' + status, actor);
  return state(db, businessId);
}

// Extending a trial by hand, from the admin screen.
function extendTrial(db, businessId, days, actor) {
  const row = get(db, businessId);
  const n = Math.max(0, Math.floor(Number(days) || 0));
  if (!n) return null;
  const base = row.trial_ends_at && Date.parse(String(row.trial_ends_at).replace(' ', 'T') + 'Z') > Date.now()
    ? String(row.trial_ends_at)
    : new Date().toISOString().slice(0, 19).replace('T', ' ');
  db.prepare(
    `UPDATE subscriptions SET status = 'trial', trial_ends_at = datetime(?, '+' || ? || ' days'), updated_at = datetime('now') WHERE id = ?`
  ).run(base, n, row.id);
  recordEvent(db, businessId, 'trial_extended', 'تمديد التجربة ' + n + ' يوم', actor);
  return state(db, businessId);
}

function invoices(db, businessId) {
  return db.prepare('SELECT * FROM invoices WHERE business_id = ? ORDER BY id DESC').all(businessId);
}

function events(db, businessId, limit) {
  return db.prepare('SELECT * FROM subscription_events WHERE business_id = ? ORDER BY id DESC LIMIT ?')
    .all(businessId, limit || 10);
}

// One row per clinic for the owner's list.
function overview(db) {
  const rows = db.prepare('SELECT id, name, slug FROM businesses ORDER BY id').all();
  return rows.map((biz) => Object.assign({ business: biz }, state(db, biz.id)));
}

module.exports = {
  PLANS,
  PLAN_MAP,
  TRIAL_DAYS,
  TRIAL_LIMITS,
  LIMIT_LABEL,
  planOf,
  ensurePlans,
  planRows,
  savePlan,
  extendTrial,
  get,
  state,
  usage,
  canRespond,
  createInvoice,
  invoiceNumber,
  setPlan,
  markPaid,
  setStatus,
  invoices,
  events,
  overview,
};
