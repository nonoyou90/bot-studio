'use strict';
// Two things a real deployment gets and a happy-path test never does: the same
// delivery arriving twice, and one delivery carrying several events. A repeat
// must not answer the customer a second time, and a batch must be read in full,
// in order, one reply per inbound message.
//
// Also pinned here: Kapso's webhook-management endpoint takes the project API
// key in X-API-Key. A bearer header there is read as an OAuth token and refused
// with "Invalid or expired CLI OAuth token", which is what a live v15 press hit.
// https://docs.kapso.ai/api/introduction.md (Authentication)
// https://docs.kapso.ai/api/platform/v1/webhooks/create-webhook.md (ApiKeyAuth: X-API-Key)

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const whatsapp = require('../src/lib/whatsapp');

const PID = '110987654321';
const KEY = 'kapso-project-key';
const SECRET = 'kapso-webhook-secret';
const PLATFORM = 'https://api.kapso.ai/platform/v1';
const PHONE = '201036701884';

function clinic(db, serial) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'bs-1', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(serial || 'BS-100001').lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30);
  return id;
}

function kapso(db, businessId, extra) {
  return channels.save(db, businessId, 'whatsapp', Object.assign({
    phone_number_id: PID,
    access_token: KEY,
    provider: 'kapso',
    auth_style: 'x-api-key',
    verify_token: 'botstudio123',
    app_secret: SECRET,
  }, extra || {}));
}

function okStub(ids) {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    n += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({ messaging_product: 'whatsapp', messages: [{ id: (ids && ids[n - 1]) || 'wamid.OUT' + n }] }),
    };
  };
  return { calls, fetchImpl };
}

function received(id, text, timestamp) {
  return {
    message: {
      id,
      timestamp: timestamp || '1730092800',
      type: 'text',
      from: PHONE,
      text: { body: text },
      kapso: {
        direction: 'inbound', status: 'received', processing_status: 'pending',
        origin: 'cloud_api', has_media: false, content: text,
      },
    },
    conversation: { id: 'conv_1', contact_name: 'محمد', phone_number: PHONE, phone_number_id: PID },
    is_new_conversation: false,
    phone_number_id: PID,
  };
}

function statusItem(wamid, word) {
  return {
    message: {
      id: wamid,
      timestamp: '1730092888',
      type: 'text',
      to: PHONE,
      kapso: {
        direction: 'outbound', status: word, processing_status: 'completed', origin: 'cloud_api',
        statuses: [
          { id: wamid, status: 'sent', timestamp: '1730092860', recipient_id: PHONE },
          { id: wamid, status: word, timestamp: '1730092888', recipient_id: PHONE },
        ],
      },
    },
    conversation: { id: 'conv_1', contact_name: 'محمد', phone_number: PHONE, phone_number_id: PID },
    phone_number_id: PID,
  };
}

function countRows(db, role) {
  return db.prepare('SELECT COUNT(*) AS c FROM chat_messages WHERE role = ?').get(role).c;
}

function logLines(db) {
  return db.prepare("SELECT detail FROM channel_events WHERE kind = 'whatsapp' ORDER BY id").all().map((r) => r.detail);
}

/* ---------------- the same delivery, twice ---------------- */

test('a repeated delivery with the same idempotency key answers once', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  const body = received('wamid.DUP1', 'أبغى موعد بكرة');
  const opts = {
    headers: { 'x-webhook-event': 'whatsapp.message.received' },
    idempotencyKey: 'delivery-abc',
    fetchImpl: stub.fetchImpl,
  };

  const first = await whatsapp.handleInbound(db, body, opts);
  assert.equal(first.handled[0].ok, true);
  const repliesAfterFirst = countRows(db, 'bot');
  assert.ok(repliesAfterFirst >= 1);
  assert.equal(countRows(db, 'user'), 1);

  const second = await whatsapp.handleInbound(db, body, opts);
  assert.equal(second.handled[0].duplicate, true);
  assert.equal(countRows(db, 'user'), 1, 'the inbound message is stored once');
  assert.equal(countRows(db, 'bot'), repliesAfterFirst, 'no second reply');
  assert.ok(logLines(db).some((line) => /تكرار متجاهل/.test(line)), 'the skip is in the platform log');
});

test('a retry that carries a fresh idempotency key is still caught by the fingerprint', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  const body = received('wamid.DUP2', 'موعد');

  await whatsapp.handleInbound(db, body, {
    headers: { 'x-webhook-event': 'whatsapp.message.received' },
    idempotencyKey: 'delivery-1',
    fetchImpl: stub.fetchImpl,
  });
  const replies = countRows(db, 'bot');

  const retry = await whatsapp.handleInbound(db, body, {
    headers: { 'x-webhook-event': 'whatsapp.message.received' },
    idempotencyKey: 'delivery-2',
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(retry.handled[0].duplicate, true);
  assert.equal(countRows(db, 'bot'), replies);
});

test('a delivery with no idempotency key at all is deduped on the message itself', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  const body = received('wamid.DUP3', 'هلا');

  await whatsapp.handleInbound(db, body, { headers: { 'x-webhook-event': 'whatsapp.message.received' }, fetchImpl: stub.fetchImpl });
  const replies = countRows(db, 'bot');
  const again = await whatsapp.handleInbound(db, body, { headers: { 'x-webhook-event': 'whatsapp.message.received' }, fetchImpl: stub.fetchImpl });
  assert.equal(again.handled[0].duplicate, true);
  assert.equal(countRows(db, 'bot'), replies);
});

test('two different messages with the same text are both answered', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  const headers = { 'x-webhook-event': 'whatsapp.message.received' };

  await whatsapp.handleInbound(db, received('wamid.SAME1', 'موعد', '1730092800'), { headers, fetchImpl: stub.fetchImpl });
  const afterFirst = countRows(db, 'bot');
  await whatsapp.handleInbound(db, received('wamid.SAME2', 'موعد', '1730092900'), { headers, fetchImpl: stub.fetchImpl });

  assert.equal(countRows(db, 'user'), 2, 'a real second message is not a duplicate');
  assert.ok(countRows(db, 'bot') > afterFirst);
});

/* ---------------- one delivery, several events ---------------- */

test('a batched delivery answers once per inbound message, in order', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  const body = {
    type: 'whatsapp.message.received',
    batch: true,
    data: [received('wamid.BAT1', 'أول رسالة'), received('wamid.BAT2', 'ثاني رسالة')],
    batch_info: { size: 2 },
  };

  const out = await whatsapp.handleInbound(db, body, {
    headers: { 'x-webhook-batch': 'true' },
    idempotencyKey: 'batch-1',
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(out.messages, 2);
  assert.equal(out.handled.length, 2);
  assert.ok(out.handled.every((entry) => entry.ok));

  const users = db.prepare("SELECT body FROM chat_messages WHERE role = 'user' ORDER BY id").all().map((r) => r.body);
  assert.deepEqual(users, ['أول رسالة', 'ثاني رسالة'], 'both messages stored, in delivery order');
  assert.ok(countRows(db, 'bot') >= 2, 'one reply turn per message');
  assert.ok(stub.calls.length >= 2, 'the replies actually left');
});

test('a status-only batch records the receipts and answers nobody', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  // Put a sent message in the conversation so the receipt has something to move.
  await whatsapp.handleInbound(db, received('wamid.IN1', 'موعد'), {
    headers: { 'x-webhook-event': 'whatsapp.message.received' }, fetchImpl: stub.fetchImpl,
  });
  const sentId = db.prepare("SELECT wa_message_id FROM chat_messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1").get().wa_message_id;
  assert.ok(sentId);
  const before = countRows(db, 'bot');
  const usersBefore = countRows(db, 'user');

  const body = {
    type: 'whatsapp.message.delivered',
    batch: true,
    data: [statusItem(sentId, 'delivered')],
    batch_info: { size: 1 },
  };
  const out = await whatsapp.handleInbound(db, body, { headers: { 'x-webhook-batch': 'true' } });
  assert.equal(out.messages, 0);
  assert.equal(out.handled.length, 0, 'no reply work from a receipt');
  assert.equal(countRows(db, 'bot'), before);
  assert.equal(countRows(db, 'user'), usersBefore);
  assert.equal(db.prepare('SELECT status FROM chat_messages WHERE wa_message_id = ?').get(sentId).status, 'delivered');
});

test('a repeated receipt does not write the same line twice', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  await whatsapp.handleInbound(db, received('wamid.IN2', 'موعد'), {
    headers: { 'x-webhook-event': 'whatsapp.message.received' }, fetchImpl: stub.fetchImpl,
  });
  const sentId = db.prepare("SELECT wa_message_id FROM chat_messages WHERE role = 'bot' ORDER BY id DESC LIMIT 1").get().wa_message_id;

  const body = { type: 'whatsapp.message.read', batch: true, data: [statusItem(sentId, 'read')] };
  await whatsapp.handleInbound(db, body, { headers: { 'x-webhook-batch': 'true' } });
  const lines = logLines(db).filter((line) => /حالة رسالة/.test(line)).length;
  await whatsapp.handleInbound(db, body, { headers: { 'x-webhook-batch': 'true' } });
  const after = logLines(db).filter((line) => /حالة رسالة/.test(line)).length;
  assert.equal(after, lines, 'the duplicate receipt is skipped, not logged again');
});

/* ---------------- the credential Kapso actually accepts ---------------- */

test('registration uses X-API-Key even when the channel sends with Bearer', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz, { auth_style: 'bearer' });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return { ok: true, status: 201, json: async () => ({ data: { id: 'wh_1' } }) };
  };
  const out = await whatsapp.registerKapsoWebhook(row, 'https://demo.trycloudflare.com/webhook/whatsapp', { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PLATFORM + '/whatsapp/phone_numbers/' + PID + '/webhooks');
  assert.equal(calls[0].init.headers['X-API-Key'], KEY, 'the project API key rides in X-API-Key');
  assert.equal(calls[0].init.headers.Authorization, undefined, 'never a bearer on the platform API');
});

test('Kapso\'s OAuth refusal is shown as it came, not reinterpreted', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz);
  const fetchImpl = async () => ({
    ok: false, status: 401, json: async () => ({ error: 'Invalid or expired CLI OAuth token' }),
  });
  const out = await whatsapp.registerKapsoWebhook(row, 'https://demo.trycloudflare.com/webhook/whatsapp', { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.http, 401);
  assert.equal(out.error, 'Invalid or expired CLI OAuth token');
});
