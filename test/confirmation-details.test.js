'use strict';
// The clock is pinned to Wednesday 10:00 in Riyadh, with the clinic open: a
// suite that reads the wall is red every night after the clinic closes, and a
// red suite hides the next real break.
process.env.BOT_CLOCK = '2026-12-09T10:00:00+03:00';
// The confirmation a patient keeps.
//
// It has to answer what a patient asks at the door: when do I come, what do I
// bring, and what is my booking number. The first two are the clinic's own
// policy, so the message says them only when the clinic wrote them, and it never
// invents a number or a reminder.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const booking = require('../src/lib/booking');
const whatsapp = require('../src/lib/whatsapp');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة التأكيد', 'conf', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960003', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '23:59');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '23:59');
  return { db, biz };
}

function walk(db, biz, phone, lines) {
  const session = whatsapp.sessionForPhone(db, biz, phone, 'منى');
  const turns = [];
  for (const text of lines) {
    const result = bot.handleMessage(db, session.id, text);
    turns.push((result.replies || []).join('\n'));
  }
  return { turns, all: turns.join('\n') };
}

const BOOKING = ['1', 'منى', '01000000000'];

function confirmation(turns) {
  const line = turns.find((t) => /^تم الحجز بنجاح|^تم حفظ طلبك/.test(t));
  assert.ok(line, 'فيه رسالة تأكيد');
  return line;
}

// Shut the clinic right now, without guessing which row is "today": take away
// one weekday's doctor hours at a time until the product's own check says the
// clinic is closed. The other days stay open, so tomorrow still has slots.
function closeToday(db, biz) {
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const gone = db.prepare(
      'DELETE FROM doctor_hours WHERE weekday = ? AND doctor_id IN (SELECT id FROM doctors WHERE business_id = ?)'
    ).run(weekday, biz).changes;
    if (gone && booking.closedNow(db, biz)) return weekday;
    const doctor = db.prepare('SELECT id FROM doctors WHERE business_id = ? LIMIT 1').get(biz);
    db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)')
      .run(doctor.id, weekday, '09:00', '23:59');
  }
  return null;
}

test('التأكيد فيه رقم الحجز، وما فيه سطر فاضي، وما يوعد بتذكير', () => {
  const { db, biz } = clinic();
  const { turns } = walk(db, biz, '966551111111', ['أبغى أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['نعم']));
  const text = confirmation(turns);
  assert.match(text, /رقم الحجز: \d+/);
  assert.ok(!text.includes('\n\n'), 'ما فيه سطر فاضي مكرر');
  assert.ok(!/تذكير/.test(text), 'ما يوعد بتذكير ما طلبه أحد');
});

test('وقت الحضور واللي يجهزه ما يتقالوش لما العيادة ما كتبتهم', () => {
  const { db, biz } = clinic();
  const { turns } = walk(db, biz, '966552222222', ['أبغى أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['نعم']));
  const text = confirmation(turns);
  assert.ok(!/تعال قبل الموعد/.test(text), 'ما يخترع وقت حضور');
  assert.ok(!/هات معك/.test(text), 'ما يخترع قائمة تجهيز');
  assert.match(text, /ننتظرك في عيادة التأكيد/);
});

test('لما العيادة تحدد الحضور قبل ١٥ دقيقة واللي يجهزه، التأكيد يقوله', () => {
  const { db, biz } = clinic();
  db.prepare('UPDATE businesses SET arrive_minutes = 15, bring_note = ? WHERE id = ?')
    .run('بطاقتك وتقرير طبي سابق', biz);
  const { turns } = walk(db, biz, '966553333333', ['أبغى أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['نعم']));
  const text = confirmation(turns);
  assert.match(text, /تعال قبل الموعد بـ 15 دقيقة/);
  assert.match(text, /هات معك: بطاقتك وتقرير طبي سابق/);
  assert.match(text, /رقم الحجز: \d+/);
  assert.ok(!text.includes('\n\n'), 'ما فيه سطر فاضي مكرر');
});

test('الحجز المعلّق والعيادة مقفلة برضه فيه رقم الحجز', () => {
  const { db, biz } = clinic();
  assert.notStrictEqual(closeToday(db, biz), null, 'العيادة بقت مقفلة الآن');
  const { turns } = walk(db, biz, '966554444444', ['أبغى أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['نعم']));
  const text = confirmation(turns);
  assert.match(text, /^تم حفظ طلبك/);
  assert.match(text, /رقم الحجز: \d+/);
});
