'use strict';
// The floor under every screen, checked through the real server rather than the
// helper: a cross-origin POST is refused, the session cookie carries its flags
// over plain http, and the public webhook cannot be hammered for free.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-csrf-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

const SERIAL = 'BS-680001';
const PHONE = '0110000033';

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الأمان', 'csrf', 'الرياض', 'شارع', ?, '966110000033', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(PHONE, SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', ?, 'owner')")
    .run(biz, PHONE);
  return { db, biz };
}

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function post(port, urlPath, body, headers) {
  const payload = body || '';
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: urlPath, method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(payload),
      }, headers || {}),
    }, (res) => {
      let out = '';
      res.on('data', (c) => { out += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('a state-changing POST from another origin is refused, and the same origin is not', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const form = 'serial=' + encodeURIComponent(SERIAL) + '&phone=' + encodeURIComponent(PHONE);

  const forged = await post(port, '/inbox/login', form, { Origin: 'https://evil.example' });
  assert.equal(forged.status, 403, 'a form posted from another site is refused');
  assert.match(forged.body, /cross-origin/);
  assert.ok(!/connect\.sid/.test(String(forged.headers['set-cookie'] || '')), 'and it hands out no session');

  const foreignReferer = await post(port, '/inbox/login', form, { Referer: 'https://evil.example/x' });
  assert.equal(foreignReferer.status, 403, 'a request whose referer is another host is refused too');

  const ours = await post(port, '/inbox/login', form, { Origin: 'http://127.0.0.1:' + port });
  assert.notEqual(ours.status, 403, 'our own page may post the form');
});

test('the session cookie is httpOnly and sameSite on plain http, and not marked secure there', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const res = await post(port, '/inbox/login',
    'serial=' + encodeURIComponent(SERIAL) + '&phone=' + encodeURIComponent(PHONE),
    { Origin: 'http://127.0.0.1:' + port });
  const cookie = (res.headers['set-cookie'] || []).join(' | ');
  assert.ok(/connect\.sid=/.test(cookie), 'a session was created');
  assert.match(cookie, /HttpOnly/i, 'no script can read it');
  assert.match(cookie, /SameSite=Lax/i, 'another site cannot ride it');
  assert.ok(!/;\s*Secure/i.test(cookie), 'and it still works on the local http demo');
});

test('the public webhook is rate limited before it does any work', async (t) => {
  const { db } = seed();
  // A channel with a saved secret: unsigned posts are refused, which is what the
  // burst below should be hitting until the ceiling stops it.
  const biz = db.prepare('SELECT id FROM businesses ORDER BY id LIMIT 1').get().id;
  require('../src/lib/channels').save(db, biz, 'whatsapp', {
    phone_number_id: '1443554542181183', waba_id: '1138385839079207',
    verify_token: 'botstudio123', access_token: 'EAAG-live-shaped-token',
    app_secret: 'appsecret-test-value',
  });
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  // A real Meta-shaped message for the saved number, so the route reaches the
  // signature check instead of ignoring a body it cannot place.
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: '1138385839079207', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '1443554542181183' },
      messages: [{ from: '966500000001', id: 'wamid.T1', timestamp: '1', type: 'text', text: { body: 'مرحبا' } }],
    } }] }],
  });
  const first = await post(port, '/webhook/whatsapp', payload, { 'Content-Type': 'application/json' });
  assert.equal(first.status, 403, 'an unsigned post is refused');
  assert.equal(JSON.parse(first.body).error, 'missing_signature');

  let last = null;
  for (let i = 0; i < 305; i += 1) {
    last = await post(port, '/webhook/whatsapp', payload, { 'Content-Type': 'application/json' });
    if (last.status === 429) break;
  }
  assert.equal(last.status, 429, 'the flood is stopped');
  assert.ok(Number(last.headers['retry-after']) > 0, 'and it says when to come back');
});
