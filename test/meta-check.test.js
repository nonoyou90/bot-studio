'use strict';
// "Why is Meta not posting?" has four answers, and this file holds them: the
// subscribed apps, the subscribe POST that runs whenever his app is missing
// from that list, the account's numbers, and the saved number's own record.
// Plus the one line that answers the question before any of them: did a POST
// arrive at all.

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const nodeCrypto = require('node:crypto');

const { open } = require('../src/db');
const diag = require('../src/lib/wa-diag');
const secrets = require('../src/lib/crypto');

const TOKEN = 'EAAG-test-token-that-must-never-be-stored';
const WABA = '1138385839079207';
const PID = '1443554542181183';
const HIS_APP = '1234567890123456';
const META_APP = '2202427980234937';

const row = { phone_number_id: PID, waba_id: WABA, token: TOKEN };

function fixture() {
  const db = open(':memory:');
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('عيادة الابتسامة', 'bs-1', 'الرياض', '0112345678', '0112345678', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة').lastInsertRowid;
  return { db, id };
}

// A fetch that answers like Meta, and remembers every call it was asked to make.
function metaFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    const method = (init && init.method) || 'GET';
    const short = String(url).replace('https://graph.facebook.com/v21.0', '');
    calls.push(method + ' ' + short);
    const answer = routes[method + ' ' + short];
    if (!answer) throw new Error('unexpected call: ' + method + ' ' + short);
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.body };
  };
  impl.calls = calls;
  return impl;
}

const DEBUG = 'GET /debug_token?input_token=' + TOKEN;
const LIST = 'GET /' + WABA + '/subscribed_apps';
const SUBSCRIBE = 'POST /' + WABA + '/subscribed_apps';
const NUMBERS = 'GET /' + WABA + '/phone_numbers';
const DETAIL = 'GET ' + '/' + PID + '?fields=display_phone_number,verified_name,quality_rating,platform_type,status';

// Meta's own 1P app is always in the list, so "the list is not empty" means
// nothing. His app is the one that has to be there.
const metaApp = { whatsapp_business_api_data: { id: META_APP, name: 'WA DEVX Webhook Events 1P App', category: 'أعمال' } };
const hisApp = { whatsapp_business_api_data: { id: HIS_APP, name: 'Bot Studio', category: 'أعمال' } };
const numbersRoute = { status: 200, body: { data: [{ id: PID, display_phone_number: '+1 555 639-9662', verified_name: 'Bot Studio' }] } };
const detailRoute = {
  status: 200,
  body: {
    display_phone_number: '+1 555 639-9662', verified_name: 'Bot Studio',
    quality_rating: 'GREEN', platform_type: 'CLOUD_API', status: 'CONNECTED',
  },
};
const whoRoute = { status: 200, body: { data: { app_id: HIS_APP, type: 'SYSTEM_USER', is_valid: true } } };

test('his app already in the list is left alone, even though the list has Meta\'s app too', async () => {
  const fetchImpl = metaFetch({
    [DEBUG]: whoRoute,
    [LIST]: { status: 200, body: { data: [metaApp, hisApp] } },
    [NUMBERS]: numbersRoute,
    [DETAIL]: detailRoute,
  });
  const out = await diag.metaCheck(row, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.how, 'already');
  assert.equal(out.subscribed, true);
  assert.equal(out.appId, HIS_APP);
  assert.equal(out.hisApp.name, 'Bot Studio');
  assert.deepEqual(out.steps.map((step) => step.key), ['subscribed', 'phone_numbers', 'phone']);
  assert.ok(!fetchImpl.calls.some((call) => call.startsWith('POST')), 'no POST when his app is already there');
});

test('a non-empty list without his app still gets a real POST, and the refreshed list shows it', async () => {
  const fetchImpl = metaFetch({
    [DEBUG]: whoRoute,
    [LIST]: { status: 200, body: { data: [metaApp] } },
    [SUBSCRIBE]: { status: 200, body: { success: true } },
    [NUMBERS]: numbersRoute,
    [DETAIL]: detailRoute,
  });
  // the list grows after the POST: the mock answers the second GET differently
  const plain = fetchImpl;
  let listCalls = 0;
  const fetch2 = async (url, init) => {
    if (String(url).endsWith('/subscribed_apps') && (!init || !init.method || init.method === 'GET')) {
      listCalls += 1;
      const body = listCalls === 1 ? { data: [metaApp] } : { data: [metaApp, hisApp] };
      plain.calls.push('GET /' + WABA + '/subscribed_apps');
      return { ok: true, status: 200, json: async () => body };
    }
    return plain(url, init);
  };

  const out = await diag.metaCheck(row, { fetchImpl: fetch2 });
  assert.equal(out.how, 'subscribed');
  assert.equal(out.subscribed, true);
  assert.equal(out.hisApp.id, HIS_APP);
  assert.equal(out.before.length, 1);
  assert.equal(out.after.length, 2);
  assert.ok(plain.calls.includes('POST /' + WABA + '/subscribed_apps'));
  assert.deepEqual(out.steps.map((step) => step.key), ['subscribed', 'subscribe', 'phone_numbers', 'phone']);
  assert.ok(out.steps[1].data2, 'the refreshed list is kept with the subscribe step');
});

test('when Meta will not name the app, the entry that appears after the POST is his', async () => {
  const fetchImpl = metaFetch({
    [DEBUG]: { status: 400, body: { error: { message: 'Invalid token for debug', code: 100 } } },
    [LIST]: { status: 200, body: { data: [metaApp] } },
    [SUBSCRIBE]: { status: 200, body: { success: true } },
    [NUMBERS]: numbersRoute,
    [DETAIL]: detailRoute,
  });
  let listCalls = 0;
  const plain = fetchImpl;
  const fetch2 = async (url, init) => {
    if (String(url).endsWith('/subscribed_apps') && (!init || !init.method || init.method === 'GET')) {
      listCalls += 1;
      plain.calls.push('GET /' + WABA + '/subscribed_apps');
      return { ok: true, status: 200, json: async () => (listCalls === 1 ? { data: [metaApp] } : { data: [metaApp, hisApp] }) };
    }
    return plain(url, init);
  };
  const out = await diag.metaCheck(row, { fetchImpl: fetch2 });
  assert.equal(out.appId, HIS_APP, 'the app that appeared is his');
  assert.equal(out.how, 'subscribed');
  assert.equal(out.subscribed, true);
  assert.equal(out.hisApp.name, 'Bot Studio');
});

test('a subscribe that changes nothing is reported as such, not as a success', async () => {
  const fetchImpl = metaFetch({
    [DEBUG]: { status: 400, body: { error: { message: 'Invalid token for debug', code: 100 } } },
    [LIST]: { status: 200, body: { data: [metaApp] } },
    [SUBSCRIBE]: { status: 200, body: { success: true } },
    [NUMBERS]: numbersRoute,
    [DETAIL]: detailRoute,
  });
  const out = await diag.metaCheck(row, { fetchImpl });
  assert.equal(out.how, 'unknown');
  assert.equal(out.subscribed, null);
  assert.equal(out.appId, '');
});

test('a rejected token stops the check with Meta\'s own code, and no POST follows', async () => {
  const fetchImpl = metaFetch({
    [DEBUG]: { status: 400, body: { error: { message: 'bad debug', code: 100 } } },
    [LIST]: {
      status: 401,
      body: { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190, fbtrace_id: 'A1b2' } },
    },
  });
  const out = await diag.metaCheck(row, { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.stopped, 'subscribed');
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].http, 401);
  assert.equal(out.steps[0].error.code, 190);
  assert.ok(!fetchImpl.calls.some((call) => call.startsWith('POST')), 'never subscribe with a dead token');
});

test('without a saved token the check says so instead of calling Meta', async () => {
  const fetchImpl = metaFetch({});
  const out = await diag.metaCheck({ phone_number_id: PID, waba_id: WABA }, { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.steps.length, 0);
  assert.match(out.note, /توكن/);
  assert.equal(fetchImpl.calls.length, 0);
});

test('the record keeps every step and never the token', async () => {
  const { db, id } = fixture();
  const fetchImpl = metaFetch({
    [DEBUG]: whoRoute,
    [LIST]: { status: 200, body: { data: [metaApp] } },
    [SUBSCRIBE]: { status: 200, body: { success: true } },
    [NUMBERS]: numbersRoute,
    [DETAIL]: detailRoute,
  });
  const out = await diag.metaCheck(row, { fetchImpl });
  const detail = diag.recordMeta(db, id, out);
  assert.match(detail, /فحص ميتا/);
  assert.match(detail, /(سجّلناه|القائمة)/);

  const entry = diag.lastMeta(db, id);
  assert.equal(entry.action, 'meta_check');
  assert.equal(entry.http_status, 200);
  assert.ok(entry.raw.includes('subscribed_apps'));
  assert.ok(!entry.raw.includes(TOKEN), 'the token must never be written to the record');
});

test('a failed check records the HTTP status and the Meta error code', async () => {
  const { db, id } = fixture();
  const fetchImpl = metaFetch({
    [DEBUG]: { status: 400, body: { error: { message: 'bad debug', code: 100 } } },
    [LIST]: { status: 400, body: { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } } },
  });
  const out = await diag.metaCheck(row, { fetchImpl });
  diag.recordMeta(db, id, out);
  const entry = diag.lastMeta(db, id);
  assert.equal(entry.http_status, 400);
  assert.equal(entry.error_code, 190);
  assert.match(entry.detail, /وقف عند/);
  assert.match(entry.detail, /الاشتراك في حساب واتساب/);
});

test('a token Meta echoes back in an error body never reaches the screen or the record', async () => {
  const { db, id } = fixture();
  const fetchImpl = metaFetch({
    [DEBUG]: { status: 400, body: { error: { message: 'bad debug', code: 100 } } },
    [LIST]: {
      status: 401,
      body: { error: { message: 'Malformed access token ' + TOKEN, type: 'OAuthException', code: 190 } },
    },
  });
  const out = await diag.metaCheck(row, { fetchImpl });
  assert.ok(!JSON.stringify(out.steps[0].data).includes(TOKEN), 'the raw body is scrubbed before it is kept');
  assert.match(JSON.stringify(out.steps[0].data), /••••/);

  diag.recordMeta(db, id, out);
  const entry = diag.lastMeta(db, id);
  assert.ok(!entry.raw.includes(TOKEN), 'nor written to the record');
});

test('the inbound line reads the newest hit, and names a number no clinic owns', () => {
  const { db, id } = fixture();
  assert.equal(diag.lastHit(db, id), null);

  diag.recordHit(db, { businessId: id, phoneNumberId: PID, from: '966501234567', name: 'محمد', body: 'السلام عليكم', outcome: 'received' });
  const hit = diag.lastHit(db, id);
  assert.equal(hit.from_handle, '966501234567');
  assert.equal(hit.outcome, 'received');

  diag.recordHit(db, { businessId: null, phoneNumberId: '999', from: '201000000000', outcome: 'unknown_number' });
  assert.equal(diag.lastOrphanHit(db).phone_number_id, '999');
  assert.equal(diag.lastHitAny(db).outcome, 'unknown_number');
  assert.equal(diag.lastHit(db, id).outcome, 'received', 'the clinic line keeps its own hit');
});

/* -------- the route: every POST is written down, whatever we decide -------- */

const DB = path.join(os.tmpdir(), 'botstudio-meta-check-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

function webhookPayload(phoneNumberId, from, text) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: WABA,
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15556399662', phone_number_id: phoneNumberId },
          contacts: [{ profile: { name: 'محمد' }, wa_id: from }],
          messages: [{ from, id: 'wamid.TEST.IN', timestamp: '1', type: 'text', text: { body: text } }],
        },
      }],
    }],
  };
}

async function withServer(fn) {
  const { getDb } = require('../src/store');
  const db = getDb();
  const found = db.prepare('SELECT id FROM businesses WHERE serial = ?').get('BS-100001');
  const businessId = found ? found.id : db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('عيادة الابتسامة', 'bs-1', 'الرياض', '0112345678', '0112345678', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة').lastInsertRowid;
  db.prepare(
    `INSERT INTO channels (business_id, kind, phone_number_id, waba_id, app_secret_enc)
     VALUES (?, 'whatsapp', ?, ?, ?)
     ON CONFLICT(business_id, kind) DO UPDATE SET
       phone_number_id = excluded.phone_number_id, waba_id = excluded.waba_id,
       app_secret_enc = excluded.app_secret_enc`
  ).run(businessId, PID, WABA, secrets.encrypt('app-secret-for-tests'));
  db.prepare('DELETE FROM webhook_hits').run();

  // The brain is not what this test is about: the route only has to record the
  // hit and answer. Stubbing it keeps the test off the network.
  const whatsapp = require('../src/lib/whatsapp');
  const original = whatsapp.handleInbound;
  whatsapp.handleInbound = async () => ({ messages: 1, handled: [{ ok: true, replies: [] }] });

  const app = express();
  app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use('/webhook/whatsapp', require('../src/routes/webhook'));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/webhook/whatsapp';

  try {
    await fn({ db, businessId, base });
  } finally {
    whatsapp.handleInbound = original;
    await new Promise((resolve) => server.close(resolve));
  }
}

test('a POST for a known number answers 200 and shows up as the last inbound', async () => {
  await withServer(async ({ db, businessId, base }) => {
    const body = JSON.stringify(webhookPayload(PID, '966501234567', 'السلام عليكم'));
    const signature = 'sha256=' + nodeCrypto.createHmac('sha256', 'app-secret-for-tests').update(body).digest('hex');
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body,
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.received, true);
    assert.equal(payload.handled, 1);

    const hit = diag.lastHit(db, businessId);
    assert.equal(hit.outcome, 'received');
    assert.equal(hit.from_handle, '966501234567');
    assert.equal(hit.phone_number_id, PID);
    assert.match(hit.body, /السلام عليكم/);
  });
});

test('a POST for a number no clinic owns still leaves a hit, marked as unknown', async () => {
  await withServer(async ({ db, base }) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(webhookPayload('999000111', '201000000000', 'مرحبا')),
    });
    assert.equal(res.status, 404);
    const hit = diag.lastOrphanHit(db);
    assert.equal(hit.outcome, 'unknown_number');
    assert.equal(hit.phone_number_id, '999000111');
  });
});

test('a POST with a bad signature is recorded as rejected', async () => {
  await withServer(async ({ db, businessId, base }) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' },
      body: JSON.stringify(webhookPayload(PID, '966501234567', 'السلام عليكم')),
    });
    assert.equal(res.status, 403);
    assert.equal(diag.lastHit(db, businessId).outcome, 'bad_signature');
  });
});

test('Meta\'s empty test ping answers 200 instead of 404', async () => {
  await withServer(async ({ db, base }) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }),
    });
    assert.equal(res.status, 200);
    assert.equal(diag.lastOrphanHit(db).outcome, 'empty');
  });
});
