'use strict';
// Phase 4A: plans, trial, limits that really bite, invoices and manual activation.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const plans = require('../src/lib/plans');
const channels = require('../src/lib/channels');

// The amounts are the platform owner's to set now, so each test sets them the
// way he would from the admin screen instead of the code inventing them.
function prices(db) {
  plans.savePlan(db, 'starter', { name: 'الأساسية', price_monthly: 299, message_allowance: 300, trial_days: 14 });
  plans.savePlan(db, 'growth', { name: 'النمو', price_monthly: 599, message_allowance: 1000, trial_days: 14 });
  plans.savePlan(db, 'pro', { name: 'الاحترافية', price_monthly: 999, message_allowance: 5000, trial_days: 14 });
}

function clinic(db, name, slug, serial) {
  prices(db);
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, quiet_start, quiet_end)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة', '03:00', '03:01')`
  ).run(name, slug, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  return { id, doctor, service };
}

function sessions(db, businessId, n) {
  const ins = db.prepare('INSERT INTO chat_sessions (id, business_id, customer_phone) VALUES (?, ?, ?)');
  for (let i = 0; i < n; i++) ins.run('sess-' + businessId + '-' + i + '-' + Math.random().toString(36).slice(2, 8), businessId, '05000000' + i);
}

test('a new clinic starts on a 14-day trial with trial limits', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900001');
  const state = plans.state(db, a.id);
  assert.equal(state.status, 'trial');
  assert.equal(state.planKey, 'starter');
  assert.equal(state.label, 'تجربة');
  assert.equal(state.trialDaysLeft, plans.TRIAL_DAYS);
  assert.equal(state.limits.conversations, plans.TRIAL_LIMITS.conversations);
  assert.deepEqual(state.over, []);
  assert.equal(plans.canRespond(db, a.id).ok, true);
});

test('usage is counted from the real tables', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900002');
  sessions(db, a.id, 3);
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(a.id, 'أم عبدالله', '966501234567');
  db.prepare('INSERT INTO knowledge_bases (business_id, name) VALUES (?, ?)').run(a.id, 'الأسعار');
  channels.save(db, a.id, 'whatsapp', { phone_number_id: 'PN-1', access_token: 'EAAG-test', verify_token: 'v-1', status: 'connected' });
  const used = plans.usage(db, a.id);
  assert.equal(used.conversations, 3);
  assert.equal(used.channels, 2); // website chat + the connected WhatsApp line
  assert.equal(used.staff, 1);
  assert.equal(used.knowledge, 1);
  assert.equal(used.automations, 0);
});

test('past the conversations limit the bot stops answering politely', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900003');
  sessions(db, a.id, plans.TRIAL_LIMITS.conversations + 1);
  const state = plans.state(db, a.id);
  assert.ok(state.over.includes('conversations'));
  const gate = plans.canRespond(db, a.id);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'limit_conversations');
  assert.match(gate.message, /تم إيقاف الردود مؤقتًا/);
});

test('an expired trial turns the state to expired and stops the replies', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900004');
  plans.get(db, a.id);
  db.prepare("UPDATE subscriptions SET trial_ends_at = datetime('now', '-1 day') WHERE business_id = ?").run(a.id);
  const state = plans.state(db, a.id);
  assert.equal(state.status, 'expired');
  assert.equal(state.trialDaysLeft, 0);
  const gate = plans.canRespond(db, a.id);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'trial_ended');
  assert.match(gate.message, /انتهت فترة التجربة/);
});

test('changing the plan applies the new limits at once and records it', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900005');
  const out = plans.setPlan(db, a.id, 'growth', 'المالك');
  assert.ok(out);
  assert.equal(out.plan.price, 599);
  const state = plans.state(db, a.id);
  assert.equal(state.planKey, 'growth');
  assert.equal(state.limits.conversations, 1000);
  assert.equal(state.limits.channels, 2);
  const events = plans.events(db, a.id, 5);
  assert.equal(events[0].kind, 'plan_changed');
  assert.match(events[0].detail, /النمو/);
  const list = plans.invoices(db, a.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].amount, 599);
  assert.equal(list[0].status, 'due');
});

test('invoice numbers are sequential, unique and per year', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900006');
  const one = plans.createInvoice(db, a.id, { planKey: 'starter' });
  const two = plans.createInvoice(db, a.id, { planKey: 'growth' });
  assert.match(one.number, /^INV-\d{4}-0001$/);
  assert.match(two.number, /^INV-\d{4}-0002$/);
  assert.notEqual(one.number, two.number);
  assert.equal(one.amount, 299);
  assert.equal(two.amount, 599);
});

test('marking an invoice paid activates the subscription for 30 days', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900007');
  const invoice = plans.createInvoice(db, a.id, { planKey: 'growth' });
  const out = plans.markPaid(db, a.id, invoice.id, 'TRX-99120', 'المالك');
  assert.ok(out.ok);
  assert.equal(out.invoice.status, 'paid');
  assert.equal(out.invoice.reference, 'TRX-99120');
  const state = plans.state(db, a.id);
  assert.equal(state.status, 'active');
  assert.equal(state.planKey, 'growth');
  assert.equal(state.limits.conversations, 1000);
  assert.equal(plans.events(db, a.id, 3)[0].kind, 'invoice_paid');
  // paying twice does nothing harmful
  const again = plans.markPaid(db, a.id, invoice.id, 'TRX-99120', 'المالك');
  assert.ok(again.ok);
  assert.equal(plans.invoices(db, a.id).length, 1);
});

test('past due keeps answering inside the grace window, then suspends itself', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900008');
  plans.setStatus(db, a.id, 'past_due', 'المالك');
  assert.equal(plans.state(db, a.id).status, 'past_due');
  assert.equal(plans.canRespond(db, a.id).ok, true);
  db.prepare("UPDATE subscriptions SET grace_until = datetime('now', '-1 hour') WHERE business_id = ?").run(a.id);
  const gate = plans.canRespond(db, a.id);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'suspended');
  assert.equal(plans.state(db, a.id).status, 'suspended');
});

test('a suspended clinic cannot answer at all', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900009');
  plans.setStatus(db, a.id, 'suspended', 'المالك');
  const gate = plans.canRespond(db, a.id);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'suspended');
  assert.match(gate.message, /تم إيقاف الردود مؤقتًا/);
});

test('one clinic\'s plan never leaks into another clinic', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900010');
  const b = clinic(db, 'عيادة الياسمين', 'yasmin', 'BS-900011');
  plans.setPlan(db, a.id, 'pro', 'المالك');
  assert.equal(plans.state(db, a.id).planKey, 'pro');
  assert.equal(plans.state(db, b.id).planKey, 'starter');
  assert.equal(plans.state(db, b.id).limits.conversations, plans.TRIAL_LIMITS.conversations);
  assert.equal(plans.invoices(db, b.id).length, 0);
});

test('the owner overview lists every clinic with its own state', () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900012');
  const b = clinic(db, 'عيادة الياسمين', 'yasmin', 'BS-900013');
  sessions(db, b.id, plans.TRIAL_LIMITS.conversations + 2);
  plans.setStatus(db, a.id, 'active', 'المالك');
  const rows = plans.overview(db);
  assert.equal(rows.length, 2);
  const byId = rows.reduce((out, row) => Object.assign(out, { [row.business.id]: row }), {});
  assert.equal(byId[a.id].status, 'active');
  assert.ok(byId[b.id].over.includes('conversations'));
  assert.equal(plans.canRespond(db, b.id).ok, false);
});

test('the rule engine stops answering too when the plan blocks the clinic', () => {
  const db = open(':memory:');
  const bot = require('../src/lib/bot');
  const a = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-900014');
  const sessionId = bot.createSession(db, a.id);
  plans.setStatus(db, a.id, 'suspended', 'المالك');
  const out = bot.handleMessage(db, sessionId, 'ابغى موعد بكرة');
  assert.equal(out.ok, true);
  assert.equal(out.blocked, true);
  assert.equal(out.reason, 'suspended');
  assert.match(out.replies[0], /تم إيقاف الردود مؤقتًا/);
  const stored = db.prepare('SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(sessionId);
  assert.equal(stored.length, 2);
  assert.equal(stored[1].role, 'bot');
  // back to normal: the clinic answers again
  plans.setStatus(db, a.id, 'active', 'المالك');
  const again = bot.handleMessage(db, sessionId, 'ابغى موعد بكرة');
  assert.ok(!again.blocked);
  assert.ok(again.replies.length > 0);
});
