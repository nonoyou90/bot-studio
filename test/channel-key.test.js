'use strict';
// The channel token's key, and the two failures that used to look identical:
// a row written under an older key (heals itself), and a row that cannot be
// read at all (says so, instead of pretending the channel is not connected).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const chan = require('../src/lib/crypto');
const whatsapp = require('../src/lib/whatsapp');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة المفتاح', 'key', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-KEY-1')`
  ).run().lastInsertRowid;
  return { db, biz };
}

test('التوكن ينحفظ بالمفتاح الجديد، وما يتأثر بتغيير سر الجلسة', () => {
  const { db, biz } = clinic();
  channels.save(db, biz, 'whatsapp', { access_token: 'EAAG-live-token', phone_number_id: 'PN-1', status: 'connected' });
  const row = channels.get(db, biz, 'whatsapp');
  assert.equal(row.token, 'EAAG-live-token');
  assert.equal(row.tokenUnreadable, false);
  // Rotating the session secret is routine and must not touch the channel key.
  process.env.SESSION_SECRET = 'rotated-' + Date.now();
  const after = channels.get(db, biz, 'whatsapp');
  assert.equal(after.token, 'EAAG-live-token', 'the token survived a session-secret change');
  delete process.env.SESSION_SECRET;
});

test('صف محفوظ بالمفتاح القديم ينقرأ ويتحفظ من جديد بدل ما يطلب التوكن مرة ثانية', () => {
  const { db, biz } = clinic();
  // A row exactly as the old code wrote it: encrypted with the session secret.
  const legacy = (() => {
    const secret = process.env.CHANNEL_KEY || process.env.SESSION_SECRET || 'bot-studio-dev-secret';
    const k = crypto.createHash('sha256').update('bot-studio-channel:' + secret).digest();
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', k, iv);
    const body = Buffer.concat([c.update('EAAG-old-token', 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), body.toString('base64')].join(':');
  })();
  db.prepare("INSERT INTO channels (business_id, kind, status, phone_number_id, token_enc) VALUES (?, 'whatsapp', 'connected', 'PN-OLD', ?)").run(biz, legacy);
  const row = channels.get(db, biz, 'whatsapp');
  assert.equal(row.token, 'EAAG-old-token', 'the old row still opens');
  assert.equal(row.tokenUnreadable, false);
  const stored = db.prepare("SELECT token_enc FROM channels WHERE business_id = ? AND kind = 'whatsapp'").get(biz).token_enc;
  assert.notEqual(stored, legacy, 'the row was rewritten with the current key');
  assert.equal(chan.decrypt(stored), 'EAAG-old-token');
});

test('توكن ما ينقرأ يقول إنه ما ينقرأ، وما يقول إن القناة مو مربوطة', async () => {
  const { db, biz } = clinic();
  db.prepare("INSERT INTO channels (business_id, kind, status, phone_number_id, token_enc) VALUES (?, 'whatsapp', 'connected', 'PN-2', 'v1:aaaa:bbbb:cccc')").run(biz);
  const row = channels.get(db, biz, 'whatsapp');
  assert.equal(row.tokenUnreadable, true);
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'مرحبا');
  assert.equal(out.ok, false);
  assert.equal(out.error, 'token_unreadable');
});

test('الرسالة تطلع فعلًا بعد ما يتغير سر الجلسة — التوكن المحفوظ يوصل للمزوّد', async () => {
  // The failure the clinic would have seen: a token saved before a secret
  // rotation, and a send that quietly does nothing. This drives the real send
  // path with a stubbed network and reads the header it produced.
  const before = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'first-secret';
  const { db, biz } = clinic();
  channels.save(db, biz, 'whatsapp', { access_token: 'EAAG-survives', phone_number_id: 'PN-77', status: 'connected' });
  process.env.SESSION_SECRET = 'rotated-secret';

  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), auth: (init.headers && (init.headers.Authorization || init.headers.authorization)) || '', body: init.body });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.TEST' }] }), text: async () => '{}' };
  };
  const out = await whatsapp.sendToCustomer(db, biz, '966501234567', 'تذكير بموعدك', { fetchImpl });
  if (before == null) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = before;
  assert.equal(out.ok, true, 'الرسالة انرسلت: ' + JSON.stringify(out));
  assert.equal(seen.length, 1, 'طلب واحد للمزوّد');
  assert.match(seen[0].auth, /EAAG-survives/, 'التوكن المحفوظ هو اللي انرسل');
  assert.match(String(seen[0].url), /PN-77\/messages/);
});
