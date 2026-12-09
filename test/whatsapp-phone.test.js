'use strict';
// The phone question on WhatsApp.
//
// The thread already knows the number the message came from, so asking for it
// again makes the patient type what is written on their own screen. On WhatsApp
// the bot offers that number in one line and takes a tap; the website chat has
// no number to offer and keeps asking.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة واتساب', 'wa', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960005', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '21:00');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '21:00');
  return { db, biz };
}

function whatsappWalk(db, biz, phone, lines) {
  const session = whatsapp.sessionForPhone(db, biz, phone, 'منى');
  const turns = [];
  for (const text of lines) {
    const result = bot.handleMessage(db, session.id, text);
    turns.push(result.replies || []);
  }
  return { turns, session };
}

function webWalk(db, biz, lines) {
  const id = bot.createSession(db, biz);
  const turns = [];
  for (const text of lines) {
    const result = bot.handleMessage(db, id, text);
    turns.push(result.replies || []);
  }
  return { turns, id };
}

const TO_NAME = ['أبغى أحجز موعد تنظيف', 'بكرة', '1'];

test('على واتساب: سطر واحد يعرض رقم المحادثة بدل ما يسأله', () => {
  const { db, biz } = clinic();
  const { turns, session } = whatsappWalk(db, biz, '966551234567', TO_NAME.concat(['منى']));
  const ask = turns[turns.length - 1];
  assert.strictEqual(ask.length, 1, 'سطر واحد بس');
  assert.match(ask[0], /بسجّل على الرقم هذا، تمام؟/);
  assert.ok(!/موبايلك|جوالك/.test(ask[0]), 'ما يسألش عن الرقم وهو عنده');

  const after = bot.handleMessage(db, session.id, 'نعم').replies.join('\n');
  assert.match(after, /الجوال: 966551234567/, 'المراجعة فيها رقم واتساب');

  bot.handleMessage(db, session.id, 'نعم');
  const row = db.prepare('SELECT patient_phone FROM bookings WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(biz);
  assert.strictEqual(row.patient_phone, '966551234567');
});

test('على واتساب: «لا» ترجع للسؤال العادي وياخد الرقم اللي يكتبه', () => {
  const { db, biz } = clinic();
  const { turns, session } = whatsappWalk(db, biz, '966552345678', TO_NAME.concat(['منى']));
  assert.match(turns[turns.length - 1][0], /بسجّل على الرقم هذا/);

  const asked = bot.handleMessage(db, session.id, 'لا').replies.join('\n');
  assert.match(asked, /اكتب رقم جوالك للتأكيد/);

  const review = bot.handleMessage(db, session.id, '01000000000').replies.join('\n');
  assert.match(review, /الجوال: 01000000000/);
});

test('على الموقع: السؤال زي ما هو، لأن مفيش رقم معروف', () => {
  const { db, biz } = clinic();
  const { turns } = webWalk(db, biz, TO_NAME.concat(['منى']));
  const ask = turns[turns.length - 1].join('\n');
  assert.match(ask, /جوالك للتأكيد/);
  assert.ok(!/بسجّل على الرقم هذا/.test(ask));
});
