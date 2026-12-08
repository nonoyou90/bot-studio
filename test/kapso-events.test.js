'use strict';
// Kapso's own webhook dialog registers a v2 event webhook, not a Meta one, so
// the same endpoint has to read both shapes. Every field name asserted here
// comes from Kapso's published v2 reference:
//   https://docs.kapso.ai/docs/platform/webhooks/message-events.md
//   https://docs.kapso.ai/docs/platform/webhooks/overview.md
// and the registration body from:
//   https://docs.kapso.ai/api/platform/v1/webhooks/create-webhook.md

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const nodeCrypto = require('node:crypto');

const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const whatsapp = require('../src/lib/whatsapp');
const kapsoEvents = require('../src/lib/kapso-events');

const PID = '110987654321';
const KEY = 'kapso-project-key';
const SECRET = 'kapso-webhook-secret';
const KAPSO_BASE = 'https://api.kapso.ai/meta/whatsapp/v24.0';
const PLATFORM = 'https://api.kapso.ai/platform/v1';
const PHONE = '966501234567';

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

// whatsapp.message.received, verbatim shape from Kapso's v2 reference.
function received(from, text, extra) {
  const id = (extra && extra.id) || 'wamid.KIN1';
  return {
    message: {
      id,
      timestamp: '1730092800',
      type: 'text',
      from,
      text: { body: text },
      kapso: {
        direction: 'inbound', status: 'received', processing_status: 'pending',
        origin: 'cloud_api', has_media: false, content: text,
      },
    },
    conversation: {
      id: 'conv_1', contact_name: 'محمد', phone_number: from, status: 'active',
      phone_number_id: PID,
    },
    is_new_conversation: true,
    phone_number_id: PID,
  };
}

// whatsapp.message.sent / delivered / read / failed, same reference.
function receipt(wamid, word, errors) {
  const history = [{ id: wamid, status: 'sent', timestamp: '1730092860', recipient_id: PHONE }];
  if (word !== 'sent') {
    const last = { id: wamid, status: word, timestamp: '1730092888', recipient_id: PHONE };
    if (errors) last.errors = errors;
    history.push(last);
  }
  return {
    message: {
      id: wamid,
      timestamp: '1730092888',
      type: 'text',
      to: PHONE,
      text: { body: 'رد' },
      kapso: {
        direction: 'outbound', status: word, processing_status: 'completed',
        origin: 'cloud_api', has_media: false, statuses: history,
      },
    },
    conversation: { id: 'conv_1', contact_name: 'محمد', phone_number: PHONE, phone_number_id: PID },
    is_new_conversation: false,
    phone_number_id: PID,
  };
}

const EVENT = (name) => ({ 'x-webhook-event': name });

/* ---------------- reading the payload ---------------- */

test('a Kapso v2 received event maps to the internal inbound shape', () => {
  const parsed = whatsapp.parseAny(received(PHONE, 'أبغى موعد بكرة'), EVENT('whatsapp.message.received'));
  assert.equal(parsed.shape, 'kapso');
  assert.equal(parsed.event, 'whatsapp.message.received');
  assert.equal(parsed.messages.length, 1);
  const m = parsed.messages[0];
  assert.equal(m.phoneNumberId, PID);
  assert.equal(m.from, PHONE);
  assert.equal(m.name, 'محمد');
  assert.equal(m.text, 'أبغى موعد بكرة');
  assert.equal(m.type, 'text');
  assert.equal(m.messageId, 'wamid.KIN1');
  assert.equal(m.timestamp, '1730092800');
  assert.equal(parsed.statuses.length, 0);
});

test('a Kapso event with only a business-scoped id still names the customer', () => {
  const body = received(undefined, 'هلا');
  delete body.message.from;
  delete body.conversation.phone_number;
  body.message.from_user_id = 'US.13491208655302741918';
  const parsed = whatsapp.parseAny(body, EVENT('whatsapp.message.received'));
  assert.equal(parsed.messages[0].from, 'US.13491208655302741918');
});

test('a batched Kapso delivery is read item by item', () => {
  const body = {
    type: 'whatsapp.message.received',
    batch: true,
    data: [received(PHONE, 'أول', { id: 'wamid.B1' }), received(PHONE, 'ثاني', { id: 'wamid.B2' })],
    batch_info: { size: 2 },
  };
  const parsed = whatsapp.parseAny(body, { 'x-webhook-batch': 'true' });
  assert.equal(parsed.shape, 'kapso');
  assert.equal(parsed.messages.length, 2);
  assert.deepEqual(parsed.messages.map((m) => m.messageId), ['wamid.B1', 'wamid.B2']);
});

test('a Meta payload on the same endpoint is still read as Meta', () => {
  const metaBody = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'waba',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: PID },
          contacts: [{ profile: { name: 'محمد' }, wa_id: PHONE }],
          messages: [{ from: PHONE, id: 'wamid.M1', timestamp: '1', type: 'text', text: { body: 'سلام' } }],
        },
      }],
    }],
  };
  const parsed = whatsapp.parseAny(metaBody, {});
  assert.equal(parsed.shape, 'meta');
  assert.equal(parsed.messages[0].messageId, 'wamid.M1');
  assert.equal(parsed.messages[0].text, 'سلام');
  assert.equal(kapsoEvents.isKapso(metaBody, {}), false);
});

/* ---------------- the inbound path ---------------- */

test('a Kapso v2 message event creates the inbound message and the reply leaves through Kapso', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();

  const out = await whatsapp.handleInbound(db, received(PHONE, 'أبغى موعد بكرة'), {
    headers: EVENT('whatsapp.message.received'),
    fetchImpl: stub.fetchImpl,
  });
  assert.equal(out.messages, 1);
  assert.equal(out.handled[0].ok, true);

  const session = db.prepare("SELECT * FROM chat_sessions WHERE channel = 'whatsapp'").get();
  assert.ok(session, 'a conversation was opened');
  assert.equal(session.customer_phone, PHONE);
  const inbound = db.prepare("SELECT * FROM chat_messages WHERE session_id = ? AND role = 'user'").get(session.id);
  assert.equal(inbound.body, 'أبغى موعد بكرة');

  assert.ok(stub.calls.length >= 1, 'the bot answered');
  assert.equal(stub.calls[0].url, KAPSO_BASE + '/' + PID + '/messages');
  assert.equal(stub.calls[0].init.headers['X-API-Key'], KEY);
});

test('a Kapso delivered event moves the message it names', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub(['wamid.TRACK1']);
  await whatsapp.handleInbound(db, received(PHONE, 'السلام عليكم'), {
    headers: EVENT('whatsapp.message.received'), fetchImpl: stub.fetchImpl,
  });
  const before = db.prepare("SELECT status FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get();
  assert.equal(before.status, 'sent');

  await whatsapp.handleInbound(db, receipt('wamid.TRACK1', 'delivered'), {
    headers: EVENT('whatsapp.message.delivered'),
  });
  assert.equal(db.prepare("SELECT status FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get().status, 'delivered');

  await whatsapp.handleInbound(db, receipt('wamid.TRACK1', 'read'), {
    headers: EVENT('whatsapp.message.read'),
  });
  assert.equal(db.prepare("SELECT status FROM chat_messages WHERE wa_message_id = 'wamid.TRACK1'").get().status, 'read');
});

test('a Kapso failed event keeps the provider\'s own error code and text', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub(['wamid.TRACK2']);
  await whatsapp.handleInbound(db, received(PHONE, 'السلام عليكم'), {
    headers: EVENT('whatsapp.message.received'), fetchImpl: stub.fetchImpl,
  });

  await whatsapp.handleInbound(db, receipt('wamid.TRACK2', 'failed', [{
    code: 131047, title: 'Re-engagement message',
    message: 'More than 24 hours have passed since the recipient last replied',
  }]), { headers: EVENT('whatsapp.message.failed') });

  const row = db.prepare("SELECT * FROM chat_messages WHERE wa_message_id = 'wamid.TRACK2'").get();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 131047);
  assert.match(row.error_text, /24 hours/);
});

test('a Meta-shaped payload still drives the same Kapso channel', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const stub = okStub();
  const metaBody = {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'waba',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: PID },
          contacts: [{ profile: { name: 'محمد' }, wa_id: PHONE }],
          messages: [{ from: PHONE, id: 'wamid.M9', timestamp: '1', type: 'text', text: { body: 'موعد' } }],
        },
      }],
    }],
  };
  const out = await whatsapp.handleInbound(db, metaBody, { fetchImpl: stub.fetchImpl });
  assert.equal(out.messages, 1);
  assert.equal(out.handled[0].ok, true);
  const inbound = db.prepare("SELECT body FROM chat_messages WHERE role = 'user'").get();
  assert.equal(inbound.body, 'موعد');
});

/* ---------------- the route: the header decides how a POST is checked ------ */

const DB = path.join(os.tmpdir(), 'botstudio-kapso-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

async function withServer(fn) {
  const { getDb } = require('../src/store');
  const db = getDb();
  const original = whatsapp.handleInbound;
  whatsapp.handleInbound = async () => ({ messages: 1, handled: [{ ok: true, replies: [] }] });
  const app = express();
  app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use('/webhook/whatsapp', require('../src/routes/webhook'));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/webhook/whatsapp';
  try {
    await fn({ db, base });
  } finally {
    whatsapp.handleInbound = original;
    await new Promise((resolve) => server.close(resolve));
  }
}

function freshChannel(db, extra) {
  db.prepare('DELETE FROM channels WHERE business_id IN (SELECT id FROM businesses)').run();
  let biz = db.prepare('SELECT id FROM businesses ORDER BY id LIMIT 1').get();
  if (!biz) {
    biz = {
      id: db.prepare(
        `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
         VALUES ('عيادة الابتسامة', 'bs-route', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة')`
      ).run().lastInsertRowid,
    };
  }
  kapso(db, biz.id, extra);
  return biz.id;
}

function sign(body, secret) {
  return nodeCrypto.createHmac('sha256', secret).update(body).digest('hex');
}

test('Kapso\'s header verifies the native shape: good 200, bad 403', async () => {
  await withServer(async ({ db, base }) => {
    freshChannel(db, { verify_signature: '1' });
    const body = JSON.stringify(received(PHONE, 'سلام'));

    const bad = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': 'deadbeef', 'x-webhook-event': 'whatsapp.message.received' },
      body,
    });
    assert.equal(bad.status, 403);

    const good = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': sign(body, SECRET), 'x-webhook-event': 'whatsapp.message.received' },
      body,
    });
    assert.equal(good.status, 200);
    assert.equal((await good.json()).shape, 'kapso');
  });
});

test('Meta\'s sha256= header verifies a Meta-shaped body on the same channel', async () => {
  await withServer(async ({ db, base }) => {
    freshChannel(db, { verify_signature: '1' });
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: PID },
        messages: [{ from: PHONE, id: 'wamid.M2', timestamp: '1', type: 'text', text: { body: 'سلام' } }],
      } }] }],
    });

    const bad = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + sign(body, 'wrong-secret') },
      body,
    });
    assert.equal(bad.status, 403);

    const good = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + sign(body, SECRET) },
      body,
    });
    assert.equal(good.status, 200);
    assert.equal((await good.json()).shape, 'meta');
  });
});

test('a meta-kind webhook forwarded by Kapso is checked with Kapso\'s header', async () => {
  await withServer(async ({ db, base }) => {
    freshChannel(db, { verify_signature: '1' });
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: PID },
        messages: [{ from: PHONE, id: 'wamid.M3', timestamp: '1', type: 'text', text: { body: 'سلام' } }],
      } }] }],
    });
    const good = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': sign(body, SECRET), 'x-idempotency-key': 'abc' },
      body,
    });
    assert.equal(good.status, 200);
    const out = await good.json();
    assert.equal(out.shape, 'meta');
  });
});

test('with verification on, a POST with no signature header at all is refused', async () => {
  await withServer(async ({ db, base }) => {
    freshChannel(db, { verify_signature: '1' });
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(received(PHONE, 'سلام')),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, 'missing_signature');
  });
});

/* ---------------- one press: register our URL with Kapso ------------------ */

test('the registration call posts the documented body with the project key', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return {
      ok: true, status: 201,
      json: async () => ({ data: { id: '9e8d7c6b', url: 'https://demo.trycloudflare.com/webhook/whatsapp', active: true } }),
    };
  };
  const out = await whatsapp.registerKapsoWebhook(row, 'https://demo.trycloudflare.com/webhook/whatsapp', { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.http, 201);
  assert.equal(out.id, '9e8d7c6b');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PLATFORM + '/whatsapp/phone_numbers/' + PID + '/webhooks');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['X-API-Key'], KEY);
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body, {
    whatsapp_webhook: {
      kind: 'meta',
      url: 'https://demo.trycloudflare.com/webhook/whatsapp',
      secret_key: SECRET,
      active: true,
    },
  });
});

test('a refused registration keeps Kapso\'s own words', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz);
  const fetchImpl = async () => ({
    ok: false, status: 401, json: async () => ({ error: 'Invalid API key' }),
  });
  const out = await whatsapp.registerKapsoWebhook(row, 'https://demo.trycloudflare.com/webhook/whatsapp', { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.http, 401);
  assert.equal(out.error, 'Invalid API key');
});

test('registration never leaves without the secret Kapso requires', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz, { app_secret: '' });
  let called = 0;
  const fetchImpl = async () => { called += 1; return { ok: true, status: 201, json: async () => ({}) }; };
  const out = await whatsapp.registerKapsoWebhook(channels.get(db, biz, 'whatsapp'), 'https://demo.trycloudflare.com/webhook/whatsapp', { fetchImpl });
  assert.equal(out.ok, false);
  assert.match(out.error, /secret_key/);
  assert.equal(called, 0, 'nothing was sent');
});
