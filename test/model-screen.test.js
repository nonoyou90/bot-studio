'use strict';
// Which mind answers the patient, per clinic.
//
// Three rules are worth a test here. A clinic's key must never sit in the
// database in a form that can be read back, the choice must actually reach the
// message path, and a model that fails must leave a time on the screen instead
// of an API error. The last one is what a clinic acts on: "the bot answered by
// the rules since 12:40" is a fact, "llm_http_401" is not.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-model-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.BS_SECRET_KEY = 'test-secret-for-the-model-screen';

const { open } = require('../src/db');
const app = require('../server');
const model = require('../src/lib/model');
const secrets = require('../src/lib/secrets');
const ai = require('../src/lib/ai');

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, timezone, currency, serial, bot_name, bot_enabled)
     VALUES ('عيادة الموديل', 'model', 'Asia/Riyadh', 'SAR', 'BS-900001', 'سارة', 1)`
  ).run().lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)').run(biz, 'تنظيف', 200, 30);
  const sessionId = 'cs_model_' + Math.random().toString(36).slice(2, 8);
  db.prepare('INSERT INTO chat_sessions (id, business_id, state) VALUES (?, ?, ?)').run(sessionId, biz, '{}');
  return { db, biz, sessionId };
}

test('a clinic with no choice gets the platform model', () => {
  const { db, biz } = fixture();
  const st = model.state(db, biz);
  assert.equal(st.mode, 'platform');
  assert.equal(st.hasKey, false);
});

test('the clinic key is stored encrypted and never in clear', () => {
  const { db, biz } = fixture();
  const key = 'sk-clinic-secret-9f3a';
  const result = model.save(db, biz, { mode: 'own', provider: 'openai', api_key: key });
  assert.equal(result.ok, true);

  const row = db.prepare('SELECT * FROM bot_models WHERE business_id = ?').get(biz);
  assert.ok(row.key_cipher, 'no cipher was stored');
  assert.ok(!row.key_cipher.includes(key), 'the key was stored in clear');
  assert.equal(row.key_last4, '9f3a');
  assert.equal(secrets.decrypt(row.key_cipher), key);
});

test('choosing the clinic key actually changes who answers', () => {
  const { db, biz } = fixture();
  model.save(db, biz, { mode: 'own', provider: 'gemini', model: 'gemini-2.5-flash', api_key: 'AIza-test-1234' });
  const provider = model.providerFor(db, { id: biz });
  assert.ok(provider, 'the clinic key did not become a provider');
  assert.equal(provider.name, 'gemini');
  assert.equal(provider.model, 'gemini-2.5-flash');
});

test('choosing the rules turns the model off', () => {
  const { db, biz } = fixture();
  model.save(db, biz, { mode: 'rules' });
  assert.equal(model.providerFor(db, { id: biz }), null);
});

test('the clinic key mode without a key is refused, and nothing is stored', () => {
  const { db, biz } = fixture();
  const result = model.save(db, biz, { mode: 'own' });
  assert.equal(result.ok, false);
  assert.equal(model.state(db, biz).mode, 'platform');
});

test('an unknown choice is refused instead of silently stored', () => {
  const { db, biz } = fixture();
  const result = model.save(db, biz, { mode: 'magic' });
  assert.equal(result.ok, false);
  assert.equal(model.state(db, biz).mode, 'platform');
});

test('a new key clears the old verdict, because a new key is unproven', () => {
  const { db, biz } = fixture();
  model.save(db, biz, { mode: 'own', provider: 'openai', api_key: 'sk-first-0001' });
  db.prepare("UPDATE bot_models SET check_status = 'ok', check_at = datetime('now') WHERE business_id = ?").run(biz);
  model.save(db, biz, { provider: 'openai', api_key: 'sk-second-0002' });
  const st = model.state(db, biz);
  assert.equal(st.checkStatus, null);
  assert.equal(st.last4, '0002');
});

test('a failing model leaves a time on the screen and still answers', async () => {
  const { db, biz, sessionId } = fixture();
  model.save(db, biz, { mode: 'platform' });
  const broken = { name: 'openai', model: 'gpt-4o-mini', chat: async () => { throw new Error('llm_http_401: bad key'); } };

  const out = await ai.handleMessageWithAI(db, sessionId, 'السلام عليكم', { provider: broken });
  assert.equal(out.engine, 'rules');
  assert.equal(out.fallback, true);
  assert.ok(out.replies.length, 'the patient was left without a reply');
  assert.ok(model.state(db, biz).fallbackAt, 'the fallback was not recorded');
});

test('the model screen shows the state and never the key', async () => {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, timezone, currency, serial, phone, bot_name, bot_enabled)
     VALUES ('عيادة الموديل', 'modelscreen', 'Asia/Riyadh', 'SAR', 'BS-900002', '0119999999', 'سارة', 1)`
  ).run().lastInsertRowid;
  const key = 'sk-screen-secret-4b7c';
  model.save(db, biz, { mode: 'own', provider: 'openai', api_key: key });
  db.prepare("UPDATE bot_models SET check_status = 'bad', check_note = 'llm_http_401: invalid', check_at = datetime('now') WHERE business_id = ?").run(biz);

  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = server.address().port;
  try {
    const form = 'serial=BS-900002&phone=0119999999';
    const login = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
      body: form,
    });
    const cookie = (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
    const page = await request(port, '/bot?tab=model', { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    assert.ok(page.body.includes('مين يرد على المرضى'), 'the model screen did not render');
    assert.ok(!page.body.includes(key), 'the key was printed into the page');
    assert.ok(page.body.includes('4b7c'), 'the last four characters were not shown');
    assert.ok(page.body.includes('مفتاح العيادة متوقف'), 'the banner did not say the key is down');
    assert.ok(page.body.includes('401'), 'the provider status code did not reach the screen');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

function request(port, urlPath, options) {
  const opts = Object.assign({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: {} }, options || {});
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
