'use strict';
// The model path, exercised without a key.
//
// The rules engine has its own confirmation tests. This walks the same two
// bookings through the path a real model takes — tool definitions in, tool
// calls out, tool results back — with a scripted stand-in playing the model's
// moves. What it proves is that the model is handed the facts of the booking it
// just made, so a second booking in the same thread cannot be described with the
// first one's service or time.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const ai = require('../src/lib/ai');
const stub = require('../src/lib/stub-model');
const whatsapp = require('../src/lib/whatsapp');
const { nowParts, addDays } = require('../src/lib/time');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة الموديل', 'mdl', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960006', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  db.prepare("INSERT INTO subscriptions (business_id, plan_key, status) VALUES (?, 'pro', 'active')").run(biz);
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const service = (name, price, minutes) => db.prepare(
    'INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)'
  ).run(biz, name, price, minutes).lastInsertRowid;
  service('تنظيف الأسنان', 200, 30);
  service('حشو ضرس', 350, 45);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '21:00');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '21:00');
  return { db, biz };
}

// The line a model would write from the tool result it read.
function confirmationFrom(result) {
  if (!result || !result.ok) return 'ما قدرنا نكمل الحجز.';
  return [
    'تم الحجز بنجاح ✓',
    `الخدمة: ${result.service}`,
    `الدكتور: ${result.doctor}`,
    `الموعد: ${result.date_label} - ${result.time_label}`,
    `باسم: ${result.patient_name}`,
    `رقم الحجز: ${result.booking_id}`,
  ].join('\n');
}

// One patient message through the model path: a tool call, then the reply built
// from what that call returned.
async function turn(db, sessionId, text, args) {
  let seen = null;
  const provider = stub.create([
    { call: { name: 'book_slot', args } },
    { say: (result) => { seen = result; return confirmationFrom(result); } },
  ]);
  const out = await ai.handleMessageWithAI(db, sessionId, text, { provider });
  return { out, seen };
}

test('مسار الموديل: حجزين ورا بعض، وكل تأكيد بوصف حجزه', async () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966551234567', 'منى');
  const date = addDays(nowParts('Asia/Riyadh').date, 1);

  const first = await turn(db, session.id, 'أبغى موعد تنظيف بكرة الساعة 9', {
    service: 'تنظيف الأسنان', date, time: '09:00', patient_name: 'منى', patient_phone: '966551234567',
  });
  assert.strictEqual(first.out.engine, 'llm');
  const firstText = (first.out.replies || []).join('\n');
  assert.match(firstText, /تنظيف الأسنان/);
  assert.match(firstText, /9:00 ص/);
  assert.match(firstText, /رقم الحجز: 1/);
  assert.strictEqual(first.seen.booking_id, 1);

  const second = await turn(db, session.id, 'وعايز كمان حشو ضرس بكرة الساعة 10:30', {
    service: 'حشو ضرس', date, time: '10:30', patient_name: 'هند', patient_phone: '966555555555',
  });
  const secondText = (second.out.replies || []).join('\n');
  assert.match(secondText, /حشو ضرس/, 'التأكيد التاني ما وصفش خدمته');
  assert.doesNotMatch(secondText, /تنظيف الأسنان/, 'خدمة الحجز الأول رجعت في التاني');
  assert.match(secondText, /10:30 ص/);
  assert.doesNotMatch(secondText, /9:00 ص/, 'وقت الحجز الأول رجع في التاني');
  assert.match(secondText, /باسم: هند/);
  assert.match(secondText, /رقم الحجز: 2/);
  assert.strictEqual(second.seen.booking_id, 2);

  const rows = db.prepare('SELECT patient_name, start_at FROM bookings ORDER BY id').all();
  assert.strictEqual(rows.length, 2);
  assert.deepStrictEqual(rows.map((r) => r.patient_name), ['منى', 'هند']);
});

test('مسار الموديل: الخدمة اللي مش موجودة ترجع للموديل بأسماء الخدمات', async () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966552345678', 'منى');
  const date = addDays(nowParts('Asia/Riyadh').date, 1);
  let seen = null;
  const provider = stub.create([
    { call: { name: 'book_slot', args: { service: 'تقويم', date, time: '09:00', patient_name: 'منى', patient_phone: '966552345678' } } },
    { say: (result) => { seen = result; return 'ما عندنا الخدمة دي.'; } },
  ]);
  const out = await ai.handleMessageWithAI(db, session.id, 'أبغى تقويم', { provider });
  assert.strictEqual(out.engine, 'llm');
  assert.strictEqual(seen.ok, false);
  assert.strictEqual(seen.error, 'unknown_service');
  assert.ok(seen.available_services.includes('تنظيف الأسنان'));
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 0);
});
