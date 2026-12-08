'use strict';
// الرسالة الصوتية: البوت ما بيسكتش عليها.
//
// من غير مفتاح تفريغ: رد صريح + تحويل للاستقبال + الرسالة محفوظة في المحادثة
// كنوع «رسالة صوتية». وبمفتاح: الصوت بيتحمّل من ميتا، بيتفرّغ، وبيمشي على نفس
// دماغ الرسائل المكتوبة — والكلام في المحادثة بيفضل مكتوب عليه إنه كان صوتي.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

process.env.DB_PATH = path.join('/tmp', 'bot-studio-voice-' + process.pid + '-' + Date.now() + '.db');

const { open } = require('../src/db');
const whatsapp = require('../src/lib/whatsapp');
const transcribe = require('../src/lib/transcribe');
const channelCrypto = require('../src/lib/crypto');

function seed() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الصوت', 'voice', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960501', 'سارة')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'أسنان').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '17:00');
  db.prepare(
    `INSERT INTO channels (business_id, kind, status, phone_number_id, token_enc, display_phone)
     VALUES (?, 'whatsapp', 'on', 'PN-VOICE', ?, '+966 50 123 4567')`
  ).run(biz, channelCrypto.encrypt('EAAG-test-token'));
  return { db, biz, service, doctor };
}

// A voice note the way Meta posts it: type audio, a media id, no text.
function payload(phoneNumberId, id) {
  return {
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: phoneNumberId },
          contacts: [{ profile: { name: 'أم عبدالله' } }],
          messages: [{
            from: '966501234567', id, timestamp: '1790000000', type: 'audio',
            audio: { id: 'MEDIA-' + id, mime_type: 'audio/ogg; codecs=opus', voice: true },
          }],
        },
      }],
    }],
  };
}

// The fake network: a media lookup, the bytes, and one accepted send.
function net(opts) {
  const o = opts || {};
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.includes('graph.facebook.com') && u.includes('MEDIA-')) {
      return { ok: true, status: 200, json: async () => ({ url: 'https://lookaside.example/audio.ogg', mime_type: 'audio/ogg' }) };
    }
    if (u === 'https://lookaside.example/audio.ogg') {
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
    }
    if (u.includes('/messages')) {
      return { ok: true, status: 200, json: async () => ({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.OUT1' }] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { calls, fetchImpl, sent: () => calls.filter((c) => c.url.includes('/messages')) };
}

function clearKeys() {
  delete process.env.TRANSCRIBE_PROVIDER;
  delete process.env.OPENAI_API_KEY;
  delete process.env.DEEPGRAM_API_KEY;
}

test('من غير مفتاح: ما فيه أي اتصال بمزوّد تفريغ، والواجهة بتقول not_configured', async () => {
  clearKeys();
  assert.strictEqual(transcribe.config().ready, false);
  let called = 0;
  const out = await transcribe.transcribe({ buffer: Buffer.from([1, 2]) }, { fetchImpl: async () => { called += 1; } });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'not_configured');
  assert.strictEqual(called, 0, 'ما اتصلنا بأي حد');
});

test('ويبر: بياخد الملف والبحر، ويرجّع النص', async () => {
  clearKeys();
  process.env.TRANSCRIBE_PROVIDER = 'whisper';
  process.env.OPENAI_API_KEY = 'sk-test';
  let seen = null;
  const out = await transcribe.transcribe({ buffer: Buffer.from('abc'), mimeType: 'audio/ogg' }, {
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init };
      return { ok: true, status: 200, json: async () => ({ text: '  أبغى موعد بكرة الصبح ' }) };
    },
  });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.text, 'أبغى موعد بكرة الصبح', 'النص منظّف');
  assert.strictEqual(seen.url, transcribe.WHISPER);
  assert.match(seen.init.headers.Authorization, /^Bearer sk-test$/);
  clearKeys();
});

test('ديبجرام: بيرجّع النص من مكانه جوه الرد', async () => {
  clearKeys();
  process.env.DEEPGRAM_API_KEY = 'dg-test';
  const out = await transcribe.transcribe({ buffer: Buffer.from('abc'), mimeType: 'audio/ogg' }, {
    fetchImpl: async (url, init) => {
      assert.strictEqual(String(url), transcribe.DEEPGRAM);
      assert.match(init.headers.Authorization, /^Token dg-test$/);
      return {
        ok: true, status: 200,
        json: async () => ({ results: { channels: [{ alternatives: [{ transcript: 'كم سعر التنظيف؟' }] }] } }),
      };
    },
  });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.text, 'كم سعر التنظيف؟');
  clearKeys();
});

test('رسالة صوتية من غير مفتاح: رد صريح، محفوظة كصوتية، والاستقبال اتنبّه', async () => {
  clearKeys();
  const { db, biz } = seed();
  const fake = net();
  const out = await whatsapp.handleInbound(db, payload('PN-VOICE', 'wamid.IN1'), { fetchImpl: fake.fetchImpl });
  assert.strictEqual(out.handled.length, 1);
  assert.strictEqual(out.handled[0].engine, 'voice');
  assert.strictEqual(fake.sent().length, 1, 'رد واحد للمريض');
  const sentBody = JSON.parse(fake.sent()[0].init.body).text.body;
  assert.match(sentBody, /ما أقدر أسمعها/, 'بيقوّل الحقيقة');
  assert.match(sentBody, /اكتب لي/, 'وبيطلب الكتابة');

  const thread = db.prepare('SELECT * FROM chat_sessions WHERE business_id = ?').get(biz);
  const rows = db.prepare('SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(thread.id);
  assert.strictEqual(rows[0].role, 'user');
  assert.strictEqual(rows[0].body, '[رسالة صوتية]', 'الرسالة محفوظة كنوع صوتي');
  assert.ok(rows.some((r) => r.role === 'bot' && /ما أقدر أسمعها/.test(r.body)), 'الرد مسجّل في المحادثة');
  const note = db.prepare("SELECT * FROM notifications WHERE business_id = ? AND kind = 'handoff'").get(biz);
  assert.ok(note, 'الاستقبال وصله تنبيه');
  assert.match(note.title, /صوتية/);
  db.close();
});

test('رسالة صوتية بمفتاح: الصوت بيتحمّل وبيتفهم، والرد على اللي قاله', async () => {
  clearKeys();
  process.env.OPENAI_API_KEY = 'sk-test';
  const { db, biz } = seed();
  const fake = net();
  const out = await whatsapp.handleInbound(db, payload('PN-VOICE', 'wamid.IN2'), {
    fetchImpl: fake.fetchImpl,
    transcribeFetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ text: 'السلام عليكم' }) }),
  });
  assert.strictEqual(out.handled[0].engine, 'voice-text');
  assert.ok(fake.calls.some((c) => c.url.includes('MEDIA-wamid.IN2')), 'الصوت اتحمّل من ميتا');
  assert.ok(fake.sent().length >= 1, 'رد على الكلام');
  const thread = db.prepare('SELECT * FROM chat_sessions WHERE business_id = ?').get(biz);
  const first = db.prepare("SELECT body FROM chat_messages WHERE session_id = ? AND role = 'user' ORDER BY id LIMIT 1").get(thread.id);
  assert.match(first.body, /^\[رسالة صوتية\] /, 'الكلام مسجّل ومكتوب عليه إنه كان صوتي');
  assert.match(first.body, /السلام عليكم/);
  assert.ok(!db.prepare("SELECT 1 FROM notifications WHERE business_id = ? AND kind = 'handoff'").get(biz), 'محتاجش تحويل لأنه اتفهم');
  clearKeys();
  db.close();
});

test('الصوت اللي بيتحمّل غلط: ما بنخترعش كلام، بنحوّل للاستقبال', async () => {
  clearKeys();
  process.env.OPENAI_API_KEY = 'sk-test';
  const { db, biz } = seed();
  const fake = net();
  const out = await whatsapp.handleInbound(db, payload('PN-VOICE', 'wamid.IN3'), {
    fetchImpl: fake.fetchImpl,
    transcribeFetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) }),
  });
  assert.strictEqual(out.handled[0].engine, 'voice');
  const sentBody = JSON.parse(fake.sent()[0].init.body).text.body;
  assert.match(sentBody, /ما أقدر أسمعها/);
  assert.ok(db.prepare("SELECT 1 FROM notifications WHERE business_id = ? AND kind = 'handoff'").get(biz), 'الاستقبال اتنبّه');
  clearKeys();
  db.close();
});
