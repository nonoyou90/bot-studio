'use strict';
// Tests for the daily operations layer: the inbox, patient records, and the
// clinic scope that keeps one clinic's staff away from another clinic's data.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const crm = require('../src/lib/crm');
const staff = require('../src/lib/staff');
const { createBooking } = require('../src/lib/booking');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);

function addClinic(db, name, serial, phone) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(name, serial.toLowerCase(), 'الرياض', phone, phone, TZ, 'SAR', serial, 'سارة').lastInsertRowid;
  const serviceId = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctorId = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)')
    .run(id, 'د. نورة العتيبي').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctorId, wd, '09:00', '12:00');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)').run(id, 'الاستقبال', phone);
  return { id, serviceId, doctorId, serial, phone };
}

// Two clinics, so every scoping claim is tested against a real second clinic.
function fixture() {
  const db = open(':memory:');
  const a = addClinic(db, 'عيادة الابتسامة', 'BS-100001', '0112345678');
  const b = addClinic(db, 'عيادة لمسة', 'BS-100002', '0122345678');
  return { db, a, b };
}

function patientSays(db, businessId, text, phone) {
  const sessionId = bot.createSession(db, businessId);
  if (phone) {
    db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(phone, sessionId);
  }
  bot.addMessage(db, sessionId, 'user', text);
  return sessionId;
}

/* ---------------- patient records ---------------- */

test('ملف المريض ينشأ مرة وحدة لكل جوال داخل العيادة', () => {
  const { db, a, b } = fixture();
  const first = crm.ensureCustomer(db, a.id, { name: 'محمد الجوهري', phone: '0555123456' });
  const second = crm.ensureCustomer(db, a.id, { name: 'محمد الجوهري', phone: '+966 55 512 3456' });
  assert.strictEqual(first.id, second.id, 'نفس الجوال بصيغة ثانية ما يكرر الملف');

  const otherClinic = crm.ensureCustomer(db, b.id, { name: 'محمد الجوهري', phone: '0555123456' });
  assert.notStrictEqual(otherClinic.id, first.id, 'نفس الجوال في عيادة ثانية = ملف جديد');
  assert.strictEqual(crm.customerFor(db, b.id, '0555123456').id, otherClinic.id);
});

test('الحجز ينشئ ملف المريض تلقائيًا', () => {
  const { db, a, b } = fixture();
  const result = createBooking(db, {
    businessId: a.id, doctorId: a.doctorId, serviceId: a.serviceId,
    patientName: 'سعد العتيبي', patientPhone: '0503334444', date: tomorrow, time: '09:00',
  });
  assert.strictEqual(result.ok, true, 'الحجز فشل: ' + result.error);
  assert.ok(result.customer, 'الحجز لازم يرجّع ملف المريض');

  const record = crm.customerFor(db, a.id, '0503334444');
  assert.strictEqual(record.name, 'سعد العتيبي');
  assert.strictEqual(crm.customerFor(db, b.id, '0503334444'), null, 'ما ينشئ ملف في عيادة ثانية');
});

test('ملف المريض يعرض زياراته ومحادثاته في عيادته بس', () => {
  const { db, a, b } = fixture();
  createBooking(db, {
    businessId: a.id, doctorId: a.doctorId, serviceId: a.serviceId,
    patientName: 'سعد العتيبي', patientPhone: '0503334444', date: tomorrow, time: '09:00',
  });
  patientSays(db, a.id, 'مرحبا', '0503334444');
  patientSays(db, b.id, 'مرحبا', '0503334444');

  const record = crm.customerFor(db, a.id, '0503334444');
  const data = crm.getCustomer(db, record.id, a.id);
  assert.strictEqual(data.visits.length, 1);
  assert.strictEqual(data.conversations.length, 1, 'محادثة العيادة الثانية ما تظهر');
});

test('تعديل ملف مريض عيادة ثانية مرفوض', () => {
  const { db, a, b } = fixture();
  const record = crm.ensureCustomer(db, a.id, { name: 'محمد', phone: '0555123456' });
  assert.strictEqual(crm.updateCustomer(db, record.id, b.id, { name: 'اختراق' }), null);
  assert.strictEqual(crm.getCustomer(db, record.id, b.id), null);
  assert.strictEqual(crm.updateCustomer(db, record.id, a.id, { notes: 'حساسية بنسلين' }).notes, 'حساسية بنسلين');
});

test('البحث في المرضى بالاسم والجوال داخل العيادة', () => {
  const { db, a, b } = fixture();
  crm.ensureCustomer(db, a.id, { name: 'منال الدوسري', phone: '0554445566' });
  crm.ensureCustomer(db, a.id, { name: 'سعد العتيبي', phone: '0503334444' });
  crm.ensureCustomer(db, b.id, { name: 'منال الدوسري', phone: '0554445566' });

  assert.strictEqual(crm.listCustomers(db, a.id, {}).length, 2);
  assert.strictEqual(crm.listCustomers(db, a.id, { q: 'منال' }).length, 1);
  assert.strictEqual(crm.listCustomers(db, a.id, { q: '0503' }).length, 1);
  assert.strictEqual(crm.listCustomers(db, b.id, { q: 'منال' }).length, 1);
  assert.strictEqual(crm.listCustomers(db, null, { q: 'منال' }).length, 2, 'المالك يشوف الكل');
});

/* ---------------- the inbox ---------------- */

test('المحادثات محصورة في عيادة الموظف', () => {
  const { db, a, b } = fixture();
  const mine = patientSays(db, a.id, 'مرحبا، كم سعر التنظيف؟');
  const theirs = patientSays(db, b.id, 'مرحبا، كم سعر التنظيف؟');

  const list = crm.listConversations(db, { businessId: a.id, tab: 'all' });
  assert.strictEqual(list.rows.length, 1);
  assert.strictEqual(list.rows[0].session_id, mine);
  assert.ok(!list.rows.some((row) => row.session_id === theirs));

  assert.strictEqual(crm.getConversation(db, theirs, a.id), null, 'ما يفتح محادثة عيادة ثانية');
  assert.ok(crm.getConversation(db, mine, a.id), 'يفتح محادثته');
  assert.ok(crm.getConversation(db, theirs, null), 'المالك يفتح أي محادثة');
});

test('الرسالة الأخيرة من المريض = يحتاج تدخلك، ورد البوت = تم', () => {
  const { db, a } = fixture();
  const sessionId = patientSays(db, a.id, 'أبغى موعد بكرة');

  let list = crm.listConversations(db, { businessId: a.id, tab: 'needs' });
  assert.strictEqual(list.rows.length, 1, 'رسالة المريض بدون رد تحتاج تدخل');
  assert.strictEqual(list.counts.needs, 1);

  bot.addMessage(db, sessionId, 'bot', 'أبشر، المواعيد المتاحة 9:00 و 9:30');
  list = crm.listConversations(db, { businessId: a.id, tab: 'needs' });
  assert.strictEqual(list.rows.length, 0, 'بعد رد البوت ما تحتاج تدخل');
  assert.strictEqual(crm.listConversations(db, { businessId: a.id, tab: 'done' }).rows.length, 1);
  assert.strictEqual(crm.listConversations(db, { businessId: a.id, tab: 'all' }).rows.length, 1);
});

test('طلب التحويل يظهر في التحتاج تدخلك حتى لو البوت رد', () => {
  const { db, a } = fixture();
  const sessionId = patientSays(db, a.id, 'أبغى أكلم موظف');
  bot.addMessage(db, sessionId, 'bot', 'تم تحويلك لفريق الاستقبال.');
  db.prepare('INSERT INTO handoffs (business_id, session_id, question, status) VALUES (?, ?, ?, ?)')
    .run(a.id, sessionId, 'العميل طلب موظف', 'open');

  const list = crm.listConversations(db, { businessId: a.id, tab: 'needs' });
  assert.strictEqual(list.rows.length, 1);
  assert.strictEqual(list.rows[0].needs, true);
  assert.ok(list.rows[0].open_handoff_id, 'التحويل مربوط بالمحادثة');
  assert.strictEqual(crm.openHandoffs(db, a.id).length, 1);
});

test('رد الموظف ينزل في المحادثة ويقفل التحويل', () => {
  const { db, a, b } = fixture();
  const sessionId = patientSays(db, a.id, 'عندي شكوى', '0555123456');
  db.prepare('INSERT INTO handoffs (business_id, session_id, question, status) VALUES (?, ?, ?, ?)')
    .run(a.id, sessionId, 'شكوى', 'open');

  assert.strictEqual(crm.addStaffReply(db, sessionId, b.id, 'رد من عيادة ثانية'), null, 'عيادة ثانية ما ترد');

  const result = crm.addStaffReply(db, sessionId, a.id, 'حياك الله، نعتذر ونعالج الموضوع حالًا.', 'أم عبدالله');
  assert.strictEqual(result.ok, true);

  const messages = db.prepare('SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(sessionId);
  assert.strictEqual(messages[messages.length - 1].role, 'staff', 'الرد ينزل في نفس المحادثة');
  assert.match(messages[messages.length - 1].body, /نعتذر/);

  assert.strictEqual(db.prepare('SELECT status FROM handoffs WHERE session_id = ?').get(sessionId).status, 'done');
  assert.strictEqual(db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionId).status, 'done');
  assert.strictEqual(crm.listConversations(db, { businessId: a.id, tab: 'needs' }).rows.length, 0);

  // المريض صار له ملف بمجرد ما رد الموظف
  assert.ok(crm.customerFor(db, a.id, '0555123456'));
});

test('إعادة المحادثة للبوت تفتحها من جديد', () => {
  const { db, a } = fixture();
  const sessionId = patientSays(db, a.id, 'مرحبا', '0555123456');
  crm.addStaffReply(db, sessionId, a.id, 'تم');
  assert.strictEqual(db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionId).status, 'done');

  assert.strictEqual(crm.backToBot(db, sessionId, a.id).ok, true);
  assert.strictEqual(db.prepare('SELECT status FROM chat_sessions WHERE id = ?').get(sessionId).status, 'open');
  assert.strictEqual(crm.backToBot(db, sessionId, 9999), null);
});

test('فلتر الدكتور والخدمة يضيّق القائمة على محادثات أصحاب الحجوزات', () => {
  const { db, a } = fixture();
  createBooking(db, {
    businessId: a.id, doctorId: a.doctorId, serviceId: a.serviceId,
    patientName: 'سعد العتيبي', patientPhone: '0503334444', date: tomorrow, time: '09:00',
  });
  patientSays(db, a.id, 'مرحبا', '0503334444');
  patientSays(db, a.id, 'مرحبا', '0559999999');

  const all = crm.listConversations(db, { businessId: a.id, tab: 'all' });
  assert.strictEqual(all.rows.length, 2);

  const byDoctor = crm.listConversations(db, { businessId: a.id, tab: 'all', doctorId: a.doctorId });
  assert.strictEqual(byDoctor.rows.length, 1);
  assert.strictEqual(byDoctor.rows[0].customer_phone, '0503334444');

  const byService = crm.listConversations(db, { businessId: a.id, tab: 'all', serviceId: a.serviceId });
  assert.strictEqual(byService.rows.length, 1);
});

test('البحث في المحادثات بالاسم أو الجوال', () => {
  const { db, a } = fixture();
  patientSays(db, a.id, 'مرحبا', '0503334444');
  patientSays(db, a.id, 'مرحبا', '0559999999');
  db.prepare("UPDATE chat_sessions SET customer_name = 'سعد العتيبي' WHERE customer_phone = '0503334444'").run();

  assert.strictEqual(crm.listConversations(db, { businessId: a.id, tab: 'all', q: 'سعد' }).rows.length, 1);
  assert.strictEqual(crm.listConversations(db, { businessId: a.id, tab: 'all', q: '0559' }).rows.length, 1);
  assert.strictEqual(crm.listConversations(db, { businessId: a.id, tab: 'all', q: 'ما فيه' }).rows.length, 0);
});

/* ---------------- staff login scope ---------------- */

test('دخول فريق العيادة يحدد العيادة من الرقم التسلسلي والجوال', () => {
  const { db, a, b } = fixture();
  const ok = staff.loginStaff(db, a.serial, a.phone);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.business.id, a.id, 'الموظف مربوط بعيادته');

  assert.strictEqual(staff.loginStaff(db, a.serial, b.phone).ok, false, 'جوال عيادة ثانية مرفوض');
  assert.strictEqual(staff.loginStaff(db, 'BS-999999', a.phone).ok, false, 'رقم تسلسلي غير موجود');
  assert.strictEqual(staff.loginStaff(db, b.serial, b.phone).business.id, b.id);
});

test('طلب التحويل من المحرك القديم ينشئ ملف المريض', () => {
  const { db, a } = fixture();
  const sessionId = patientSays(db, a.id, 'أبغى أكلم موظف', '0555123456');
  db.prepare("UPDATE chat_sessions SET customer_name = 'محمد' WHERE id = ?").run(sessionId);
  bot.handleMessage(db, sessionId, 'أبغى أكلم موظف من الاستقبال');

  const handoff = db.prepare('SELECT * FROM handoffs WHERE session_id = ?').get(sessionId);
  assert.ok(handoff, 'التحويل انسجل');
  const record = crm.customerFor(db, a.id, '0555123456');
  assert.ok(record, 'التحويل أنشأ ملف المريض');
  assert.strictEqual(record.name, 'محمد');
});
