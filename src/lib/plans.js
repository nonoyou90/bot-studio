'use strict';
// Plans, subscription state and invoices. Three fixed monthly plans in SAR,
// a 14-day trial with no card, and limits that actually stop the bot when a
// clinic goes over them. Activation is manual for now: the owner marks an
// invoice paid with a reference, and the page says so honestly.

const PLANS = [
  {
    key: 'starter',
    name: 'الأساسية',
    price: 299,
    tagline: 'لعيادة وحدة تبدأ',
    limits: { conversations: 300, channels: 1, staff: 2, knowledge: 2, automations: 1 },
    features: ['محادثة الموقع + واتساب', 'قاعدة معرفة وحدة', 'أتمتة وحدة', 'تقرير شهري بسيط'],
  },
  {
    key: 'growth',
    name: 'النمو',
    price: 599,
    tagline: 'الأكثر طلبًا',
    limits: { conversations: 1000, channels: 2, staff: 5, knowledge: 5, automations: 4 },
    features: ['قناتين', 'خمس قواعد معرفة', 'الأتمتة الأربع كاملة', 'شخصيات وأسلوب البوت', 'سجل النسخ'],
  },
  {
    key: 'pro',
    name: 'الاحترافية',
    price: 999,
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

function planOf(key) {
  return PLAN_MAP[key] || PLANS[0];
}

function monthStart(db) {
  return db.prepare("SELECT date('now', 'start of month') AS d").get().d;
}

function get(db, businessId) {
  let row = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(businessId);
  if (!row) {
    db.prepare(
      `INSERT INTO subscriptions (business_id, plan_key, status, trial_ends_at, period_start, period_end)
       VALUES (?, 'starter', 'trial', datetime('now', '+${TRIAL_DAYS} days'), ?, datetime('now', '+30 days'))`
    ).run(businessId, monthStart(db));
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
  return {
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
  const over = Object.keys(limits).filter((key) => used[key] > limits[key]);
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
  const info = db.prepare(
    `INSERT INTO invoices (business_id, number, plan_key, amount, status, period_label)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    businessId,
    invoiceNumber(db),
    plan.key,
    Number(opts.amount != null ? opts.amount : plan.price),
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
