'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// Declining the review.
//
// A patient who says «لا» at «أحجز لك؟» almost always means the time, not the
// whole booking. The bot used to answer «تمام، اختر يوم ثاني» and then accept a
// day only, so the natural next answer (a slot number from the list they just
// saw) was read as a day and the conversation fell apart into «ما فهمت اليوم».

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');
const { formatTimeAr } = require('../src/lib/time');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة المراجعة', 'review', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-810001', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '23:59');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '23:59');
  const session = whatsapp.sessionForPhone(db, biz, '966551234567', 'منى');
  return { db, biz, session };
}

function turn(db, sessionId, text) {
  const result = bot.handleMessage(db, sessionId, text);
  return { replies: result.replies || [], text: (result.replies || []).join('\n'), state: result.state || {} };
}

function toReview(db, sessionId) {
  turn(db, sessionId, 'أبغى موعد تنظيف');
  turn(db, sessionId, 'بكرة');
  turn(db, sessionId, '1');
  turn(db, sessionId, 'منى العتيبي');
  return turn(db, sessionId, '0551234567');
}

test('«لا» في المراجعة ترجّع مواعيد نفس اليوم، واختيار رقم منها يمشي عادي', () => {
  const { db, session } = clinic();
  const review = toReview(db, session.id);
  assert.match(review.text, /أحجز لك/);

  const declined = turn(db, session.id, 'لا');
  assert.match(declined.text, /نختار وقت ثاني/, 'ما رجّع قائمة المواعيد: ' + declined.text);
  assert.match(declined.text, /اختر رقم الموعد|اكتب الوقت/, 'ما طلب اختيار وقت: ' + declined.text);
  assert.match(declined.text, /9:00 ص|10:00 ص/, 'قائمة المواعيد مش ظاهرة');
  assert.equal(declined.state.step, 'slot');

  const picked = turn(db, session.id, '2');
  assert.match(picked.text, /أراجع معك/, 'اختيار رقم من القائمة ما وصل للمراجعة: ' + picked.text);
  const confirmed = turn(db, session.id, 'نعم');
  assert.match(confirmed.text, /تم الحجز بنجاح/);
  const row = db.prepare('SELECT start_at FROM bookings ORDER BY id DESC LIMIT 1').get();
  assert.ok(confirmed.text.includes(formatTimeAr(row.start_at.slice(11, 16))), 'التأكيد ما طابق الموعد المختار');
  assert.notEqual(row.start_at.slice(11, 16), '09:00', 'الحجز اتعمل على أول موعد رغم إن المريضة اختارت غيره');
});

test('بعد «لا» لو المريضة كتبت يوم، المواعيد تتبدل لليوم الجديد مش «ما فهمت»', () => {
  const { db, session } = clinic();
  toReview(db, session.id);
  turn(db, session.id, 'لا');
  const day = turn(db, session.id, 'بعد بكرة');
  assert.doesNotMatch(day.text, /ما فهمت/, 'اليوم اتقرأ غلط: ' + day.text);
  assert.match(day.text, /اختر رقم الموعد|ما فيه مواعيد|نختار وقت/, 'ما تعامل مع اليوم: ' + day.text);
});
