'use strict';
// The day and the window, as a patient writes them. A patient who types «بكرة»
// a second time must not be sent the same eight times again, and «الأسبوع
// الجاي» must move the day instead of reading as an answer the bot did not get.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const { nowParts, addDays, formatDateAr } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الأيام', 'days', 'الرياض', 'حي', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-920001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const doc = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'تقويم').lastInsertRowid;
  const h = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) h.run(doc, wd, '06:00', '22:00');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(biz, 'أم عبدالله', '966501234567');
  return { db, biz, sessionId: bot.createSession(db, biz) };
}

function say(db, sessionId, text) {
  const res = bot.handleMessage(db, sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return res.replies;
}

test('«بكرة» مرة ثانية ما تعيد نفس القائمة', () => {
  const f = fixture();
  const first = say(f.db, f.sessionId, 'السلام عليكم أبغى أحجز تنظيف بكرة الصبح');
  assert.ok(first.some((r) => /1\)/.test(r)), 'القائمة وصلت أول مرة');
  const again = say(f.db, f.sessionId, 'بكرة');
  assert.strictEqual(again.length, 1, 'رد واحد، مش قائمة تانية');
  assert.ok(!/1\)/.test(again[0]), 'ما عادت القائمة');
  assert.match(again[0], /نفسها اللي فوق|اختر رقم الموعد/);
});

test('«الأسبوع الجاي» تنقل اليوم لأسبوع قدام', () => {
  const f = fixture();
  say(f.db, f.sessionId, 'أبغى أحجز تنظيف بكرة');
  const replies = say(f.db, f.sessionId, 'الأسبوع الجاي');
  const week = formatDateAr(addDays(nowParts(TZ).date, 7));
  assert.ok(replies.join('\n').includes(week), 'اليوم صار ' + week + ': ' + replies.join(' / '));
});

test('«بعد الظهر» تقرا كوقت بعد الظهر، مش الظهر نفسه', () => {
  const f = fixture();
  say(f.db, f.sessionId, 'أبغى أحجز تنظيف بكرة');
  const replies = say(f.db, f.sessionId, 'بعد الظهر');
  assert.match(replies.join('\n'), /العصر/, 'النافذة اللي بعد الظهر');
});

test('بعد التحويل، كلمة الخدمة ترجّع المحادثة للحجز مش تحويل تاني', () => {
  const f = fixture();
  say(f.db, f.sessionId, 'أبغى أحجز');
  say(f.db, f.sessionId, 'مدري');
  const handed = say(f.db, f.sessionId, 'مدري').join('\n');
  assert.match(handed, /حولتها لفريق الاستقبال/, 'اتحولت');
  const back = say(f.db, f.sessionId, 'تنظيف').join('\n');
  assert.ok(!/حولتها لفريق الاستقبال/.test(back), 'ما اتحولت تاني: ' + back);
  assert.match(back, /أي يوم يناسبك/, 'الحجز كمّل');
});

test('بعد التحويل، «بكرة» لحالها تسأل عن الخدمة بدل تحويل تاني', () => {
  const f = fixture();
  say(f.db, f.sessionId, 'أبغى أحجز');
  say(f.db, f.sessionId, 'مدري');
  say(f.db, f.sessionId, 'مدري');
  const replies = say(f.db, f.sessionId, 'بكرة').join('\n');
  assert.ok(!/حولتها لفريق الاستقبال/.test(replies), 'ما اتحولت تاني: ' + replies);
  assert.match(replies, /أي خدمة|هذي خدماتنا/, 'سأل عن الخدمة');
});
