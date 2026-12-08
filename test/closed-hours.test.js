'use strict';
// The clock is pinned to 21:30 on Wednesday 9 December in Riyadh. This file is
// about a clinic that has shut, so the pinned hour is after closing time and the
// clinic's day ends at 21:00: the test no longer depends on when the suite runs.
process.env.BOT_CLOCK = '2026-12-09T21:30:00+03:00';
const NOW = 'الساعة 9:30 م الأربعاء 9 ديسمبر';
// The clinic is shut right now.
//
// Two things a patient needs, in this order: that the clinic is closed, and that
// they can still book. The closed line comes first and is said once, the booking
// carries on, and asking for today moves to the next open day instead of
// queueing the patient for a slot that cannot exist.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');
const { nowParts } = require('../src/lib/time');

// The clinic's day: 09:00 to 21:00, and the pinned clock is 21:30.
const CLOSED_WINDOW = ['09:00', '21:00'];

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة مقفلة', 'closed', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-950001', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '21:00');
  const [from, to] = CLOSED_WINDOW;
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, from, to);
  const session = whatsapp.sessionForPhone(db, biz, '966551234567', 'منى');
  return { db, biz, session };
}

function turn(db, sessionId, text) {
  const result = bot.handleMessage(db, sessionId, text);
  return { replies: result.replies || [], text: (result.replies || []).join('\n') };
}

test('مقفولين: السطر الأول، مرة واحدة، والحجز يكمل', () => {
  const { db, session } = clinic();
  const asked = turn(db, session.id, 'أبغى موعد تنظيف');
  assert.match(asked.replies[0], /مقفول|مقفلة/,  'سطر الإغلاق مش أول رد (' + NOW + '): ' + asked.text);
  assert.equal(asked.replies.filter((line) => /مقفول|مقفلة/.test(line)).length, 1, 'سطر الإغلاق اتكرر');
  assert.match(asked.text, /أي يوم يناسبك/, 'الحجز ما كمل بعد سطر الإغلاق: ' + asked.text);
});

test('مقفولين وطلب «اليوم»: يقول مقفلة، ويوري أقرب يوم فاتح، مش قائمة انتظار', () => {
  const { db, session } = clinic();
  turn(db, session.id, 'أبغى موعد تنظيف');
  const today = turn(db, session.id, 'اليوم');
  assert.match(today.text, /مقفول|مقفلة/, 'ما قال إن العيادة مقفلة (' + NOW + '): ' + today.text);
  assert.doesNotMatch(today.text, /قائمة الانتظار/, 'حوّلها لقائمة الانتظار بدل أقرب يوم: ' + today.text);
  assert.match(today.text, /اختر رقم الموعد|اكتب الوقت/, 'ما عرض مواعيد أقرب يوم: ' + today.text);
  const picked = turn(db, session.id, '1');
  assert.match(picked.text, /باسم مين/, 'الحجز ما كمل بعد أقرب يوم: ' + picked.text);
});

test('بعد عرض أقرب يوم، كتابة يوم تختار مواعيده بدل ما تكرر السؤال', () => {
  const { db, session } = clinic();
  turn(db, session.id, 'أبغى موعد تنظيف');
  turn(db, session.id, 'اليوم');
  const next = turn(db, session.id, 'بكرة');
  assert.doesNotMatch(next.text, /ما فهمت/, 'اليوم اتقرأ غلط: ' + next.text);
  assert.match(next.text, /اختر رقم الموعد|ما فيه مواعيد/, 'ما تعامل مع اليوم: ' + next.text);
});

test('يوم إجازة في نص الحجز: يقول إن العيادة إجازة ويقترح أقرب يوم فاتح', () => {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة الجمعة', 'fri', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-950002', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) {
    if (weekday === 5) { bizHours.run(biz, weekday, 0, '00:00', '00:00'); continue; } // Friday: shut
    docHours.run(doc, weekday, '00:00', '23:59');
    bizHours.run(biz, weekday, 1, '00:00', '23:59');
  }
  const session = whatsapp.sessionForPhone(db, biz, '966553333333', 'منى');
  turn(db, session.id, 'أبغى أحجز تنظيف');
  turn(db, session.id, 'بكرة');
  const { text } = turn(db, session.id, 'الجمعة');
  assert.match(text, /إجازة، ما فيه دوام/, 'ما قالش إن اليوم إجازة: ' + text);
  assert.doesNotMatch(text, /قائمة الانتظار/, 'عرض قائمة انتظار ليوم مقفول');
  assert.match(text, /السبت/, 'ما اقترحش أقرب يوم فاتح: ' + text);
});
