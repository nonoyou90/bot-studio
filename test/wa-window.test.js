'use strict';
// Item 7: a business-initiated WhatsApp message outside the 24-hour window must
// be refused here, not by Meta after it has left. The window opens with the
// patient's own last message and closes 24 hours later.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const campaigns = require('../src/lib/campaigns');
const waWindow = require('../src/lib/waWindow');
const notifications = require('../src/lib/notifications');
const providers = require('../src/lib/providers');
const box = require('../src/lib/crypto');
const consent = require('../src/lib/consent');

function clinic(db, name, slug, serial) {
  return db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, quiet_start, quiet_end)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة', '00:00', '00:00')`
  ).run(name, slug, serial).lastInsertRowid;
}

function patient(db, businessId, name, phone, tags) {
  return db.prepare('INSERT INTO customers (business_id, name, phone, phone_key, tags) VALUES (?, ?, ?, ?, ?)')
    .run(businessId, name, phone, String(phone).replace(/\D/g, ''), tags || null).lastInsertRowid;
}

// One conversation, with the patient's own message stamped hoursAgo.
function inbound(db, businessId, phone, hoursAgo, id) {
  const at = new Date(Date.now() - hoursAgo * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepare("INSERT INTO chat_sessions (id, business_id, state, customer_phone, created_at) VALUES (?, ?, '{}', ?, ?)")
    .run(id, businessId, phone, at);
  db.prepare("INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, 'user', 'أبغى موعد', ?)")
    .run(id, at);
}

test('نافذة ٢٤ ساعة: تُفتح برسالة المريض وتُقفل بعدها، ولا رسالة واردة يعني مقفلة', () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة النافذة', 'window', 'BS-930001');
  inbound(db, biz, '+966 55 000 0001', 1, 'cs_open');
  inbound(db, biz, '+966 55 000 0002', 30, 'cs_closed');

  const open1 = waWindow.state(db, biz, '0550000001');
  assert.equal(open1.open, true);
  assert.ok(open1.hoursLeft > 22 && open1.hoursLeft <= 23, 'roughly a day left: ' + open1.hoursLeft);
  assert.ok(open1.until, 'the moment it closes is known');

  const closed = waWindow.state(db, biz, '0550000002');
  assert.equal(closed.open, false);
  assert.equal(closed.never, false);
  assert.equal(closed.hoursLeft, 0);

  const silent = waWindow.state(db, biz, '0550000003');
  assert.equal(silent.open, false);
  assert.equal(silent.never, true, 'no inbound message at all is its own answer');

  // The same number in another shape lands on the same window.
  assert.equal(waWindow.state(db, biz, '00966550000001').open, true);
});

test('حملة: من فاتت نافذته يُستثنى برقم السبب، ومن هو داخل النافذة يُرسل', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الحملة', 'camp-window', 'BS-930002');
  patient(db, biz, 'سارة', '0550000011', 'أطفال');
  patient(db, biz, 'نورة', '0550000012', 'أطفال');
  patient(db, biz, 'عبدالله', '0550000013', 'أطفال');
  // Each has a yes that covers marketing, so the only thing being measured here
  // is the 24-hour window.
  for (const phone of ['0550000011', '0550000012', '0550000013']) {
    consent.grant(db, { businessId: biz, phone, scope: 'both', source: 'staff', channel: 'console' });
  }
  inbound(db, biz, '0550000011', 2, 'cs_a');   // inside
  inbound(db, biz, '0550000012', 40, 'cs_b');  // closed
  // 0550000013 has never written: closed too.

  const campaign = campaigns.create(db, biz, { name: 'عرض', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  const summary = await campaigns.send(db, biz, campaign.id, {});

  assert.equal(summary.ok, true);
  const targets = db.prepare('SELECT phone, status, error FROM campaign_targets WHERE campaign_id = ? ORDER BY phone').all(campaign.id);
  const byPhone = new Map(targets.map((t) => [String(t.phone).replace(/\D/g, '').slice(-9), t]));
  assert.equal(byPhone.get('550000011').status, 'sent', 'inside the window it goes');
  assert.equal(byPhone.get('550000012').error, 'outside_window');
  assert.equal(byPhone.get('550000012').status, 'skipped');
  assert.equal(byPhone.get('550000013').error, 'outside_window');
  assert.equal(summary.skipped, 2);
  assert.equal(summary.sent, 1);
});

test('إشعار على واتساب: ما ينرسل خارج النافذة، وينرسل داخل النافذة', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الإشعار', 'notif-window', 'BS-930003');
  const closed = await notifications.defaultTransport.whatsapp(db, biz, '0550000021', 'مرحبا');
  assert.equal(closed.ok, false);
  assert.equal(closed.error, 'outside_window');

  inbound(db, biz, '0550000022', 1, 'cs_n1');
  const inside = await notifications.defaultTransport.whatsapp(db, biz, '0550000022', 'مرحبا');
  assert.notEqual(inside.error, 'outside_window', 'inside the window the guard lets it through');
});

test('تنبيه المزود: النص الحر ما يطلع خارج النافذة', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة التنبيه', 'prov-window', 'BS-930004');
  db.prepare("INSERT INTO channels (business_id, kind, status, phone_number_id, token_enc) VALUES (?, 'whatsapp', 'connected', '123456', ?)")
    .run(biz, box.encrypt('tok'));
  const closed = await providers.send(db, biz, 'whatsapp', '0550000031', 'تنبيه', { kind: 'text' });
  assert.equal(closed.error, 'outside_window');
});

test('حملة: موافقة الخدمة ما تكفي لرسالة تسويقية', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة التسويق', 'mkt-consent', 'BS-930005');
  patient(db, biz, 'سارة', '0550000041', 'أطفال');
  consent.grant(db, { businessId: biz, phone: '0550000041', scope: 'service', source: 'booking' });
  inbound(db, biz, '0550000041', 1, 'cs_m1');
  const campaign = campaigns.create(db, biz, { name: 'عرض', message: 'هلا {{name}}', tag: 'أطفال' }, 'المالك');
  const summary = await campaigns.send(db, biz, campaign.id, {});
  const target = db.prepare('SELECT status, error FROM campaign_targets WHERE campaign_id = ?').get(campaign.id);
  assert.equal(target.error, 'no_consent');
  assert.equal(target.status, 'skipped');
  assert.equal(summary.sent, 0);
});
