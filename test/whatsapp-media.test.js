'use strict';
// A patient who sends a photo instead of typing. The clinic gets insurance cards
// and prescriptions as pictures every day; a bot that answers nothing reads as a
// dead line.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const whatsapp = require('../src/lib/whatsapp');
const channels = require('../src/lib/channels');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الصور', 'media', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-940001', 'سارة')`
  ).run().lastInsertRowid;
  channels.save(db, biz, 'whatsapp', {
    access_token: 'EAAG-media', phone_number_id: 'PN-MEDIA', status: 'connected',
    // A port nothing listens on: the send fails, and the reply is still written.
    api_base: 'http://127.0.0.1:1',
  });
  return { db, biz };
}

function mediaPayload(phone, kind) {
  const payload = whatsapp.simulatePayload('PN-MEDIA', phone, 'هند', '');
  const msg = payload.entry[0].changes[0].value.messages[0];
  delete msg.text;
  msg.type = kind;
  msg[kind] = { id: 'media-1', mime_type: kind === 'image' ? 'image/jpeg' : 'application/pdf' };
  return payload;
}

test('صورة من المريض تاخذ رد، مش صمت', async () => {
  const { db, biz } = clinic();
  const out = (await whatsapp.handleInbound(db, mediaPayload('966551150001', 'image'), {})).handled[0];
  assert.equal(out.ok, true, 'الصورة ما انرد عليها: ' + JSON.stringify(out));
  assert.equal(out.engine, 'media');
  assert.match((out.replies || []).join(' '), /وصلتني صورة/);
  assert.match((out.replies || []).join(' '), /اكتب لي بالكلام/);
  const thread = db.prepare('SELECT body FROM chat_messages WHERE session_id = ? ORDER BY id').all(out.sessionId).map((r) => r.body);
  assert.ok(thread.some((b) => /وصلتني صورة/.test(b)), 'الرد مش في المحادثة');
});

test('ملف PDF ياخذ نفس الرد بكلمة مناسبة', async () => {
  const { db } = clinic();
  const out = (await whatsapp.handleInbound(db, mediaPayload('966551150002', 'document'), {})).handled[0];
  assert.match((out.replies || []).join(' '), /وصلتني ملف/);
});
