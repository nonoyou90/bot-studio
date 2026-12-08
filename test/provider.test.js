'use strict';
// Two Cloud API hosts behind one sender. Kapso's Meta proxy mirrors Meta's
// request and response shapes, so the differences that matter are the base URL,
// the auth header (X-API-Key instead of Bearer), the webhook signature header
// (X-Webhook-Signature, hex, no prefix) and the absence of a verify-token
// handshake. The webhook registration belongs to Kapso's dashboard, so the Meta
// registration must never run for these channels.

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
const hooks = require('../src/lib/meta-hooks');

const KAPSO_BASE = 'https://api.kapso.ai/meta/whatsapp/v24.0';
const PID = '110987654321';
const KEY = 'kapso-project-key';

function clinic(db, serial) {
  const key = serial || 'BS-100001';
  const found = db.prepare('SELECT id FROM businesses WHERE serial = ?').get(key);
  if (found) return found.id;
  return db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'bs-1', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(key).lastInsertRowid;
}

function kapso(db, businessId, extra) {
  return channels.save(db, businessId, 'whatsapp', Object.assign({
    phone_number_id: PID,
    access_token: KEY,
    provider: 'kapso',
    auth_style: 'x-api-key',
    verify_token: 'botstudio123',
    app_secret: 'kapso-webhook-secret',
  }, extra || {}));
}

function meta(db, businessId, extra) {
  return channels.save(db, businessId, 'whatsapp', Object.assign({
    phone_number_id: '1443554542181183',
    waba_id: '1138385839079207',
    access_token: 'EAAG-meta-token',
    provider: 'meta',
    verify_token: 'botstudio123',
  }, extra || {}));
}

function okStub() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return {
      ok: true,
      status: 200,
      json: async () => ({ messaging_product: 'whatsapp', contacts: [{ wa_id: '966501234567' }], messages: [{ id: 'wamid.KAPSO1' }] }),
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('a Kapso channel posts to the Kapso base with X-API-Key and the same Meta body', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const fetchImpl = okStub();

  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'أهلًا، موعدك بكرة', { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.messageId, 'wamid.KAPSO1');
  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.equal(call.url, KAPSO_BASE + '/' + PID + '/messages');
  assert.equal(call.init.headers['X-API-Key'], KEY);
  assert.equal(call.init.headers.Authorization, undefined, 'no Bearer on the Kapso path');
  const body = JSON.parse(call.init.body);
  assert.equal(body.messaging_product, 'whatsapp');
  assert.equal(body.to, '966501234567');
  assert.equal(body.type, 'text');
  assert.equal(body.text.body, 'أهلًا، موعدك بكرة');
});

test('a Meta channel still posts to graph.facebook.com with Bearer', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  meta(db, biz);
  const fetchImpl = okStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl });
  assert.equal(out.ok, true);
  const call = fetchImpl.calls[0];
  assert.match(call.url, /^https:\/\/graph\.facebook\.com\/v21\.0\/1443554542181183\/messages$/);
  assert.equal(call.init.headers.Authorization, 'Bearer EAAG-meta-token');
  assert.equal(call.init.headers['X-API-Key'], undefined);
});

test('a custom API base wins over the provider default', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz, { api_base: 'https://proxy.example.com/meta/v24.0/' });
  const fetchImpl = okStub();
  await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl });
  assert.equal(fetchImpl.calls[0].url, 'https://proxy.example.com/meta/v24.0/' + PID + '/messages');
});

test('a Kapso channel needs no WABA id to send', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz);
  assert.equal(row.waba_id, null);
  assert.equal(row.sendable, true);
  const fetchImpl = okStub();
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(fetchImpl.calls.length, 1);
});

test('Kapso\'s 402 answer surfaces its text code instead of a blank failure', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  kapso(db, biz);
  const fetchImpl = async () => ({
    ok: false,
    status: 402,
    json: async () => ({ error: 'Project cannot be charged for Meta messaging fees', code: 'insufficient_credits' }),
  });
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'رد', { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.status, 402);
  assert.equal(out.codeText, 'insufficient_credits');
  assert.match(whatsapp.describeFailure(out), /insufficient_credits/);
});

test('the Meta webhook registration never runs for a Kapso channel', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = kapso(db, biz);
  channels.setPublicBase(db, biz, 'whatsapp', 'https://demo.trycloudflare.com');
  const fetchImpl = okStub();
  const out = await hooks.override(channels.get(db, biz, 'whatsapp'), 'https://demo.trycloudflare.com', { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'not_meta');
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(hooks.bootCandidates(db).length, 0, 'nothing to register on boot');
  assert.equal(row.provider, 'kapso');
});

test('Kapso\'s signature is hex HMAC-SHA256 over the raw body, with no prefix', () => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
  const good = nodeCrypto.createHmac('sha256', 'kapso-webhook-secret').update(body).digest('hex');
  assert.equal(whatsapp.verifyKapsoSignature('kapso-webhook-secret', body, good), true);
  assert.equal(whatsapp.verifyKapsoSignature('kapso-webhook-secret', body, 'sha256=' + good), false, 'the prefix is Meta style, not Kapso');
  assert.equal(whatsapp.verifyKapsoSignature('kapso-webhook-secret', body, 'deadbeef'), false);
  assert.equal(whatsapp.verifyKapsoSignature('kapso-webhook-secret', body, ''), false);
});

/* ---------------- the route: provider decides how a POST is checked -------- */

const DB = path.join(os.tmpdir(), 'botstudio-provider-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

function payload(phoneNumberId, from, text) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'waba',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15556399662', phone_number_id: phoneNumberId },
          contacts: [{ profile: { name: 'محمد' }, wa_id: from }],
          messages: [{ from, id: 'wamid.IN', timestamp: '1', type: 'text', text: { body: text } }],
        },
      }],
    }],
  };
}

async function withServer(fn) {
  const { getDb } = require('../src/store');
  const db = getDb();
  const whatsappLib = require('../src/lib/whatsapp');
  const original = whatsappLib.handleInbound;
  whatsappLib.handleInbound = async () => ({ messages: 1, handled: [{ ok: true, replies: [] }] });

  const app = express();
  app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use('/webhook/whatsapp', require('../src/routes/webhook'));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/webhook/whatsapp';
  try {
    await fn({ db, base });
  } finally {
    whatsappLib.handleInbound = original;
    await new Promise((resolve) => server.close(resolve));
  }
}

function channelRow(db, businessId) {
  db.prepare('DELETE FROM channels WHERE business_id = ?').run(businessId);
  db.prepare('DELETE FROM webhook_hits').run();
}

test('with the signature check off, a Meta-shaped POST is accepted', async () => {
  await withServer(async ({ db, base }) => {
    const biz = clinic(db, 'BS-100001');
    channelRow(db, biz);
    kapso(db, biz, { verify_signature: '0' });
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': 'nonsense' },
      body: JSON.stringify(payload(PID, '966501234567', 'سلام عليكم')),
    });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.received, true);
  });
});

test('with the signature check on, Kapso\'s header decides: bad 403, good 200', async () => {
  await withServer(async ({ db, base }) => {
    const biz = clinic(db, 'BS-100001');
    channelRow(db, biz);
    kapso(db, biz, { verify_signature: '1' });
    const body = JSON.stringify(payload(PID, '966501234567', 'سلام عليكم'));

    const bad = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': 'deadbeef' },
      body,
    });
    assert.equal(bad.status, 403);

    const good = nodeCrypto.createHmac('sha256', 'kapso-webhook-secret').update(body).digest('hex');
    const ok = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-webhook-signature': good },
      body,
    });
    assert.equal(ok.status, 200);
  });
});

test('the GET check answers a Kapso channel instead of failing the handshake', async () => {
  await withServer(async ({ db, base }) => {
    const biz = clinic(db, 'BS-100001');
    channelRow(db, biz);
    kapso(db, biz);
    const plain = await fetch(base);
    assert.equal(plain.status, 200);
    assert.match(await plain.text(), /Bot Studio webhook/);

    // Meta's own handshake still works on a Meta channel.
    channelRow(db, biz);
    meta(db, biz, { verify_token: 'meta-verify' });
    const handshake = await fetch(base + '?hub.mode=subscribe&hub.verify_token=meta-verify&hub.challenge=4242');
    assert.equal(handshake.status, 200);
    assert.equal((await handshake.text()).trim(), '4242');

    const wrong = await fetch(base + '?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=4242');
    assert.equal(wrong.status, 403);
  });
});
