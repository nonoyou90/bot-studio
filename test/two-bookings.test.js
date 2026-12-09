'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// Two bookings in a row in one conversation.
//
// The confirmation has to describe the booking that was just made: its service,
// its slot, its patient and its booking number. Nothing from the booking before
// it may survive into it. This walks the whole rules flow twice in the same
// thread, the second time with a different service, a different slot and a
// different patient name and phone.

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
     VALUES ('عيادة الحجزين', 'two', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-800001', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const service = (name, price, minutes) => db.prepare(
    'INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)'
  ).run(biz, name, price, minutes).lastInsertRowid;
  service('تنظيف الأسنان', 200, 30);
  service('حشو ضرس', 350, 45);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '23:59');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '23:59');
  return { db, biz };
}

// A patient answering whatever the bot last asked, exactly like a person.
function walk(db, sessionId, first, plan) {
  const steps = Object.assign({ slot: '1', name: 'منى العتيبي', phone: '0551234567', day: 'بكرة' }, plan || {});
  const replies = [];
  const lastBot = () => {
    const row = db.prepare("SELECT body FROM chat_messages WHERE session_id = ? AND role = 'bot' ORDER BY id DESC LIMIT 1").get(sessionId);
    return row ? row.body : '';
  };
  const turn = (text) => {
    const result = bot.handleMessage(db, sessionId, text);
    (result.replies || []).forEach((reply) => replies.push(reply));
    return result;
  };
  turn(first);
  for (let i = 0; i < 10; i += 1) {
    const asked = lastBot();
    let answer = null;
    if (/أي خدمة/.test(asked)) answer = steps.service || null;
    else if (/مع أي دكتور|أي دكتور/.test(asked)) answer = '1';
    else if (/أي يوم يناسبك|اكتب اليوم/.test(asked)) answer = steps.day;
    else if (/اختر رقم الموعد|المواعيد الفاضية/.test(asked)) answer = steps.slot;
    else if (/باسم مين/.test(asked)) answer = steps.name;
    else if (/رقم جوالك/.test(asked)) answer = steps.phone;
    // WhatsApp offers the number the thread came from; this patient answers
    // with the number the test gave, which the bot takes as the answer.
    else if (/بسجّل على الرقم هذا/.test(asked)) answer = steps.phone;
    else if (/أحجز لك/.test(asked)) answer = 'نعم';
    if (!answer) break;
    turn(answer);
  }
  return replies;
}

test('حجزين ورا بعض: كل تأكيد يوصف الحجز اللي اتعمل دلوقتي', () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966551234567', 'منى');

  const first = walk(db, session.id, 'أبغى موعد تنظيف', { slot: '1' }).join('\n');
  assert.match(first, /تم الحجز بنجاح/);
  assert.match(first, /تنظيف الأسنان/);
  assert.match(first, /9:00 ص/);
  assert.match(first, /رقم الحجز: 1/);

  const second = walk(db, session.id, 'أبغى موعد حشو', { slot: '3', name: 'هند', phone: '0559999999' }).join('\n');
  assert.match(second, /تم الحجز بنجاح/);
  assert.match(second, /حشو ضرس/, 'التأكيد التاني وصف الخدمة الأولى');
  assert.doesNotMatch(second, /تنظيف الأسنان/, 'الخدمة القديمة رجعت في التأكيد الجديد');
  assert.match(second, /باسم: هند/);
  assert.match(second, /رقم الحجز: 2/);

  const rows = db.prepare('SELECT service_id, patient_name, patient_phone, start_at, status FROM bookings ORDER BY id').all();
  // the second confirmation carries the second slot's own time, not the first one's
  assert.match(second, new RegExp(formatTimeAr(rows[1].start_at.slice(11, 16)).replace(/[.*+?^\${}()|[\]\\]/g, '\\$&')));
  assert.ok(!second.includes(formatTimeAr(rows[0].start_at.slice(11, 16))), 'التأكيد التاني وصف وقت الحجز الأول');
  assert.equal(rows.length, 2);
  assert.deepStrictEqual(rows.map((row) => row.service_id), [1, 2]);
  assert.deepStrictEqual(rows.map((row) => row.patient_name), ['منى العتيبي', 'هند']);
  assert.equal(rows[1].status, 'confirmed');
});

test('حجز تاني بدون ما يسمّي الخدمة: يسأله عن الخدمة، ما ياخد اللي قبلها', () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966551234567', 'منى');
  walk(db, session.id, 'أبغى موعد تنظيف', { slot: '1' });

  const result = bot.handleMessage(db, session.id, 'أبغى موعد ثاني');
  const asked = (result.replies || []).join('\n');
  assert.match(asked, /أي خدمة|تنظيف الأسنان|حشو ضرس/, 'ما سأل عن الخدمة: ' + asked);
  assert.doesNotMatch(asked, /تم الحجز بنجاح/, 'حجز بدون ما يحدد الخدمة');
  const count = db.prepare('SELECT COUNT(*) c FROM bookings').get().c;
  assert.equal(count, 1, 'اتعمل حجز تاني من غير طلب واضح');
});
