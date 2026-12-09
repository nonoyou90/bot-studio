'use strict';
// A clinic fills in its knowledge base, so the bot has to answer from it.
//
// This is the bug these tests exist for: the knowledge base reached the model
// and nothing else, so a clinic running the rules engine (no key, or a key that
// is down) typed its cancellation policy, its insurance rules and its "no
// children under six" note into a screen, and the bot answered "ما عندي
// معلومة" to all of it. The rules engine now quotes one entry verbatim when the
// patient's words clearly match it, and hands off when they do not.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');

function fixture(opts) {
  const o = opts || {};
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة العتيبي', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let day = 0; day < 7; day += 1) hours.run(doctor, day, '09:00', '21:00');

  const base = db.prepare('INSERT INTO knowledge_bases (business_id, name) VALUES (?, ?)')
    .run(biz, 'سياسات العيادة').lastInsertRowid;
  if (o.link !== false) {
    db.prepare('INSERT INTO bot_knowledge (business_id, knowledge_base_id) VALUES (?, ?)').run(biz, base);
  }
  return { db, biz, base };
}

function entry(db, base, fields) {
  const f = fields || {};
  return db.prepare(
    'INSERT INTO knowledge_entries (knowledge_base_id, kind, title, body, question, answer) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(base, f.kind || 'text', f.title || null, f.body || null, f.question || null, f.answer || null).lastInsertRowid;
}

function say(db, sessionId, text) {
  const res = bot.handleMessage(db, sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return (res.replies || []).join('\n');
}

test('a policy the clinic wrote is quoted back to the patient, word for word', () => {
  const { db, biz, base } = fixture();
  const policy = 'عندنا مواقف سيارات مجانية تحت المبنى، والدخول من البوابة الخلفية.';
  entry(db, base, { title: 'المواقف', body: policy });
  const sessionId = bot.createSession(db, biz);

  const reply = say(db, sessionId, 'فيه مواقف سيارات عندكم؟');
  assert.ok(reply.includes('مواقف سيارات مجانية'), 'the clinic policy was not quoted: ' + reply);
  assert.ok(!reply.includes('ما عندي معلومة'), 'the bot said it did not know, with the answer sitting in its base');
});

test('cancelling a real appointment still starts the cancel flow, not the policy text', () => {
  const { db, biz, base } = fixture();
  entry(db, base, { title: 'سياسة الإلغاء', body: 'تقدر تلغي الموعد قبل 24 ساعة بدون أي رسوم.' });
  const sessionId = bot.createSession(db, biz);

  const reply = say(db, sessionId, 'اقدر الغي الموعد؟');
  assert.ok(reply.includes('رقم الجوال'), 'the cancel flow did not start: ' + reply);
});

test('a knowledge base the clinic did not link to the bot is not used', () => {
  const { db, biz, base } = fixture({ link: false });
  entry(db, base, { title: 'سياسة الإلغاء', body: 'تقدر تلغي الموعد قبل 24 ساعة بدون أي رسوم.' });
  const sessionId = bot.createSession(db, biz);

  const reply = say(db, sessionId, 'اقدر الغي الموعد قبل 24 ساعه؟');
  assert.ok(!reply.includes('بدون أي رسوم'), 'an unlinked base answered the patient');
});

test('two entries that match equally produce a handoff, not a guess', () => {
  const { db, biz, base } = fixture();
  entry(db, base, { title: 'إلغاء أول', body: 'الإلغاء قبل يوم كامل مجاني تمامًا.' });
  entry(db, base, { title: 'إلغاء ثاني', body: 'الإلغاء قبل يوم كامل برسوم خمسين ريال.' });
  const sessionId = bot.createSession(db, biz);

  const first = say(db, sessionId, 'سياسة الالغاء قبل يوم كامل؟');
  const second = say(db, sessionId, 'طيب سياسة الالغاء قبل يوم كامل؟');
  const both = first + '\n' + second;
  assert.ok(!both.includes('مجاني تمامًا') && !both.includes('رسوم خمسين'), 'the bot picked one of two conflicting policies: ' + both);
});

test('a price question still goes to the price, not to the knowledge base', () => {
  const { db, biz, base } = fixture();
  entry(db, base, { title: 'الأسعار', body: 'أسعارنا تبدأ من 200 ريال وتزيد حسب الحالة.' });
  const sessionId = bot.createSession(db, biz);

  const reply = say(db, sessionId, 'كم سعر تنظيف الأسنان؟');
  assert.ok(reply.includes('200'), 'the price answer did not come from the service list: ' + reply);
});

test('an empty question gets no knowledge answer at all', () => {
  const knowledge = require('../src/lib/knowledge');
  const { db, biz, base } = fixture();
  entry(db, base, { title: 'سياسة الإلغاء', body: 'تقدر تلغي قبل 24 ساعة.' });
  assert.strictEqual(knowledge.answerFor(db, biz, ''), null);
  assert.strictEqual(knowledge.answerFor(db, biz, '؟؟؟'), null);
});
