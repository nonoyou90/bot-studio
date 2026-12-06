'use strict';
// The callback URL treadmill. Meta's app-level /{app-id}/subscriptions edge does
// not accept WhatsApp ("WhatsApp webhooks must be configured using the App
// Dashboard"), so the platform uses the supported override on the WABA's
// subscribed_apps edge instead. These tests pin the request shape, the refusal
// of a non-public URL, and Meta's error codes reaching the screen.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const hooks = require('../src/lib/meta-hooks');

const WABA = '1138385839079207';
const TOKEN = 'EAAG-hook-test-token';
const BASE = 'https://were-reality-answers-microwave.trycloudflare.com';

function clinic(db) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'bs-1', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة')`
  ).run().lastInsertRowid;
  return id;
}

function connect(db, businessId, extra) {
  return channels.save(db, businessId, 'whatsapp', Object.assign({
    phone_number_id: '1443554542181183',
    waba_id: WABA,
    verify_token: 'botstudio123',
    access_token: TOKEN,
  }, extra || {}));
}

function stub(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body,
      text: async () => (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)),
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('the override goes to the WABA subscribed_apps edge with the callback and the verify token', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = connect(db, biz);
  const fetchImpl = stub({ status: 200, body: { success: true } });

  const out = await hooks.override(row, BASE, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.callback, BASE + '/webhook/whatsapp');
  assert.equal(fetchImpl.calls.length, 1);
  const call = fetchImpl.calls[0];
  assert.match(call.url, new RegExp('/' + WABA + '/subscribed_apps$'));
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, 'Bearer ' + TOKEN);
  const body = JSON.parse(call.init.body);
  assert.equal(body.override_callback_uri, BASE + '/webhook/whatsapp');
  assert.equal(body.verify_token, 'botstudio123');
  assert.deepEqual(Object.keys(body).sort(), ['override_callback_uri', 'verify_token']);
});

test('a localhost or plain-http address never reaches Meta', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = connect(db, biz);
  const fetchImpl = stub({ status: 200, body: { success: true } });

  for (const bad of ['http://localhost:3000', 'http://127.0.0.1:3000', 'https://localhost:3000', 'https://192.168.1.20:3000', 'https://10.0.0.4']) {
    const out = await hooks.override(row, bad, { fetchImpl });
    assert.equal(out.ok, false, bad + ' must be refused');
    assert.equal(out.reason, 'not_public_https');
  }
  assert.equal(fetchImpl.calls.length, 0, 'nothing left the platform');
});

test('without a WABA or a verify token the override says which piece is missing', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const noWaba = connect(db, biz, { waba_id: '' });
  const fetchImpl = stub({ status: 200, body: { success: true } });
  const first = await hooks.override(noWaba, BASE, { fetchImpl });
  assert.equal(first.reason, 'no_waba');
  assert.equal(fetchImpl.calls.length, 0);

  // A blank field keeps the saved value, so the missing-token case needs a clinic
  // that never saved one.
  const other = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة النور', 'noor', 'جدة', '0122345678', '966502222222', 'Asia/Riyadh', 'SAR', 'BS-100002', 'نورة')`
  ).run().lastInsertRowid;
  const noToken = connect(db, other, { verify_token: '', phone_number_id: 'PN-2' });
  const second = await hooks.override(noToken, BASE, { fetchImpl });
  assert.equal(second.reason, 'no_verify_token');
  assert.equal(fetchImpl.calls.length, 0);
});

test('Meta refusing the callback surfaces its code and text, not a silent pass', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = connect(db, biz);
  const fetchImpl = stub({
    status: 400,
    body: { error: { message: 'Invalid parameter', type: 'OAuthException', code: 2200, fbtrace_id: 'Ab1' } },
  });

  const out = await hooks.override(row, BASE, { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.http, 400);
  assert.equal(out.code, 2200);
  assert.match(out.label, /ما تحقق/);
  assert.match(hooks.describe(out), /2200/);
  assert.match(hooks.describe(out), /Invalid parameter/);
});

test('a permission error names whatsapp_business_management', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = connect(db, biz);
  const fetchImpl = stub({
    status: 403,
    body: { error: { message: '(#200) Requires whatsapp_business_management permission', type: 'OAuthException', code: 200 } },
  });
  const out = await hooks.override(row, BASE, { fetchImpl });
  assert.equal(out.code, 200);
  assert.match(out.label, /whatsapp_business_management/);
});

test('the public check does what Meta does: GET the callback and require the challenge back', async () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const row = connect(db, biz);
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    return { ok: true, status: 200, text: async () => parsed.searchParams.get('hub.challenge') };
  };
  const out = await hooks.selfCheck(BASE, row.verify_token, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.echoed, true);
  assert.equal(out.http, 200);
  assert.equal(out.callback, BASE + '/webhook/whatsapp');
});

test('a dead tunnel page is a failure, not a pass', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => '<html>error 1033: tunnel not found</html>' });
  const out = await hooks.selfCheck(BASE, 'botstudio123', { fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.echoed, false);
  assert.match(out.error, /challenge/);
});

test('an unreachable address is reported as unreachable', async () => {
  const fetchImpl = async () => { throw new Error('getaddrinfo ENOTFOUND'); };
  const out = await hooks.selfCheck(BASE, 'botstudio123', { fetchImpl });
  assert.equal(out.ok, false);
  assert.match(out.error, /تعذر الوصول/);
});

test('the record keeps the answer and never the token', () => {
  const db = open(':memory:');
  const biz = clinic(db);
  const entry = hooks.record(db, biz, 'hook_override', {
    ok: false, http: 400, code: 2200, label: 'subscription validation failed',
    error: 'Invalid parameter', callback: BASE + '/webhook/whatsapp',
    data: { error: { message: 'Invalid parameter', code: 2200 } },
  });
  assert.match(entry, /تسجيل رابط الويب هوك/);
  assert.match(entry, /2200/);
  const row = hooks.last(db, biz, 'hook_override');
  assert.equal(row.http_status, 400);
  assert.equal(row.error_code, 2200);
  assert.ok(!String(row.raw).includes(TOKEN), 'the token is never written');
});

test('only a saved public HTTPS base is registered on boot', () => {
  const db = open(':memory:');
  const biz = clinic(db);
  connect(db, biz);
  assert.equal(hooks.bootCandidates(db).length, 0, 'nothing saved yet');

  channels.setPublicBase(db, biz, 'whatsapp', BASE + '/');
  const rows = hooks.bootCandidates(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].public_base, BASE, 'trailing slash trimmed');

  channels.setPublicBase(db, biz, 'whatsapp', 'http://localhost:3000');
  assert.equal(hooks.bootCandidates(db).length, 0, 'localhost is never registered');
});

test('the base is detected from the forwarded headers a tunnel sends', () => {
  const req = {
    protocol: 'http',
    get(name) {
      if (name === 'x-forwarded-proto') return 'https';
      if (name === 'x-forwarded-host') return 'were-reality-answers-microwave.trycloudflare.com';
      if (name === 'host') return '127.0.0.1:3000';
      return '';
    },
  };
  assert.equal(hooks.detectedBase(req), BASE);
  assert.equal(hooks.callbackOf(hooks.detectedBase(req)), BASE + '/webhook/whatsapp');
});
