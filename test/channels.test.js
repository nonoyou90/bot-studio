'use strict';
// Phase 3: WhatsApp Cloud API channel, webhook, and the inbound path.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const channels = require('../src/lib/channels');
const whatsapp = require('../src/lib/whatsapp');
const crm = require('../src/lib/crm');

function clinic(db, name, slug, serial) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30);
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(id, 'أم عبدالله', '966501234567');
  return id;
}

function graphStub() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: 'wamid.OUT' + calls.length }] }),
    };
  };
  return { calls, fetchImpl };
}

function connect(db, businessId, extra) {
  return channels.save(db, businessId, 'whatsapp', Object.assign({
    phone_number_id: 'PN-' + businessId,
    waba_id: 'WABA-1',
    access_token: 'EAAG-test-token',
    verify_token: 'verify-' + businessId,
    status: 'connected',
  }, extra || {}));
}

test('التحقق من الويب هوك: verify token الصح يرجع challenge', () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz);

  const ok = whatsapp.verifyChallenge(db, { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-' + biz, 'hub.challenge': '12345' });
  assert.equal(ok.ok, true);
  assert.equal(ok.challenge, '12345');
  assert.equal(ok.businessId, biz);

  const bad = whatsapp.verifyChallenge(db, { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '12345' });
  assert.equal(bad.ok, false);

  const wrongMode = whatsapp.verifyChallenge(db, { 'hub.mode': 'x', 'hub.verify_token': 'verify-' + biz });
  assert.equal(wrongMode.ok, false);
});

test('توقيع الويب هوك: الصح يعدّي والغلط ينرفض', () => {
  const raw = JSON.stringify({ hello: 'world' });
  const secret = 'app-secret-123';
  const good = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  assert.equal(whatsapp.verifySignature(secret, raw, good), true);
  assert.equal(whatsapp.verifySignature(secret, raw, 'sha256=deadbeef'), false);
  assert.equal(whatsapp.verifySignature(secret, raw, ''), false);
  assert.equal(whatsapp.verifySignature(secret, raw + ' ', good), false);
  // no secret saved: nothing to verify against
  assert.equal(whatsapp.verifySignature('', raw, ''), true);
});

test('رسالة واتساب واردة تنشئ محادثة ويرد عليها البوت ونرسل الرد لـMeta', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz);
  const stub = graphStub();

  const payload = whatsapp.simulatePayload('PN-' + biz, '966500000123', 'محمد', 'السلام عليكم، كم سعر تنظيف الأسنان؟');
  const result = await whatsapp.handleInbound(db, payload, { fetchImpl: stub.fetchImpl });

  assert.equal(result.messages, 1);
  assert.equal(result.handled.length, 1);
  const first = result.handled[0];
  assert.equal(first.ok, true);
  assert.equal(first.businessId, biz);

  const session = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(first.sessionId);
  assert.equal(session.channel, 'whatsapp');
  assert.equal(session.customer_phone, '966500000123');
  assert.equal(session.business_id, biz);

  const messages = db.prepare('SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(session.id);
  assert.equal(messages[0].role, 'user');
  assert.ok(messages.some((m) => m.role === 'bot' && m.body.length > 0));

  // the reply left through the Graph API, to the customer's number
  assert.ok(stub.calls.length >= 1);
  assert.match(stub.calls[0].url, /\/PN-\d+\/messages$/);
  const body = JSON.parse(stub.calls[0].init.body);
  assert.equal(body.messaging_product, 'whatsapp');
  assert.equal(body.to, '966500000123');
  assert.ok(body.text.body.length > 0);
  assert.match(stub.calls[0].init.headers.Authorization, /^Bearer /);

  // the inbox shows it as a WhatsApp conversation that needs attention
  const inbox = crm.listConversations(db, { businessId: biz, tab: 'all' });
  assert.equal(inbox.rows.length, 1);
  assert.equal(inbox.rows[0].channel, 'whatsapp');
  const onlyWa = crm.listConversations(db, { businessId: biz, tab: 'all', channel: 'whatsapp' });
  assert.equal(onlyWa.rows.length, 1);
  const onlyWeb = crm.listConversations(db, { businessId: biz, tab: 'all', channel: 'chat' });
  assert.equal(onlyWeb.rows.length, 0);
});

test('رسالة واتساب ثانية من نفس الرقم تكمل نفس المحادثة', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz);
  const stub = graphStub();
  const first = await whatsapp.handleInbound(db, whatsapp.simulatePayload('PN-' + biz, '966500000123', 'محمد', 'هلا'), { fetchImpl: stub.fetchImpl });
  const second = await whatsapp.handleInbound(db, whatsapp.simulatePayload('PN-' + biz, '966500000123', 'محمد', 'أبغى موعد'), { fetchImpl: stub.fetchImpl });
  assert.equal(first.handled[0].sessionId, second.handled[0].sessionId);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?').get(biz).c, 1);
});

test('رقم phone_number_id غير معروف ما ينشئ محادثة', async () => {
  const db = open(':memory:');
  clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  const result = await whatsapp.handleInbound(db, whatsapp.simulatePayload('PN-unknown', '966500000123', 'محمد', 'هلا'), { fetchImpl: graphStub().fetchImpl });
  assert.equal(result.handled[0].ok, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM chat_sessions').get().c, 0);
});

test('التوكن ينحفظ مشفّر وما ينعرض، والرد يطلع من عميل Graph', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz);

  const raw = db.prepare("SELECT token_enc FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(biz);
  assert.ok(raw.token_enc);
  assert.ok(!String(raw.token_enc).includes('EAAG-test-token'));
  const view = channels.list(db, biz).find((row) => row.kind === 'whatsapp');
  assert.equal(view.hasToken, true);
  assert.equal(view.token_enc, undefined);

  const stub = graphStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966500000123', 'رد من الاستقبال', { fetchImpl: stub.fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(stub.calls.length, 1);
  assert.equal(JSON.parse(stub.calls[0].init.body).text.body, 'رد من الاستقبال');
});

test('عزل القنوات: قناة عيادة ما تنفع لعيادة ثانية', async () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  const b = clinic(db, 'عيادة النور', 'noor', 'BS-100002');
  connect(db, a);

  assert.equal(channels.get(db, b, 'whatsapp'), null);
  const listB = channels.list(db, b).find((row) => row.kind === 'whatsapp');
  assert.equal(listB.connected, false);
  assert.equal(listB.hasToken, false);

  const result = await whatsapp.handleInbound(db, whatsapp.simulatePayload('PN-' + a, '966500000123', 'محمد', 'هلا'), { fetchImpl: graphStub().fetchImpl });
  assert.equal(result.handled[0].businessId, a);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?').get(b).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?').get(a).c, 1);
  assert.equal(whatsapp.verifyChallenge(db, { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-' + a, 'hub.challenge': 'x' }).businessId, a);
  assert.equal(whatsapp.verifyChallenge(db, { 'hub.mode': 'subscribe', 'hub.verify_token': 'verify-' + b, 'hub.challenge': 'x' }).ok, false);
});
