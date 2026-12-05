'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const ai = require('../src/lib/ai');
const { createBooking } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

/* A scripted provider: no network, no key. Each step is either a fixed
   response or a function that reads the tool results it was given. */
class MockProvider {
  constructor(steps, name) {
    this.steps = steps.slice();
    this.name = name || 'mock';
    this.calls = [];
  }
  async chat(req) {
    this.calls.push(req);
    const step = this.steps.shift();
    if (!step) return { text: 'تمام.', toolCalls: [] };
    return typeof step === 'function' ? step(req) : step;
  }
}

function lastTool(req, name) {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const m = req.messages[i];
    if (m.role === 'tool' && (!name || m.name === name)) return m.result;
  }
  return null;
}

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة')`
  ).run().lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const svc2 = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تبييض الأسنان', 900, 60).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة العتيبي', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(biz, 'أم عبدالله', '966501234567');
  const sessionId = bot.createSession(db, biz);
  return { db, biz, svc, svc2, doctor, sessionId };
}

test('السعر يجي من قاعدة البيانات عبر get_price', async () => {
  const { db, sessionId } = fixture();
  const provider = new MockProvider([
    { text: '', toolCalls: [{ id: 'c1', name: 'get_price', args: { service: 'تنظيف الأسنان' } }] },
    (req) => {
      const r = lastTool(req, 'get_price');
      assert.strictEqual(r.found, true);
      return { text: `سعر ${r.service} ${r.price} ريال، ومدة الجلسة ${r.duration_minutes} دقيقة.`, toolCalls: [] };
    },
  ]);

  const res = await ai.handleMessageWithAI(db, sessionId, 'بكم تنظيف الأسنان عندكم؟', { provider });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.engine, 'llm');
  assert.match(res.replies.join(' '), /200/);
  assert.strictEqual(provider.calls[0].tools.length >= 7, true, 'الأدوات لازم تكون متاحة للموديل');
});

test('الحجز يتم عبر book_slot ويتحفظ في قاعدة البيانات', async () => {
  const { db, biz, sessionId } = fixture();
  const provider = new MockProvider([
    {
      text: 'تمام، أحجز لك.',
      toolCalls: [{
        id: 'c1',
        name: 'book_slot',
        args: {
          service: 'تنظيف الأسنان', doctor: 'د. نورة العتيبي', date: tomorrow,
          time: '09:00', patient_name: 'محمد سامي', patient_phone: '0551234567',
        },
      }],
    },
    (req) => {
      const r = lastTool(req, 'book_slot');
      assert.strictEqual(r.ok, true);
      return { text: `تم الحجز، رقمك ${r.booking_id}، ${r.date_label} الساعة ${r.time_label}.`, toolCalls: [] };
    },
  ]);

  const res = await ai.handleMessageWithAI(db, sessionId, 'أبغى أحجز تنظيف بكرة الصبح', { provider });
  assert.strictEqual(res.engine, 'llm');
  assert.match(res.replies.join(' '), /تم الحجز/);

  const row = db.prepare('SELECT * FROM bookings WHERE business_id = ?').get(biz);
  assert.ok(row, 'الحجز لازم يكون محفوظ');
  assert.strictEqual(row.patient_name, 'محمد سامي');
  assert.strictEqual(row.start_at, `${tomorrow} 09:00`);
  assert.strictEqual(row.source, 'chat-ai');
});

test('سؤال خارج نطاق العيادة ما يخترع جواب', async () => {
  const { db, biz, sessionId } = fixture();
  const provider = new MockProvider([
    { text: '', toolCalls: [{ id: 'c1', name: 'not_sure', args: { reason: 'سؤال عن الطقس' } }] },
    { text: 'ما عندي معلومة عن هذا، تبغى أساعدك تحجز موعد؟', toolCalls: [] },
  ]);

  const res = await ai.handleMessageWithAI(db, sessionId, 'كم درجة الحرارة في الرياض اليوم؟', { provider });
  const reply = res.replies.join(' ');
  assert.match(reply, /ما عندي معلومة/);
  assert.ok(!/\d{2,}/.test(reply), 'ما لازم يطلع أرقام من عنده');
  const state = JSON.parse(db.prepare('SELECT state FROM chat_sessions WHERE id = ?').get(sessionId).state);
  assert.strictEqual(state.unsure, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM bookings').get().c, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM handoffs').get().c, 0);
});

test('الموعد اللي انحجز يرجع ok:false ويعرض البدائل', async () => {
  const { db, biz, svc, doctor, sessionId } = fixture();
  assert.strictEqual(createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: svc,
    patientName: 'عميل سابق', patientPhone: '0500000001', date: tomorrow, time: '09:00',
  }).ok, true);

  const provider = new MockProvider([
    {
      text: '',
      toolCalls: [{
        id: 'c1', name: 'book_slot',
        args: {
          service: 'تنظيف الأسنان', date: tomorrow, time: '09:00',
          patient_name: 'محمد', patient_phone: '0551234567',
        },
      }],
    },
    (req) => {
      const r = lastTool(req, 'book_slot');
      assert.strictEqual(r.ok, false);
      assert.ok(r.alternatives.length > 0);
      return { text: `للأسف هذا الوقت انحجز. المتاح: ${r.alternatives.join('، ')}`, toolCalls: [] };
    },
  ]);

  const res = await ai.handleMessageWithAI(db, sessionId, 'أبغى موعد بكرة الساعة 9', { provider });
  assert.match(res.replies.join(' '), /انحجز/);
  assert.match(res.replies.join(' '), /09:30/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM bookings WHERE status = 'confirmed'").get().c, 1);
});

test('طلب موظف يعمل تحويل ويسجّل الطلب', async () => {
  const { db, biz, sessionId } = fixture();
  const provider = new MockProvider([
    { text: '', toolCalls: [{ id: 'c1', name: 'handoff_to_human', args: { reason: 'طلب موظف', question: 'أبغى أتكلم مع موظف' } }] },
    { text: 'أبشر، حوّلتك لفريق الاستقبال وبيكلمونك.', toolCalls: [] },
  ]);

  const res = await ai.handleMessageWithAI(db, sessionId, 'أبغى أتكلم مع موظف', { provider });
  const reply = res.replies.join('\n');
  assert.match(reply, /فريق الاستقبال/);
  assert.match(reply, /wa\.me/, 'روابط التواصل لازم تكون موجودة');
  const row = db.prepare('SELECT * FROM handoffs WHERE business_id = ?').get(biz);
  assert.ok(row);
  assert.match(row.question, /موظف/);
});

test('مرتين ما عرف يجاوب = تحويل تلقائي لموظف', async () => {
  const { db, biz, sessionId } = fixture();
  const first = new MockProvider([
    { text: '', toolCalls: [{ id: 'c1', name: 'not_sure', args: { reason: 'غير واضح' } }] },
    { text: 'ممكن توضح أكثر؟', toolCalls: [] },
  ]);
  await ai.handleMessageWithAI(db, sessionId, 'عندكم شي للشعر؟', { provider: first });

  const second = new MockProvider([
    { text: '', toolCalls: [{ id: 'c2', name: 'not_sure', args: { reason: 'برضو غير واضح' } }] },
    { text: 'ما قدرت أفهم طلبك.', toolCalls: [] },
  ]);
  const res = await ai.handleMessageWithAI(db, sessionId, 'يعني شي يخلي الشعر يطول', { provider: second });
  assert.match(res.replies.join('\n'), /wa\.me/);
  assert.ok(db.prepare('SELECT * FROM handoffs WHERE business_id = ?').get(biz));
});

test('بدون أي مفتاح يرجع للمحرك القديم ويجاوب من البيانات', async () => {
  const { db, sessionId } = fixture();
  const saved = { ...process.env };
  delete process.env.LLM_PROVIDER;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  try {
    const res = await ai.handleMessageWithAI(db, sessionId, 'كم سعر تنظيف الأسنان؟');
    assert.strictEqual(res.engine, 'rules');
    assert.match(res.replies.join(' '), /200/);
  } finally {
    process.env = saved;
  }
});

test('لو الموديل فشل، المحرك القديم يمسك المحادثة', async () => {
  const { db, sessionId } = fixture();
  const provider = { name: 'broken', async chat() { throw new Error('llm_http_500'); } };
  const res = await ai.handleMessageWithAI(db, sessionId, 'كم سعر تنظيف الأسنان؟', { provider });
  assert.strictEqual(res.engine, 'rules');
  assert.strictEqual(res.fallback, true);
  assert.match(res.replies.join(' '), /200/);
});
