'use strict';
// One conversation per patient, keyed on the WhatsApp number.
//
// The bug this pins: a patient writes on WhatsApp, the bot asks for a phone
// during the booking and the patient types it the way people type it
// (0551234567). The session then held 0551234567 while the next WhatsApp message
// arrived from 966551234567, so a second thread was opened for the same patient
// and the thread that had just made a booking was left behind.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const whatsapp = require('../src/lib/whatsapp');
const bot = require('../src/lib/bot');
const crm = require('../src/lib/crm');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const TOMORROW = addDays(nowParts(TZ).date, 1);
const WA = '966555555555';
const TYPED = '0555555555';

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الواتساب', 'wa', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-700001', 'سارة')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '09:00', '21:00');
  const book = (phone, start, status) => db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'منى', ?, ?, ?, ?, 'whatsapp')`
  ).run(biz, doc, svc, phone, start, start, status).lastInsertRowid;
  const confirmed = book(TYPED, TOMORROW + ' 10:00', 'confirmed');
  return { db, biz, doc, svc, confirmed };
}

function sessions(db, biz) {
  return db.prepare('SELECT id, channel, customer_phone, status, state FROM chat_sessions WHERE business_id = ?').all(biz);
}

test('الرقم بصيغتين = محادثة وحدة، مش محادثتين', () => {
  const { db, biz } = clinic();
  const first = whatsapp.sessionForPhone(db, biz, WA, 'منى');
  assert.equal(sessions(db, biz).length, 1);
  // the booking flow stores the phone the way the patient typed it
  db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(TYPED, first.id);
  const again = whatsapp.sessionForPhone(db, biz, WA, 'منى');
  assert.equal(again.id, first.id, 'فتح محادثة جديدة لنفس الرقم');
  assert.equal(sessions(db, biz).length, 1);
  assert.equal(again.customer_phone, WA, 'الرقم في المحادثة رجع لصيغة الواتساب');
});

test('محادثة عرفت الرقم قبل الواتساب تكمل في نفس المحادثة', () => {
  const { db, biz } = clinic();
  const web = bot.createSession(db, biz);
  db.prepare("UPDATE chat_sessions SET customer_phone = ?, status = 'open' WHERE id = ?").run(TYPED, web);
  bot.addMessage(db, web, 'user', 'أبغى موعد تنظيف');
  bot.addMessage(db, web, 'bot', 'أبشر، متى يناسبك؟');

  const thread = whatsapp.sessionForPhone(db, biz, WA, 'منى');
  assert.equal(thread.id, web, 'فتح محادثة ثانية بدل ما يكمل في اللي عرفت الرقم');
  assert.equal(thread.channel, 'whatsapp');
  assert.equal(thread.customer_phone, WA);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM chat_messages WHERE session_id = ?').get(web).c, 2);
  const rows = crm.listConversations(db, { businessId: biz, tab: 'all' }).rows;
  assert.equal(rows.length, 1);
});

test('لو فيه محادثة واتساب أصلية، محادثة الموقع تنطوي عليها', () => {
  const { db, biz } = clinic();
  const wa = whatsapp.sessionForPhone(db, biz, WA, 'منى');
  const web = bot.createSession(db, biz);
  db.prepare("UPDATE chat_sessions SET customer_phone = ?, channel = 'chat', status = 'open' WHERE id = ?").run(TYPED, web);
  bot.addMessage(db, web, 'user', 'حابة أحجز تنظيف');

  const canonical = bot.foldIntoPhoneThread(db, web);
  assert.equal(canonical, wa.id, 'ما اندمجت في محادثة الواتساب');
  const merged = db.prepare('SELECT status, state FROM chat_sessions WHERE id = ?').get(web);
  assert.equal(merged.status, 'merged');
  assert.equal(JSON.parse(merged.state).mergedInto, wa.id);
  const moved = db.prepare('SELECT body FROM chat_messages WHERE session_id = ?').all(wa.id).map((r) => r.body);
  assert.ok(moved.includes('حابة أحجز تنظيف'), 'رسالة المحادثة المندمجة ما انتقلت');
  const rows = crm.listConversations(db, { businessId: biz, tab: 'all' }).rows;
  assert.equal(rows.length, 1, 'المحادثة المندمجة لسه ظاهرة في القائمة');
});

test('الإلغاء من نفس المحادثة: ما يسأل عن الرقم ويلغي الموعد', () => {
  const { db, biz, confirmed } = clinic();
  const thread = whatsapp.sessionForPhone(db, biz, WA, 'منى');
  db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(TYPED, thread.id);

  const result = bot.handleMessage(db, thread.id, 'أبغى ألغي موعدي');
  const reply = (result.replies || []).join(' ');
  assert.ok(!/اكتب رقم الجوال/.test(reply), 'سأل عن الرقم مع إنه معروف: ' + reply);
  assert.match(reply, /تبغى تلغي موعدك/, 'ما سأل قبل الإلغاء: ' + reply);
  const yes = bot.handleMessage(db, thread.id, 'نعم');
  assert.match((yes.replies || []).join(' '), /تم إلغاء موعدك/);
  const row = db.prepare('SELECT status FROM bookings WHERE id = ?').get(confirmed);
  assert.equal(row.status, 'cancelled');
  assert.equal(sessions(db, biz).length, 1, 'الإلغاء فتح محادثة ثانية');
});

test('المريض اللي يكتب من رقمه بعد ما كتب من الموقع يبقى محادثة وحدة', () => {
  const { db, biz } = clinic();
  const web = bot.createSession(db, biz);
  db.prepare("UPDATE chat_sessions SET customer_phone = ?, channel = 'chat' WHERE id = ?").run(TYPED, web);
  bot.addMessage(db, web, 'user', 'حابة أحجز');
  // the patient writes on WhatsApp for the first time
  const thread = whatsapp.sessionForPhone(db, biz, WA, 'منى');
  assert.equal(thread.channel, 'whatsapp');
  assert.equal(thread.customer_phone, WA);
  const live = db.prepare("SELECT id FROM chat_sessions WHERE business_id = ? AND status <> 'merged'").all(biz);
  assert.equal(live.length, 1, 'بقيت أكثر من محادثة للمريضة');
});
