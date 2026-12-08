'use strict';
// The live bug, pinned down: the channels form saves the Phone number ID, the
// WABA, the verify token and the permanent token, and it never sends a status
// field. The row therefore stayed at status 'off' until someone pressed the
// connection check, and every outbound send was refused with "the channel is
// not connected" while inbound messages on the same row worked fine, because
// inbound never looked at the flag. The flag is a record of a check that
// succeeded once; it is not what a Graph send needs.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const channels = require('../src/lib/channels');
const whatsapp = require('../src/lib/whatsapp');
const providers = require('../src/lib/providers');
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
  return id;
}

// Exactly what the form posts. No status field: that is the live case.
function saveFromForm(db, businessId, extra) {
  return channels.save(db, businessId, 'whatsapp', Object.assign({
    phone_number_id: '1443554542181183',
    waba_id: '1138385839079207',
    verify_token: 'botstudio123',
    access_token: 'EAAG-live-shaped-token',
  }, extra || {}));
}

function okStub(ids) {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    n += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ messaging_product: 'whatsapp', messages: [{ id: (ids && ids[n - 1]) || 'wamid.OUT' + n }] }),
    };
  };
  return { calls, fetchImpl };
}

// Meta's own answer when the 24 hour window is closed.
function failStub() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: false,
      status: 400,
      json: async () => ({
        error: {
          message: '(#131047) Re-engagement message',
          type: 'OAuthException',
          code: 131047,
          error_subcode: 2494010,
          error_user_title: 'الرسالة ما وصلت',
          error_user_msg: 'ما مضى 24 ساعة على آخر رسالة من العميل.',
          fbtrace_id: 'AbCdEf',
        },
      }),
    };
  };
  return { calls, fetchImpl };
}

test('credentials saved from the form send without a connection check first', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  const row = saveFromForm(db, biz);
  assert.equal(row.status, 'off', 'the form never sets a status: this is the live state');
  assert.equal(row.connected, false);

  const view = channels.get(db, biz, 'whatsapp');
  assert.equal(view.sendable, true, 'a send only needs the number id and the token');

  const stub = okStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'أهلًا، موعدك بكرة الساعة ١٠', { fetchImpl: stub.fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.messageId, 'wamid.OUT1');
  assert.equal(stub.calls.length, 1);
  const body = JSON.parse(stub.calls[0].init.body);
  assert.equal(body.to, '966501234567');
  assert.equal(body.text.body, 'أهلًا، موعدك بكرة الساعة ١٠');
});

test('the guard still holds when the token was never saved', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz, { access_token: '' });

  const stub = okStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl: stub.fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'not_connected');
  assert.equal(out.reason, 'no_credentials');
  assert.equal(stub.calls.length, 0, 'nothing leaves the platform without a token');

  const listed = channels.list(db, biz).find((row) => row.kind === 'whatsapp');
  assert.equal(listed.sendable, false);
  assert.equal(listed.connected, false);
});

test('a Graph rejection comes back as the code and the text Meta sent, not as "not connected"', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);

  const stub = failStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl: stub.fetchImpl });
  assert.equal(out.ok, false);
  assert.notEqual(out.error, 'not_connected');
  assert.equal(out.status, 400);
  assert.equal(out.code, 131047);
  assert.equal(out.subcode, 2494010);
  assert.match(out.error, /131047/);
  assert.match(whatsapp.describeFailure(out), /131047/);
  assert.match(whatsapp.describeFailure(out), /2494010/);
});

test('the channel counts as live for the notification providers once the credentials are saved', () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  assert.equal(providers.state(db, biz).whatsapp.live, false);
  saveFromForm(db, biz);
  const state = providers.state(db, biz).whatsapp;
  assert.equal(state.live, true, 'saved credentials are a working line');
  assert.equal(state.reason, null);
});

test('a staff reply records the wamid and the real status', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);
  const session = bot.createSession(db, biz);
  db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = ? WHERE id = ?").run('966501234567', session);

  const reply = crm.addStaffReply(db, session, biz, 'موعدك بكرة ١٠', 'أم عبدالله');
  const stub = okStub(['wamid.STAFF1']);
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'موعدك بكرة ١٠', { fetchImpl: stub.fetchImpl });
  whatsapp.applyOutcome(db, reply.messageId, out);

  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(reply.messageId);
  assert.equal(row.channel, 'whatsapp');
  assert.equal(row.status, 'sent');
  assert.equal(row.wa_message_id, 'wamid.STAFF1');
  assert.equal(row.error_code, null);
});

test('a staff reply that Meta refused is marked failed with the code, never done', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);
  const session = bot.createSession(db, biz);
  db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = ? WHERE id = ?").run('966501234567', session);

  const reply = crm.addStaffReply(db, session, biz, 'موعدك بكرة ١٠', 'أم عبدالله');
  const stub = failStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'موعدك بكرة ١٠', { fetchImpl: stub.fetchImpl });
  whatsapp.applyOutcome(db, reply.messageId, out);

  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(reply.messageId);
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 131047);
  assert.match(row.error_text, /24/);
  assert.equal(row.wa_message_id, null);
});

test('the bot\'s own replies carry what actually happened to them', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);

  const ok = okStub();
  const first = await whatsapp.handleInbound(db, whatsapp.simulatePayload('1443554542181183', '966501234567', 'محمد', 'السلام عليكم'), { fetchImpl: ok.fetchImpl });
  assert.equal(first.handled[0].ok, true);
  const sent = db.prepare("SELECT * FROM chat_messages WHERE role = 'bot' ORDER BY id").all();
  assert.ok(sent.length >= 1);
  for (const row of sent) {
    assert.equal(row.status, 'sent');
    assert.equal(row.channel, 'whatsapp');
    assert.match(String(row.wa_message_id), /^wamid\./);
  }

  const db2 = open(':memory:');
  const biz2 = clinic(db2, 'عيادة النور', 'noor', 'BS-100002');
  saveFromForm(db2, biz2);
  const bad = failStub();
  await whatsapp.handleInbound(db2, whatsapp.simulatePayload('1443554542181183', '966501234567', 'محمد', 'السلام عليكم'), { fetchImpl: bad.fetchImpl });
  const failed = db2.prepare("SELECT * FROM chat_messages WHERE role = 'bot' ORDER BY id").all();
  assert.ok(failed.length >= 1);
  for (const row of failed) {
    assert.equal(row.status, 'failed', 'a reply that never left is not done');
    assert.equal(row.error_code, 131047);
  }
});

test('a delivery receipt from Meta moves the message to delivered, and a failure to failed', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);
  const stub = okStub(['wamid.TRACK1']);
  await whatsapp.handleInbound(db, whatsapp.simulatePayload('1443554542181183', '966501234567', 'محمد', 'السلام عليكم'), { fetchImpl: stub.fetchImpl });
  const before = db.prepare("SELECT * FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get();
  assert.equal(before.status, 'sent');

  await whatsapp.handleInbound(db, receipt('wamid.TRACK1', 'delivered'));
  const after = db.prepare("SELECT * FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get();
  assert.equal(after.status, 'delivered');

  await whatsapp.handleInbound(db, receipt('wamid.TRACK1', 'read'));
  assert.equal(db.prepare("SELECT status FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get().status, 'read');

  await whatsapp.handleInbound(db, receipt('wamid.TRACK1', 'failed', 131026));
  const failed = db.prepare("SELECT * FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error_code, 131026);
});

test('the conversation knows a reply never left, so the page cannot say it is done', () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);
  const session = bot.createSession(db, biz);
  db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = ? WHERE id = ?").run('966501234567', session);
  bot.addMessage(db, session, 'user', 'السلام عليكم');
  const reply = crm.addStaffReply(db, session, biz, 'موعدك بكرة', 'أم عبدالله');
  whatsapp.applyOutcome(db, reply.messageId, { ok: false, error: 'Re-engagement message', status: 400, code: 131047 });

  const data = crm.getConversation(db, session, biz);
  assert.equal(data.failedCount, 1);
  const row = data.messages.find((m) => m.id === reply.messageId);
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 131047);
});

test('a message Meta accepted marks the line as connected, not just saved', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  saveFromForm(db, biz);
  assert.equal(channels.list(db, biz).find((row) => row.kind === 'whatsapp').connected, false);

  const stub = okStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl: stub.fetchImpl });
  assert.equal(out.ok, true);

  const view = channels.list(db, biz).find((row) => row.kind === 'whatsapp');
  assert.equal(view.connected, true, 'Meta accepted a message on this line');
  assert.equal(view.sendable, true);
});

function receipt(messageId, status, code) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: '1138385839079207',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15556399662', phone_number_id: '1443554542181183' },
          statuses: [Object.assign({
            id: messageId,
            status,
            timestamp: '1',
            recipient_id: '966501234567',
          }, code ? { errors: [{ code, title: 'Message failed', message: 'Message failed to send' }] } : {})],
        },
      }],
    }],
  };
}
