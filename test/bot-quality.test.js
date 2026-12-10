'use strict';
// The bot quality suite: realistic Gulf Arabic patient messages against the
// rule engine (the engine that answers when no model key is configured).
// Each test is one fixture conversation and asserts what a patient must never
// get: an invented service, price or doctor, a silent guess, or a dead end.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const booking = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

// A closed clinic: a window that already passed today, every day of the week.
function pastWindow() {
  const now = nowParts(TZ);
  const end = Math.max(0, now.minutes - 60);
  const start = Math.max(0, end - 60);
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return { start: hm(start), end: hm(end) };
}

function fixture(opts) {
  const o = opts || {};
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, insurance_info)
     VALUES ('عيادة الابتسامة', 'demo', 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة', ?)`
  ).run(o.insurance || null).lastInsertRowid;
  const svc = (name, price, mins) => db.prepare(
    'INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)'
  ).run(biz, name, price, mins).lastInsertRowid;
  const clean = svc('تنظيف الأسنان', 200, 30);
  const white = svc('تبييض الأسنان', 900, 60);
  const consult = svc('استشارة التقويم', 0, 30);
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة العتيبي', 'تقويم').lastInsertRowid;
  const doctor2 = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. ماجد الشمري', 'أسنان عام').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) {
    hours.run(doctor, wd, '09:00', '12:00');
    hours.run(doctor2, wd, '09:00', '12:00');
  }
  // Open right now unless this is the after-hours variant: a booking the bot
  // takes after hours is a hold by design, and these tests are about the flow
  // that ends in a confirmed appointment.
  if (!o.closedNow) {
    const live = nowParts('Asia/Riyadh');
    const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
    const from = hhmm(Math.max(0, live.minutes - 30));
    const to = hhmm(Math.min(23 * 60 + 59, live.minutes + 180));
    hours.run(doctor, live.weekday, from, to);
    hours.run(doctor2, live.weekday, from, to);
  }
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  const window = o.closedNow ? pastWindow() : { start: '00:00', end: '23:59' };
  for (let wd = 0; wd < 7; wd++) bizHours.run(biz, wd, window.start, window.end);
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(biz, 'أم عبدالله', '966501234567');
  db.prepare("INSERT INTO subscriptions (business_id, plan_key, status) VALUES (?, 'pro', 'active')").run(biz);
  const sessionId = bot.createSession(db, biz);
  return { db, biz, clean, white, consult, doctor, doctor2, sessionId };
}

function say(db, sessionId, text) {
  const res = bot.handleMessage(db, sessionId, text);
  assert.strictEqual(res.ok, true, 'handleMessage failed: ' + res.error);
  return (res.replies || []).join('\n');
}

function setPhone(db, sessionId, phone, name) {
  db.prepare('UPDATE chat_sessions SET customer_phone = ?, customer_name = ? WHERE id = ?')
    .run(phone, name || null, sessionId);
}

function handoffs(db, biz) {
  return db.prepare('SELECT * FROM handoffs WHERE business_id = ? ORDER BY id').all(biz);
}

function bookings(db, biz) {
  return db.prepare('SELECT * FROM bookings WHERE business_id = ? ORDER BY id').all(biz);
}

test('حجز من الصفر: البوت يراجع الخدمة واليوم والوقت قبل ما ينشئ الحجز', () => {
  const { db, biz, sessionId } = fixture();
  assert.match(say(db, sessionId, 'هلا، أبغى أحجز موعد تنظيف'), /أي طبيب/);
  say(db, sessionId, '1');
  assert.match(say(db, sessionId, 'بكرة'), /المواعيد المتاحة/);
  say(db, sessionId, '1');
  say(db, sessionId, 'اسمي سعد');
  const review = say(db, sessionId, '0551234567');
  // nothing is created before the review is shown and approved
  assert.match(review, /أراجع معك/);
  assert.strictEqual(bookings(db, biz).length, 0, 'created before approval');
  const done = say(db, sessionId, 'نعم');
  assert.match(done, /تم الحجز بنجاح/);
  const rows = bookings(db, biz);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].status, 'confirmed');
  assert.strictEqual(rows[0].patient_name, 'سعد');
});

test('حجز من الصفر: الاسم والجوال يلي يكتبهم المريض قبل ما ينطلبون ما يضيعون', () => {
  const { db, biz, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد تنظيف');
  say(db, sessionId, '1');
  say(db, sessionId, 'بكرة');
  assert.match(say(db, sessionId, 'اسمي سعد'), /تمام سعد/);
  assert.match(say(db, sessionId, '0551234567'), /سجلت جوالك/);
  assert.match(say(db, sessionId, '1'), /أراجع معك/);
  say(db, sessionId, 'نعم');
  assert.strictEqual(bookings(db, biz).length, 1);
});

test('تأجيل موعد قائم ينقل نفس الحجز ولا ينشئ حجز ثاني', () => {
  const { db, biz, doctor, clean, sessionId } = fixture();
  const created = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: clean,
    patientName: 'سعد', patientPhone: '966555123456', date: tomorrow, time: '09:00',
  });
  assert.strictEqual(created.ok, true);
  setPhone(db, sessionId, '966555123456', 'سعد');
  assert.match(say(db, sessionId, 'أبغى أأجل موعدي'), /موعدك الحالي/);
  say(db, sessionId, 'بكرة');
  say(db, sessionId, '1');
  assert.match(say(db, sessionId, 'نعم'), /تم تأجيل موعدك/);
  const rows = bookings(db, biz);
  assert.strictEqual(rows.length, 1, 'a second booking was created');
  assert.strictEqual(rows[0].id, created.booking.id);
  assert.notStrictEqual(rows[0].start_at, created.booking.start_at);
});

test('إلغاء موعد قائم يحتاج رقم الجوال ويحذف الموعد', () => {
  const { db, biz, doctor, clean, sessionId } = fixture();
  booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: clean,
    patientName: 'سعد', patientPhone: '966555123456', date: tomorrow, time: '09:00',
  });
  assert.match(say(db, sessionId, 'ما أقدر أجي اليوم، ألغوا موعدي'), /رقم الجوال/);
  const asked = say(db, sessionId, '0555123456');
  assert.match(asked, /تبغى تلغي موعدك/, 'الإلغاء صار قبل التأكيد: ' + asked);
  const done = say(db, sessionId, 'نعم');
  assert.match(done, /تم إلغاء موعدك/);
  assert.strictEqual(bookings(db, biz)[0].status, 'cancelled');
});

test('سعر خدمة موجودة يطابق سعر العيادة', () => {
  const { db, sessionId } = fixture();
  assert.match(say(db, sessionId, 'كم سعر التبييض؟'), /900 ريال/);
});

test('خدمة مجانية تظهر كمجانًا ولا تظهر بصفر ريال', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'كم سعر استشارة التقويم؟');
  assert.match(reply, /بدون رسوم/);
  assert.ok(!/0 ريال/.test(reply), reply);
});

test('خدمة مو موجودة: يقول بصراحة إنها مو عنده ولا يخترع سعر', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'كم سعر الزراعة؟');
  assert.match(reply, /ما عندنا زراعة الأسنان/);
  assert.ok(!/زراعة[^\n]*\d+\s*ريال/.test(reply), 'invented a price: ' + reply);
});

test('البوت ما يذكر أي سعر أو خدمة مو مسجلة في العيادة', () => {
  const { db, sessionId } = fixture();
  const allowed = new Set(['200', '900']);
  const turns = [
    'كم سعر التنظيف؟', 'كم سعر التبييض؟', 'كم سعر الزراعة؟', 'كم سعر التقويم الشفاف؟',
    'وش خدماتكم؟', 'أبغى موعد', 'كم سعر الحشو؟',
  ];
  const seen = [];
  for (const turn of turns) {
    const reply = say(db, sessionId, turn);
    const prices = reply.match(/([\d,]+)\s*ريال/g) || [];
    for (const p of prices) seen.push(p.replace(/\s*ريال/, '').replace(/,/g, ''));
  }
  for (const value of seen) assert.ok(allowed.has(value), 'price not in clinic data: ' + value);
});

test('تأمين بدون معلومات: يقول ما عنده علم ويحوّل للاستقبال مع سبب', () => {
  const { db, biz, sessionId } = fixture();
  const reply = say(db, sessionId, 'هل تقبلون تأمين بوبا؟');
  assert.match(reply, /ما عندي معلومات عن التأمين/);
  const rows = handoffs(db, biz);
  assert.strictEqual(rows.length, 1);
  assert.match(rows[0].reason, /التأمين/);
});

test('تأمين بمعلومات مسجلة: يجاوب من بيانات العيادة حرفيًا', () => {
  const { db, sessionId } = fixture({ insurance: 'نتعامل مع بوبا وتكافل الراجحي.' });
  const reply = say(db, sessionId, 'هل تقبلون تأمين بوبا؟');
  assert.match(reply, /نتعامل مع بوبا وتكافل الراجحي/);
});

test('أوقات الدوام تجي من دوام العيادة نفسه ومعها حالة الحين', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'متى تفتحون؟');
  assert.match(reply, /أوقات الدوام/);
  assert.match(reply, /الحين مفتوحين/);
});

test('رسالة بعد وقت الإغلاق: البوت يقول إن العيادة مقفلة', () => {
  const { db, sessionId } = fixture({ closedNow: true });
  const reply = say(db, sessionId, 'السلام عليكم');
  assert.match(reply, /الحين مقفولين/);
});

test('دكتور بالاسم: يذكره ويكمّل معه بدون ما يسأل عنه مرة ثانية', () => {
  const { db, biz, sessionId } = fixture();
  assert.match(say(db, sessionId, 'أبغى موعد مع د. نورة'), /مع د. نورة العتيبي/);
  const reply = say(db, sessionId, 'تنظيف');
  assert.match(reply, /د. نورة العتيبي/);
  assert.ok(!/مع أي طبيب/.test(reply), reply);
  assert.strictEqual(bookings(db, biz).length, 0);
});

test('دكتور مو موجود: يقول ما لقاه ويعرض الفريق ولا يحجز مع غيره', () => {
  const { db, biz, sessionId } = fixture();
  const reply = say(db, sessionId, 'أبغى موعد مع د. فهد');
  assert.match(reply, /ما لقيت طبيب باسم «فهد»/);
  assert.match(reply, /د. نورة العتيبي/);
  assert.strictEqual(bookings(db, biz).length, 0);
});

test('شكوى: اعتذار وتحويل للإدارة بسبب واضح', () => {
  const { db, biz, sessionId } = fixture();
  const reply = say(db, sessionId, 'خدمتكم سيئة جدًا، انتظرت ساعة');
  assert.match(reply, /آسفين/);
  const rows = handoffs(db, biz);
  assert.strictEqual(rows.length, 1);
  assert.match(rows[0].reason, /شكوى/);
});

test('طلب موظف صريح: تحويل بسببه', () => {
  const { db, biz, sessionId } = fixture();
  say(db, sessionId, 'أبغى أكلم موظف');
  const rows = handoffs(db, biz);
  assert.strictEqual(rows.length, 1);
  assert.match(rows[0].reason, /موظف/);
});

test('سؤال خارج الموضوع: تحويل من أول سؤال، برسالة واحدة ورقم واحد', () => {
  const { db, biz, sessionId } = fixture();
  const reply = say(db, sessionId, 'وش رايك في مباراة الهلال أمس؟');
  assert.doesNotMatch(reply, /ما فهمت عليك/, 'أول سؤال مش مفهوم لسه بيقول «ما فهمت»: ' + reply);
  const rows = handoffs(db, biz);
  assert.strictEqual(rows.length, 1, 'ما حوّل من أول سؤال');
  assert.ok(rows[0].reason && rows[0].reason.length > 5, 'no reason on the handoff');
  const numbers = new Set(reply.match(/\d{9,}/g) || []);
  assert.ok(numbers.size <= 1, 'أكثر من رقم في الرسالة: ' + reply);
});

test('وقت اليوم (العصر) يضيّق المواعيد ولا يعلّق المحادثة', () => {
  const { db, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد تنظيف');
  say(db, sessionId, '1');
  say(db, sessionId, 'بكرة');
  const reply = say(db, sessionId, 'العصر');
  assert.ok(!/اختر رقم من المواعيد المتاحة أو اكتب الوقت مثل/.test(reply), 'dead end: ' + reply);
  assert.match(reply, /3:00 م|ما فيه مواعيد/);
});

test('لهجة وكتابة مختلفة: ابغا / بكره / الصبح تنفهم كلها', () => {
  const { db, sessionId } = fixture();
  assert.match(say(db, sessionId, 'ابغا احجز تنظيف بكره الصبح'), /أي طبيب/);
  const reply = say(db, sessionId, 'اي');
  assert.match(reply, /مواعيد الصباح/);
  const times = (reply.match(/\d{1,2}:\d{2} [صم]/g) || []).map((t) => t);
  assert.ok(times.length > 0, reply);
  for (const t of times) assert.match(t, /(9|10|11):\d{2} ص/, 'not a morning slot: ' + t);
});

test('كل تحويل في الصندوق عنده سبب مكتوب', () => {
  const { db, biz, sessionId } = fixture();
  const sid2 = bot.createSession(db, biz);
  say(db, sessionId, 'هل تقبلون تأمين بوبا؟');
  say(db, sid2, 'أبغى أكلم موظف');
  const rows = handoffs(db, biz);
  assert.ok(rows.length >= 2, 'expected handoffs');
  for (const row of rows) {
    assert.ok(row.reason && String(row.reason).trim().length > 3, 'handoff without a reason: ' + JSON.stringify(row));
    assert.ok(row.context && String(row.context).includes('العميل'), 'handoff without the conversation');
  }
});

test('الأسئلة الجانبية داخل الحجز تتجاوب والمحادثة تكمّل', () => {
  const { db, biz, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد تنظيف');
  say(db, sessionId, '1');
  const side = say(db, sessionId, 'بكم التبييض؟');
  assert.match(side, /900 ريال/);
  assert.match(side, /اكتب اليوم اللي يناسبك/, 'did not come back to the step');
  say(db, sessionId, 'بكرة');
  say(db, sessionId, '1');
  say(db, sessionId, 'اسمي سعد');
  say(db, sessionId, '0551234567');
  say(db, sessionId, 'نعم');
  assert.strictEqual(bookings(db, biz).length, 1);
});

test('إلغاء الحجز الجاري بكلمة الغاء وحدها يرجع للبداية', () => {
  const { db, biz, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد');
  assert.match(say(db, sessionId, 'إلغاء'), /ألغيت الحجز الجاري/);
  assert.strictEqual(bookings(db, biz).length, 0);
});

test('سؤال جانبي داخل خطوة الدكتور يجاوب مرة وحدة ويرجع للخطوة', () => {
  const { db, sessionId } = fixture({ insurance: 'نتعامل مع بوبا وتكافل الراجحي.' });
  say(db, sessionId, 'أبغى موعد تنظيف');
  const side = say(db, sessionId, 'هل تقبلون تأمين بوبا؟');
  assert.match(side, /بوبا/, 'the insurance question went unanswered');
  assert.match(side, /اختر طبيب من القائمة/, 'the doctor step did not come back');
  assert.ok(!/تبغى أحجز لك موعد/.test(side), 'two questions back to back: ' + side);
  say(db, sessionId, '1');
  assert.match(say(db, sessionId, 'بكرة'), /اختر رقم الموعد/);
});

test('خدمة مو موجودة داخل الحجز ترجع لاختيار الخدمة بدل ما تعلق', () => {
  const { db, sessionId } = fixture();
  say(db, sessionId, 'أبغى موعد تنظيف');
  const reply = say(db, sessionId, 'كم سعر الزراعة؟');
  assert.match(reply, /ما عندنا زراعة الأسنان/);
  assert.match(reply, /أي خدمة من اللي عندنا تحب تحجز/);
  assert.ok(!/اختر طبيب/.test(reply), 'asked for a doctor for a service the clinic does not offer');
  assert.match(say(db, sessionId, 'تبييض'), /مع أي طبيب|أي يوم يناسبك/);
});

test('سؤال عن يوم واحد يجاوب دوامه', () => {
  const { db, sessionId } = fixture();
  assert.match(say(db, sessionId, 'متى تفتحون؟'), /أوقات الدوام/);
  const friday = say(db, sessionId, 'والجمعة؟');
  assert.match(friday, /الجمعة/);
  assert.ok(!/ما فهمت/.test(friday), 'a plain weekday question went blank: ' + friday);
});

test('"عندكم تبييض؟" سؤال سعر مو قائمة خدمات', () => {
  const { db, sessionId } = fixture();
  const reply = say(db, sessionId, 'طيب عندكم تبييض؟');
  assert.match(reply, /900 ريال/);
  assert.ok(!/هذي خدماتنا/.test(reply), 'a price question got the whole menu');
});

test('بعد التحويل، سؤال عادي بعده يترد عليه عادي وما يفتح تحويل تاني', () => {
  const { db, biz, sessionId } = fixture();
  say(db, sessionId, 'وش رايك في مباراة الهلال أمس؟');
  assert.match(say(db, sessionId, 'كم سعر التنظيف؟'), /200 ريال/);
  assert.strictEqual(handoffs(db, biz).length, 1, 'السؤال التاني فتح تحويل تاني');
});

test('سؤال عن حالة خاصة يتحول بسبب مكتوب بدل ما يخمّن', () => {
  const { db, biz, sessionId } = fixture();
  const reply = say(db, sessionId, 'هل تسوون تقويم للأطفال عمر 7 سنوات؟');
  assert.match(reply, /ما عندي معلومات/);
  const rows = handoffs(db, biz);
  assert.strictEqual(rows.length, 1, 'no handoff for a case the bot cannot answer');
  assert.match(String(rows[0].reason), /حالة خاصة/);
});
