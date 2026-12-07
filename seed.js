'use strict';
// Creates the demo data so the platform works the moment it starts.
// Usage: npm run seed   (add --reset to wipe and rebuild)

const fs = require('fs');
const path = require('path');
const { open } = require('./src/db');
const { nowParts, addDays, weekdayOf, toMinutes } = require('./src/lib/time');
const { getSlots } = require('./src/lib/booking');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = process.env.DB_PATH || path.join(DATA_DIR, 'botstudio.db');

if (process.argv.includes('--reset')) {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = DB_FILE + suffix;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  console.log('Old database deleted.');
}

const db = open(DB_FILE);

// The launchers call this on every start with --if-empty: it seeds a database
// that holds no clinic, and on every later run it says so and exits 0. A
// database file that exists with an empty schema must never block the data.
const IF_EMPTY = process.argv.includes('--if-empty');
const existing = db.prepare('SELECT COUNT(*) c FROM businesses').get().c;
if (IF_EMPTY && existing > 0) {
  console.log('Seed: ' + existing + ' clinic(s) already in the database, nothing to do.');
  process.exit(0);
}
if (existing > 0 && !process.argv.includes('--force')) {
  console.log('Data already exists. To rebuild from scratch: npm run reset');
  process.exit(0);
}

function addClinic(data) {
  const serial = data.serial;
  const info = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(data.name, data.slug, data.city, data.address, data.phone, data.whatsapp,
    data.timezone || 'Asia/Riyadh', data.currency || 'SAR', serial, data.bot_name || 'سارة', null);
  return info.lastInsertRowid;
}

function addService(businessId, name, price, duration, sort) {
  return db.prepare('INSERT INTO services (business_id, name, price, duration_minutes, sort) VALUES (?, ?, ?, ?, ?)')
    .run(businessId, name, price, duration, sort).lastInsertRowid;
}

function addDoctor(businessId, name, specialty, ranges) {
  const id = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(businessId, name, specialty).lastInsertRowid;
  const ins = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (const r of ranges) ins.run(id, r[0], r[1], r[2]);
  return id;
}

const weekdays = [0, 1, 2, 3, 4]; // Sunday - Thursday

/* ----- clinic 1: the demo dental clinic ----- */
const c1 = addClinic({
  name: 'عيادة الابتسامة',
  slug: 'alibtisama',
  city: 'الرياض',
  address: 'حي النخيل، طريق الملك فهد',
  phone: '0112345678',
  whatsapp: '966501234567',
  bot_name: 'سارة',
  serial: 'BS-100001',
});

const s1 = addService(c1, 'تنظيف الأسنان', 200, 30, 1);
const s2 = addService(c1, 'حشو ضرس', 350, 45, 2);
const s3 = addService(c1, 'تبييض الأسنان', 900, 60, 3);
addService(c1, 'كشف واستشارة', 100, 20, 4);
addService(c1, 'استشارة تقويم', 150, 30, 5);

const d1 = addDoctor(c1, 'د. نورة العتيبي', 'تقويم وتجميل أسنان',
  weekdays.flatMap((wd) => [[wd, '09:00', '13:00'], [wd, '16:00', '21:00']]).concat([[6, '10:00', '14:00']]));
const d2 = addDoctor(c1, 'د. خالد الشمري', 'علاج جذور وأعصاب',
  weekdays.map((wd) => [wd, '10:00', '18:00']));

db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
  .run(c1, 'أم عبدالله', '966501234567');
db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
  .run(c1, 'أبو سعد', '966555987654');

/* ----- clinic 2: a second tenant, to prove isolation ----- */
const c2 = addClinic({
  name: 'عيادة لمسة للجلدية',
  slug: 'lamsa',
  city: 'جدة',
  address: 'حي الروضة، شارع الأمير سلطان',
  phone: '0122345678',
  whatsapp: '966555111222',
  bot_name: 'لمى',
  serial: 'BS-100002',
});
addService(c2, 'تنظيف بشرة', 300, 45, 1);
addService(c2, 'جلسة ليزر', 500, 30, 2);
addService(c2, 'استشارة جلدية', 150, 20, 3);
addDoctor(c2, 'د. ريم القحطاني', 'جلدية وتجميل', weekdays.map((wd) => [wd, '10:00', '18:00']));
db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
  .run(c2, 'منى', '966555111222');

/* ----- a holiday and two existing bookings, so slots look real ----- */
const today = nowParts('Asia/Riyadh').date;
let holiday = addDays(today, 3);
while (weekdayOf(holiday) === 5) holiday = addDays(holiday, 1);
db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, ?, ?, ?)')
  .run(c1, d2, holiday, 'إجازة رسمية');

const service1 = db.prepare('SELECT * FROM services WHERE id = ?').get(s1);
function bookNextFree(doctorId, serviceId, dayOffset, name, phone) {
  for (let i = 1; i < 20; i++) {
    const date = addDays(today, dayOffset + i);
    const slots = getSlots(db, { businessId: c1, doctorId, date, durationMinutes: service1.duration_minutes });
    if (slots.length > 2) {
      const slot = slots[1];
      const svc = db.prepare('SELECT * FROM services WHERE id = ?').get(serviceId);
      db.prepare(
        `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', 'portal')`
      ).run(c1, doctorId, serviceId, name, phone, `${date} ${slot.time}`, `${date} ${slot.end}`);
      return `${date} ${slot.time}`;
    }
  }
  return null;
}
const b1 = bookNextFree(d1, s1, 0, 'سعد الحربي', '0551112233');
const b2 = bookNextFree(d1, s3, 0, 'منال الدوسري', '0554445566');

// Patient records for the demo bookings, so the patients page isn't empty on
// the first run.
const crm = require('./src/lib/crm');
for (const row of db.prepare('SELECT business_id, patient_name, patient_phone FROM bookings').all()) {
  crm.ensureCustomer(db, row.business_id, { name: row.patient_name, phone: row.patient_phone });
}

/* ----- phase 2: knowledge bases, a persona, and version history ----- */
const knowledge = require('./src/lib/knowledge');
const personas = require('./src/lib/personas');
const botconfig = require('./src/lib/botconfig');

const kb1 = knowledge.createBase(db, c1, { name: 'سياسات العيادة', description: 'التأمين، الإلغاء، وكل اللي يتكرر على الاستقبال' });
knowledge.addEntry(db, kb1.id, c1, { kind: 'qa', question: 'هل تقبلون تأمين بوبا؟', answer: 'نعم، نقبل بوبا وفروعها، وتحتاج بطاقة التأمين قبل الموعد.' });
knowledge.addEntry(db, kb1.id, c1, { kind: 'qa', question: 'كم مدة جلسة التقويم؟', answer: 'جلسة التقويم 45 دقيقة، والمراجعة كل شهر.' });
knowledge.addEntry(db, kb1.id, c1, {
  kind: 'note', title: 'سياسة الإلغاء',
  body: 'الإلغاء قبل الموعد 4 ساعات مجاني. الإلغاء المتأخر أو عدم الحضور يتكرر مرتين، وبعدها نطلب تأكيد قبل كل موعد.',
});
knowledge.addEntry(db, kb1.id, c1, {
  kind: 'text', title: 'تعليمات ما بعد التنظيف',
  body: 'بعد التنظيف: تجنب الأكل الصلب ساعتين، استخدم فرشاة ناعمة، وإذا استمر الحساسية أكثر من يومين كلمنا.',
});
knowledge.setLinked(db, kb1.id, c1, true);

const kb2 = knowledge.createBase(db, c1, { name: 'أسئلة عن التقويم الشفاف', description: 'تفاصيل تخص التقويم فقط' });
knowledge.addEntry(db, kb2.id, c1, { kind: 'note', title: 'الدفع', body: 'التقويم الشفاف يُدفع على 3 دفعات، أول دفعة عند التركيب.' });

// A base for the second clinic, to show the two clinics never mix.
const kbOther = knowledge.createBase(db, c2, { name: 'سياسات الليزر', description: 'خاص بعيادة لمسة' });
knowledge.addEntry(db, kbOther.id, c2, { kind: 'note', title: 'قبل الليزر', body: 'ما نعمل ليزر على بشرة متهيجة، ونطلب صورة حديثة قبل الجلسة.' });
knowledge.setLinked(db, kbOther.id, c2, true);

personas.create(db, c1, {
  name: 'سارة الودودة', bot_name: 'سارة', tone: 'ودود', dialect: 'خليجي',
  greeting: 'حياك الله في عيادة الابتسامة، أنا سارة. كيف أقدر أساعدك؟', reply_length: 'قصير', use_emoji: '1',
});
personas.create(db, c1, {
  name: 'نورة الرسمية', bot_name: 'نورة', tone: 'رسمي', dialect: 'فصحى',
  greeting: 'السلام عليكم ورحمة الله، عيادة الابتسامة ترحب بكم. كيف نخدمكم؟', reply_length: 'متوسط', use_emoji: '0', shared: '1',
});
personas.create(db, c2, {
  name: 'لمى المرحة', bot_name: 'لمى', tone: 'مرح', dialect: 'إماراتي',
  greeting: 'هلا والله، أنا لمى من عيادة لمسة. شو تحب تحجز اليوم؟', reply_length: 'قصير', use_emoji: '1',
});

// Two saved versions so the history page has something real to restore.
botconfig.saveConfig(db, c1, { tone: 'مرح', reply_length: 'متوسط', handoff_after: 2 }, 'فريق العيادة');
botconfig.saveConfig(db, c1, { tone: 'ودود', reply_length: 'قصير', bot_notes: 'ما نحجز لأطفال أقل من 6 سنوات بدون موافقة ولي الأمر. التأمين ما نتعامل معه في المحادثة، الاستقبال يتحقق.' }, 'فريق العيادة');

/* ----- phase 3: WhatsApp channel, a WhatsApp conversation, automations ----- */
const channels = require('./src/lib/channels');
const botLib = require('./src/lib/bot');

channels.save(db, c1, 'whatsapp', {
  phone_number_id: '109876543210123',
  waba_id: '998877665544332',
  access_token: 'EAAG-SEED-DEMO-TOKEN-NOT-REAL',
  verify_token: 'bot-studio-verify',
  status: 'off',
});

// A WhatsApp conversation, so the inbox shows the channel and its filter works.
const wa = botLib.createSession(db, c1);
db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = '966555000111', customer_name = 'محمد العتيبي' WHERE id = ?").run(wa);
botLib.addMessage(db, wa, 'user', 'السلام عليكم، أبغى موعد تنظيف بكرة الصباح');
botLib.addMessage(db, wa, 'bot', 'وعليكم السلام ورحمة الله، حياك الله في عيادة الابتسامة. عندنا بكرة 9:00 ص و9:30 ص و10:00 ص، أي وقت يناسبك؟');
botLib.addMessage(db, wa, 'user', 'خذ لي 10:00 ص');
botLib.addMessage(db, wa, 'bot', 'تم حجز تنظيف الأسنان بكرة 10:00 ص. ننتظرك، ولو احتجت تغيير الموعد كلمنا.');
db.prepare("UPDATE chat_sessions SET status = 'done', handled_at = datetime('now', '-3 hours') WHERE id = ?").run(wa);
// Backdate the customer's messages so they sit before the conversation closed.
db.prepare("UPDATE chat_messages SET created_at = datetime('now', '-4 hours') WHERE session_id = ? AND role = 'user'").run(wa);

// A visit from two days ago, so the review request has a real target.
const pastDay = addDays(today, -2);
db.prepare(
  `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
   VALUES (?, ?, ?, 'ريم الشهري', '966555000444', ?, ?, 'confirmed', 'chat')`
).run(c1, d1, s1, pastDay + ' 11:00', pastDay + ' 11:30');
require('./src/lib/crm').ensureCustomer(db, c1, { name: 'ريم الشهري', phone: '966555000444' });

// A second WhatsApp thread that still needs a human.
const wa2 = botLib.createSession(db, c1);
db.prepare("UPDATE chat_sessions SET channel = 'whatsapp', customer_phone = '966555000222', customer_name = 'نورة الدوسري' WHERE id = ?").run(wa2);
botLib.addMessage(db, wa2, 'user', 'حوّلني لموظف، موعدي تأخر أمس');
botLib.addMessage(db, wa2, 'bot', 'أعتذر منك، حوّلت طلبك لفريق الاستقبال وهم بيكلمونك في أقرب وقت.');

// Automations: a follow-up ready to fire, a review request, and quiet hours.
const automationsLib = require('./src/lib/automations');
automationsLib.ensureDefaults(db, c1);
automationsLib.save(db, c1, 'followup', { enabled: '1', delay_minutes: 60, template: automationsLib.KIND_MAP.followup.template });
automationsLib.save(db, c1, 'review', { enabled: '1', delay_minutes: 120, template: automationsLib.KIND_MAP.review.template });
db.prepare("UPDATE businesses SET quiet_start = '22:00', quiet_end = '07:00', review_link = 'https://g.page/r/alibtisama/review' WHERE id = ?").run(c1);

/* ----- phase 4: subscriptions, invoices, and campaigns ----- */
const plansLib = require('./src/lib/plans');
const campaignsLib = require('./src/lib/campaigns');
const crmLib = require('./src/lib/crm');

// عيادة الابتسامة: خطة النمو، نشطة، فاتورة مدفوعة وأخرى مستحقة.
plansLib.setPlan(db, c1, 'growth', 'المالك');
const firstDue = plansLib.invoices(db, c1).find((row) => row.status === 'due');
if (firstDue) plansLib.markPaid(db, c1, firstDue.id, 'تحويل بنكي 8842 — الراجحي', 'المالك');
plansLib.createInvoice(db, c1, { planKey: 'growth' });

// عيادة لمسة: تبقى على التجربة (١٤ يوم بدون بطاقة).
plansLib.get(db, c2);

// مرضى بوسم "أطفال" حتى تكون شرائح الحملة حقيقية، وواحد طالب إلغاء.
const kids = [
  ['سارة القرني', '0557000111', 'أطفال'],
  ['عبدالله الحربي', '0557000222', 'أطفال'],
  ['لمى الشهري', '0557000333', 'أطفال'],
  ['فيصل الدوسري', '0557000444', 'أطفال, تقويم'],
  ['نوف العنزي', '0557000555', 'تقويم'],
];
for (const [name, phone, tags] of kids) {
  const row = crmLib.ensureCustomer(db, c1, { name, phone });
  if (row && row.id) db.prepare('UPDATE customers SET tags = ? WHERE id = ?').run(tags, row.id);
}
campaignsLib.optOut(db, c1, '0557000333', 'كتب "إلغاء" على واتساب');

// حملة حقيقية أُرسلت، وحملة مسودة جاهزة للتعديل.
const sentCampaign = campaignsLib.create(db, c1, {
  name: 'تذكير بتنظيف الأسنان',
  message: 'هلا {{name}}، عندنا مواعيد فاضية هذا الأسبوع لتنظيف الأسنان في {{clinic}}. تحب نحجز لك؟',
  tag: 'أطفال',
}, 'أم عبدالله');
campaignsLib.create(db, c1, {
  name: 'مرضى التقويم — مراجعة',
  message: 'هلا {{name}}، مراجعة التقويم حقك قربت. نحجز لك في {{clinic}}؟',
  tag: 'تقويم',
}, 'أم عبدالله');

/* ----- phase 5: two weeks of activity so the reports have something real ----- */
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const names = ['سارة', 'عبدالله', 'لمى', 'فيصل', 'نوف', 'ريم', 'محمد', 'هند', 'سعد', 'منال'];
const servicesAll = db.prepare('SELECT id, name, price FROM services WHERE business_id = ? ORDER BY id').all(c1);
const addSess = db.prepare('INSERT INTO chat_sessions (id, business_id, customer_phone, customer_name, channel, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
const addMsg = db.prepare('INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, ?, ?, ?)');
const addHandoff = db.prepare("INSERT INTO handoffs (business_id, session_id, question, status, created_at) VALUES (?, ?, 'سؤال عن التأمين', 'closed', ?)");
const addBooking = db.prepare(
  `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
);

for (let d = 13; d >= 0; d--) {
  const day = addDays(today, -d);
  const count = 1 + Math.floor(Math.random() * 3);
  for (let i = 0; i < count; i++) {
    const hour = 9 + Math.floor(Math.random() * 9);
    const minute = Math.floor(Math.random() * 60);
    const at = day + ' ' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0') + ':00';
    const id = 'seed-s-' + d + '-' + i;
    const phone = '9665550' + String(10000 + Math.floor(Math.random() * 89999));
    addSess.run(id, c1, phone, pick(names), i % 4 === 0 ? 'whatsapp' : 'chat', i % 3 === 0 ? 'done' : 'open', at);
    addMsg.run(id, 'user', 'السلام عليكم، أبغى موعد', at);
    addMsg.run(id, 'bot', 'وعليكم السلام، حياك الله. أي خدمة تحتاج؟', day + ' ' + String(hour).padStart(2, '0') + ':' + String(Math.min(59, minute + 2)).padStart(2, '0') + ':00');
    if (i === 1 && d % 3 === 0) addHandoff.run(c1, id, at);
  }
  const visits = d % 2 === 0 ? 2 : 1;
  for (let v = 0; v < visits; v++) {
    const service = pick(servicesAll);
    const hour = 8 + v;
    const start = day + ' ' + String(hour).padStart(2, '0') + ':00';
    const status = d === 3 && v === 0 ? 'canceled' : d === 6 && v === 0 ? 'no_show' : 'confirmed';
    addBooking.run(c1, d2, service.id, pick(names), '9665550' + String(10000 + Math.floor(Math.random() * 89999)), start, day + ' ' + String(hour).padStart(2, '0') + ':30', status, start);
  }
}

(async () => {
  const out = await campaignsLib.send(db, c1, sentCampaign.id, {});
  console.log('');
  console.log('Demo data is ready:');
console.log('  Clinic 1 (Riyadh) - serial BS-100001 - phone 0112345678');
console.log('  Clinic 2 (Jeddah) - serial BS-100002 - phone 0122345678');
if (b1) console.log('  Sample booking: ' + b1);
if (b2) console.log('  Sample booking: ' + b2);
console.log('  Holiday saved: ' + holiday);
console.log('  Campaign: ' + (out && out.ok ? 'sent to ' + out.sent + ', skipped ' + out.skipped : 'not sent'));
console.log('');
})();

/* ---------------------------------------------------------------------------
   The platform layer's demo data: more clinics, their week of bookings, the
   review queue, support tickets and activation serials. Without this the
   owner's screens open on two rows and empty space, which reads as unfinished.
   Everything here is built from each clinic's own services and doctors, so the
   numbers on every screen agree with each other.
   --------------------------------------------------------------------------- */

// How busy a Gulf clinic is by weekday: strong after the weekend, thin on
// Thursday evening, and quiet on Friday when most clinics are shut.
function weekdayLoad(weekday) {
  return [1.2, 1.1, 1.0, 0.85, 0.6, 0.15, 0.8][weekday] == null ? 0.6 : [1.2, 1.1, 1.0, 0.85, 0.6, 0.15, 0.8][weekday];
}

let CLINIC_PROFILES = [];

function seedPlatform(db) {
  const today = nowParts('Asia/Riyadh').date;
  // Every clinic here is a different business: its own hours, its own prices,
  // its own doctors, its own pace. Identical rows across clinics are what make
  // a demo look generated, so the differences are in the data, not the styling.
  // priceFactor scales that clinic's menu off the vertical's base price, and
  // volume is roughly how many conversations it gets on a busy day.
  const clinics = [
    {
      name: 'عيادة النخبة لطب الأسنان', city: 'الرياض', district: 'العليا', vertical: 'clinic',
      plan: 'pro', status: 'active', serial: 'BS-4821', priceFactor: 1.35, volume: 6, staff: 'أ. ريم الحربي',
      doctors: [['د. مشعل الحربي', 'زراعة أسنان'], ['د. أسماء الشهري', 'تقويم']],
      ranges: [[0, '10:00', '14:00'], [0, '17:00', '22:00'], [1, '10:00', '14:00'], [1, '17:00', '22:00'],
        [2, '10:00', '14:00'], [2, '17:00', '22:00'], [3, '10:00', '14:00'], [3, '17:00', '22:00'],
        [4, '10:00', '14:00'], [4, '17:00', '22:00'], [6, '11:00', '20:00']],
    },
    {
      name: 'مركز جلدي للعناية بالبشرة', city: 'جدة', district: 'الروضة', vertical: 'derma',
      plan: 'pro', status: 'active', serial: 'BS-5127', priceFactor: 1.1, volume: 4, staff: 'أ. هند العسيري',
      doctors: [['د. غادة المطيري', 'جلدية'], ['د. ريم السبيعي', 'تجميل جلد']],
      ranges: [[0, '11:00', '21:00'], [1, '11:00', '21:00'], [2, '11:00', '21:00'], [3, '11:00', '21:00'],
        [4, '11:00', '21:00'], [6, '12:00', '20:00']],
    },
    {
      name: 'عيادة ريان للأسنان', city: 'الرياض', district: 'النرجس', vertical: 'clinic',
      plan: 'starter', status: 'active', serial: 'BS-5301', priceFactor: 0.75, volume: 3, staff: 'أ. نوف الدوسري',
      doctors: [['د. ريان الشمري', 'أسنان عام'], ['د. نوف العتيبي', 'أسنان أطفال']],
      ranges: [[0, '09:00', '13:00'], [0, '16:00', '21:00'], [1, '09:00', '13:00'], [1, '16:00', '21:00'],
        [2, '09:00', '13:00'], [2, '16:00', '21:00'], [3, '09:00', '13:00'], [3, '16:00', '21:00'],
        [4, '09:00', '13:00']],
    },
    {
      name: 'عيادة الشفاء لطب الأسنان', city: 'جدة', district: 'الحمراء', vertical: 'clinic',
      plan: 'starter', status: 'active', serial: 'BS-5440', priceFactor: 0.9, volume: 2, staff: 'أ. سلوى العمري',
      doctors: [['د. سامي الزهراني', 'أسنان عام'], ['د. هدى القحطاني', 'علاج جذور']],
      ranges: [[0, '08:00', '14:00'], [1, '08:00', '14:00'], [2, '08:00', '14:00'], [3, '08:00', '14:00'],
        [4, '08:00', '14:00'], [6, '08:00', '14:00']],
    },
    {
      name: 'مركز لمسة الجمال', city: 'الدمام', district: 'الشاطئ', vertical: 'beauty',
      plan: 'starter', status: 'trial', serial: 'BS-5512', priceFactor: 1.2, volume: 3, staff: 'أ. جواهر الدوسري',
      doctors: [['أ. جواهر الدوسري', 'خبيرة تجميل'], ['أ. سارة العنزي', 'عناية بالبشرة']],
      ranges: [[0, '12:00', '22:00'], [1, '12:00', '22:00'], [2, '12:00', '22:00'], [3, '12:00', '22:00'],
        [4, '12:00', '22:00'], [5, '14:00', '22:00'], [6, '12:00', '22:00']],
    },
    {
      name: 'عيادة بسمة للأسنان', city: 'الخبر', district: 'الراكة', vertical: 'clinic',
      plan: 'starter', status: 'active', serial: 'BS-5601', priceFactor: 0.85, volume: 5, staff: 'أ. عبدالله المطيري',
      doctors: [['د. عبدالله المطيري', 'أسنان عام'], ['د. لمى الغامدي', 'تقويم']],
      ranges: [[0, '09:30', '13:30'], [0, '16:30', '21:30'], [1, '09:30', '13:30'], [1, '16:30', '21:30'],
        [2, '09:30', '13:30'], [2, '16:30', '21:30'], [3, '09:30', '13:30'], [3, '16:30', '21:30'],
        [4, '09:30', '13:30'], [6, '10:00', '18:00']],
    },
    {
      name: 'مركز صحة الجلد', city: 'مكة', district: 'العزيزية', vertical: 'derma',
      plan: 'growth', status: 'active', serial: 'BS-5714', priceFactor: 0.8, volume: 4, staff: 'أ. فيصل الدعجاني',
      doctors: [['د. هند العسيري', 'جلدية'], ['د. بدر السهلي', 'ليزر']],
      ranges: [[0, '10:00', '20:00'], [1, '10:00', '20:00'], [2, '10:00', '20:00'], [3, '10:00', '20:00'],
        [4, '10:00', '20:00'], [5, '16:00', '21:00'], [6, '10:00', '20:00']],
    },
    {
      name: 'عيادة الأمل للأسنان', city: 'المدينة', district: 'قباء', vertical: 'clinic',
      plan: 'starter', status: 'stopped', serial: 'BS-5802', priceFactor: 0.7, volume: 0, staff: 'أ. ماجد الغامدي',
      doctors: [['د. ماجد الغامدي', 'أسنان عام']],
      ranges: [[0, '09:00', '21:00'], [1, '09:00', '21:00'], [2, '09:00', '21:00'], [3, '09:00', '21:00']],
    },
  ];
  CLINIC_PROFILES = clinics;
  const exists = db.prepare('SELECT 1 FROM businesses WHERE serial = ?');
  const insertBiz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting, vertical)
     VALUES (?, ?, ?, ?, ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة', ?, ?)`
  );
  const insertSub = db.prepare('INSERT OR IGNORE INTO subscriptions (business_id, plan_key, status, trial_ends_at) VALUES (?, ?, ?, ?)');
  const insertService = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes, description, sort) VALUES (?, ?, ?, ?, ?, ?)');
  const insertDoctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)');
  const insertDocHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  const insertStaff = db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)');
  const insertBooking = db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const servicesByVertical = {
    clinic: [['كشف وتشخيص', 150, 30], ['تنظيف وتلميع', 350, 45], ['حشو تجميلي', 450, 60], ['تبييض الأسنان', 1200, 90], ['تقويم شفاف (استشارة)', 0, 30], ['علاج عصب', 900, 90]],
    derma: [['استشارة جلدية', 200, 30], ['ليزر الوجه الكامل', 900, 60], ['تنظيف بشرة عميق', 450, 60], ['بلازما للشعر', 700, 45], ['فيلر شفايف', 1500, 45]],
    beauty: [['استشارة تجميل', 150, 30], ['تنظيف بشرة', 250, 45], ['ميزوثيرابي', 800, 60], ['ليزر إزالة شعر', 400, 30]],
  };
  const patients = ['أحمد المطيري', 'نورة القحطاني', 'سلطان الحربي', 'هند العسيري', 'عبدالله الشمري', 'منى الدوسري', 'فهد الدعجاني', 'ريم السبيعي', 'ماجد الغامدي', 'لمى الزهراني', 'خالد العتيبي', 'سمر الزهراني'];
  const openers = ['السلام عليكم، أبغى موعد كشف', 'أبغى أحجز تنظيف بكرة الصبح', 'كم سعر تبييض الأسنان؟',
    'ألغيت موعدي أمس، أبغى أعيد الحجز', 'هل تقبلون تأمين بوبا؟', 'أبغى أكلم المسؤولة',
    'متى أقرب موعد عندكم؟', 'أبغى أأكد موعد الأحد', 'وكم ياخذ وقت الزراعة؟', 'أبغى موعد مع د. سارة'];

  for (const clinic of clinics) {
    if (exists.get(clinic.serial)) continue;
    const info = insertBiz.run(
      clinic.name, clinic.serial.toLowerCase(), clinic.city, clinic.district,
      '011' + String(2000000 + Math.floor(Math.random() * 7999999)),
      '9665' + String(10000000 + Math.floor(Math.random() * 89999999)),
      clinic.serial, 'أهلاً بك في ' + clinic.name + '، كيف نقدر نخدمك؟', clinic.vertical
    );
    const id = info.lastInsertRowid;
    insertSub.run(id, clinic.plan, clinic.status, clinic.status === 'trial' ? addDays(today, 9) : null);
    db.prepare("INSERT OR REPLACE INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', ?)")
      .run(id, clinic.status === 'stopped' ? 'off' : 'connected');

    const menu = servicesByVertical[clinic.vertical] || servicesByVertical.clinic;
    // The same menu at this clinic's own prices, rounded to the nearest 5 SAR
    // the way a price list actually reads.
    const services = menu.map(([name, base, duration], index) => {
      const price = Math.round((base * clinic.priceFactor) / 5) * 5;
      return { id: insertService.run(id, name, price, duration, '', index).lastInsertRowid, price, duration };
    });
    const doctors = clinic.doctors.map(([name, specialty]) => {
      const doctorId = insertDoctor.run(id, name, specialty).lastInsertRowid;
      for (const [weekday, start, end] of clinic.ranges) insertDocHours.run(doctorId, weekday, start, end);
      return doctorId;
    });
    insertStaff.run(id, clinic.staff, '9665' + String(20000000 + Math.floor(Math.random() * 8999999)), 'staff');

    // Conversations, so the owner's list has a real "last activity" and a bot
    // health number instead of a dash. Most get an answer; one in twelve does
    // not, which is what a health figure below 100% should mean.
    if (clinic.status !== 'stopped') {
      const seedNum = Number(String(clinic.serial).replace(/\D/g, '')) || 0;
      for (let c = 0; c < 9; c++) {
        const sessionId = 'seed-' + clinic.serial + '-' + c;
        const at = new Date(Date.now() - (c * 7 + 1) * 3600000).toISOString().slice(0, 19).replace('T', ' ');
        const name = patients[(c * 3 + seedNum) % patients.length];
        const phone = '9665' + String(50000000 + c * 137 + id);
        db.prepare("INSERT OR IGNORE INTO chat_sessions (id, business_id, customer_name, customer_phone, channel, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'whatsapp', ?, ?, ?)")
          .run(sessionId, id, name, phone, c === 8 ? 'needs' : 'open', at, at);
        db.prepare("INSERT INTO chat_messages (session_id, role, body, channel, status, created_at) VALUES (?, 'user', ?, 'whatsapp', 'received', ?)")
          .run(sessionId, openers[(c + seedNum) % openers.length], at);
        if (c !== 8) {
          db.prepare("INSERT INTO chat_messages (session_id, role, body, channel, status, created_at) VALUES (?, 'bot', ?, 'whatsapp', 'sent', ?)")
            .run(sessionId, 'وعليكم السلام، أبشر. عندنا مواعيد بكرة الساعة ١٠ و١١، أيها يناسبك؟', at);
        }
      }
    }

    if (clinic.status !== 'stopped') {
      for (let offset = -2; offset <= 4; offset++) {
        const day = addDays(today, offset);
        const count = Math.max(1, Math.round(clinic.volume * weekdayLoad(weekdayOf(day))));
        const openings = clinic.ranges.filter((r) => r[0] === weekdayOf(day)).map((r) => Number(r[1].slice(0, 2)));
        for (let n = 0; n < count; n++) {
          const service = services[(n + offset + 7) % services.length];
          const doctor = doctors[n % doctors.length];
          const hour = openings.length ? openings[n % openings.length] + n : 9 + n * 2;
          const start = day + ' ' + String(hour).padStart(2, '0') + ':00';
          const endMinutes = hour * 60 + service.duration;
          const end = day + ' ' + String(Math.floor(endMinutes / 60)).padStart(2, '0') + ':' + String(endMinutes % 60).padStart(2, '0');
          const status = offset < 0 ? 'confirmed'
            : offset === 0 && n === count - 1 ? 'pending'
              : offset === 2 && n === 0 ? 'cancelled'
                : offset === 3 && n === 1 ? 'pending' : 'confirmed';
          insertBooking.run(id, doctor, service.id, patients[(n + offset + 12) % patients.length],
            '9665' + String(30000000 + Math.floor(Math.random() * 8999999)), start, end, status, n % 3 === 0 ? 'chat' : 'staff');
        }
      }
    }
  }

  if (!db.prepare('SELECT 1 FROM review_requests LIMIT 1').get()) {
    const list = db.prepare('SELECT id, name FROM businesses ORDER BY id').all();
    const pick = (index) => list[index % list.length];
    // Each request carries the structured change it asks for, so approving it
    // applies something real instead of only recording a decision.
    const requests = [
      [pick(0), 'hours', 'تعديل ساعات العمل', 'الخميس: 9:00 ص – 6:00 م ← 9:00 ص – 9:00 م', '9:00 ص – 6:00 م', '9:00 ص – 9:00 م', 'high', 'أ. ريم الحربي',
        { weekday: 4, is_open: 1, start_time: '09:00', end_time: '21:00' }],
      [pick(1), 'price', 'تعديل سعر خدمة', 'ليزر الوجه الكامل: 900 ← 1,100 ر.س', '900 ر.س', '1,100 ر.س', 'normal', 'أ. هند العسيري',
        { service_name: 'ليزر الوجه الكامل', price: 1100 }],
      [pick(2), 'service', 'إضافة خدمة', 'زراعة سن واحدة · 3,500 ر.س · 120 د', 'غير موجودة', '3,500 ر.س · 120 د', 'normal', 'د. ريان الشمري',
        { name: 'زراعة سن واحدة', price: 3500, duration_minutes: 120 }],
      [pick(4), 'customization', 'طلب تخصيص كامل للردود', 'فتح محرر الردود للعميل', 'مغلق', 'مفتوح للعميل', 'high', 'أ. هند العسيري',
        { customization_open: 1 }],
    ];
    const insertReview = db.prepare(
      `INSERT INTO review_requests (business_id, kind, title, summary, before_text, after_text, impact, requested_by, status, priority, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    );
    for (const [biz, kind, title, summary, before, after, priority, who, payload] of requests) {
      insertReview.run(biz.id, kind, title + ' · ' + biz.name, summary, before, after,
        'يُطبَّق على المنشأة فور الموافقة، ويحدّث البوت ردوده مباشرة.', who, priority, JSON.stringify(payload || {}));
    }
    db.prepare(
      `INSERT INTO review_requests (business_id, kind, title, summary, before_text, after_text, requested_by, status, decided_by, decided_at)
       VALUES (?, 'doctor', 'تعديل اسم الطبيب', 'د. سامي ← د. سامي الحربي', 'د. سامي', 'د. سامي الحربي', 'د. سامي الحربي', 'approved', 'مالك المنصة', datetime('now', '-1 day'))`
    ).run(pick(3).id);
  }

  if (!db.prepare('SELECT 1 FROM tickets LIMIT 1').get()) {
    const list = db.prepare('SELECT id, name FROM businesses ORDER BY id').all();
    const pick = (index) => list[index % list.length];
    const tickets = [
      [pick(4), 'TK-1042', 'ساعات العمل في الخميس', 'open', 'high', 'أ. هند العسيري'],
      [pick(5), 'TK-1041', 'البوت ما يرد على الأرقام الدولية', 'open', 'high', 'أ. سارة'],
      [pick(2), 'TK-1040', 'فاتورة نوفمبر', 'open', 'normal', 'د. ريان'],
      [pick(4), 'TK-1039', 'طلب تخصيص كامل للردود', 'review', 'high', 'أ. هند العسيري'],
      [pick(3), 'TK-1038', 'شكر وتقدير', 'closed', 'low', 'د. سامي'],
    ];
    const insertTicket = db.prepare(
      'INSERT INTO tickets (code, business_id, subject, status, priority, opened_by, assignee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insertMessage = db.prepare('INSERT INTO ticket_messages (ticket_id, role, author, body, created_at) VALUES (?, ?, ?, ?, ?)');
    const hoursAgo = (hours) => new Date(Date.now() - hours * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    for (const [biz, code, subject, status, priority, who] of tickets) {
      const id = insertTicket.run(code, biz.id, subject, status, priority, who, 'أنت', hoursAgo(26), hoursAgo(22)).lastInsertRowid;
      insertMessage.run(id, 'in', who + ' · ' + biz.name, 'السلام عليكم، ' + subject + ' — نحتاج توضيحاً قبل نكمل.', hoursAgo(26));
      insertMessage.run(id, 'out', 'أنت (الدعم)', 'وعليكم السلام، وصلنا طلبكم وهو قيد المتابعة. بنرجع لكم اليوم بجواب واضح.', hoursAgo(24));
      if (status !== 'closed') insertMessage.run(id, 'in', who + ' · ' + biz.name, 'شكراً، بانتظار الرد.', hoursAgo(22));
    }
  }

  if (!db.prepare('SELECT 1 FROM serials LIMIT 1').get()) {
    const insertSerial = db.prepare(
      'INSERT INTO serials (serial, plan_key, note, status, business_id, contact_name, contact_phone, contact_email, city, created_by, redeemed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insertSerial.run('BS-9001', 'starter', 'دفعة أولى', 'unused', null, null, null, null, null, 'مالك المنصة', null);
    insertSerial.run('BS-9002', 'growth', 'معرض الرياض', 'unused', null, null, null, null, null, 'مالك المنصة', null);
    insertSerial.run('BS-9003', 'pro', 'عميل سابق', 'unused', null, null, null, null, null, 'مالك المنصة', null);
    const redeemed = db.prepare('SELECT id, name, city FROM businesses ORDER BY id LIMIT 2').all();
    for (const biz of redeemed) {
      insertSerial.run('BS-' + (9100 + biz.id), 'starter', 'تم التسليم', 'redeemed', biz.id, biz.name,
        '9665' + String(40000000 + biz.id), 'clinic' + biz.id + '@example.sa', biz.city, 'مالك المنصة',
        new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 19).replace('T', ' '));
    }
  }
}


/* ---------------------------------------------------------------------------
   Two months of bookings for every clinic, and two weeks ahead. The platform
   screens show trends, the clinic panel shows a week and a month; without a
   real history those charts and lists have nothing in them, and a short list
   over blank space reads as unfinished. Slots are deterministic and inserted
   with OR IGNORE, so running the seed twice cannot double-book a slot.
   --------------------------------------------------------------------------- */
function seedHistory(db) {
  const today = nowParts('Asia/Riyadh').date;
  const insert = db.prepare(
    `INSERT OR IGNORE INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const patients = ['أحمد المطيري', 'نورة القحطاني', 'سلطان الحربي', 'هند العسيري', 'عبدالله الشمري',
    'منى الدوسري', 'فهد الدعجاني', 'ريم السبيعي', 'ماجد الغامدي', 'لمى الزهراني', 'خالد العتيبي',
    'سمر الزهراني', 'ريم الشهري', 'عمر الأنصاري', 'جواهر القحطاني', 'بدر السهلي'];
  const pad = (n) => String(n).padStart(2, '0');
  const businesses = db.prepare('SELECT * FROM businesses ORDER BY id').all();
  let added = 0;
  for (const biz of businesses) {
    const services = db.prepare('SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(biz.id);
    const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(biz.id);
    if (!services.length || !doctors.length) continue;
    for (let offset = -55; offset <= 13; offset++) {
      const day = addDays(today, offset);
      if (weekdayOf(day) === 5) continue;
      const perDay = 2 + (Math.abs(offset) % 3);
      // One doctor cannot be in two places at once, so each day is packed in
      // order: a booking starts after the previous one on that doctor's day
      // ends, whatever the service length is.
      const lastEnd = new Map();
      for (let n = 0; n < perDay; n++) {
        const service = services[(Math.abs(offset) + n * 2) % services.length];
        const doctor = doctors[n % doctors.length];
        const key = doctor.id + ':' + day;
        const earliest = 10 * 60 + n * 2 * 60;
        // The clinic's own bookings (made earlier in the seed) come first: this
        // history fills the gaps around them, it never sits on top of them.
        const busy = db.prepare(
          "SELECT start_at, end_at FROM bookings WHERE doctor_id = ? AND start_at LIKE ? AND status IN ('confirmed', 'pending')"
        ).all(doctor.id, day + ' %').map((row) => [toMinutes(row.start_at.slice(11, 16)), toMinutes(row.end_at.slice(11, 16))]);
        let startMinutes = Math.max(earliest, lastEnd.get(key) || 0);
        let endMinutes = startMinutes + service.duration_minutes;
        let guard = 0;
        while (guard++ < 60 && busy.some(([from, to]) => startMinutes < to && endMinutes > from)) {
          startMinutes += 15;
          endMinutes = startMinutes + service.duration_minutes;
        }
        if (endMinutes > 20 * 60) continue;
        lastEnd.set(key, endMinutes);
        const clock = (m) => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
        const start = day + ' ' + clock(startMinutes);
        const end = day + ' ' + clock(endMinutes);
        const patient = patients[(Math.abs(offset) * 3 + n) % patients.length];
        // Past slots stay "confirmed": that is the only word this product uses
        // for a booked slot, and the reports count it. A few are cancelled or
        // missed so the cancellation rate is a real number.
        const status = offset < 0
          ? (n === 0 && Math.abs(offset) % 9 === 0 ? 'cancelled'
            : (n === 1 && Math.abs(offset) % 13 === 0 ? 'no_show' : 'confirmed'))
          : offset === 0 ? 'confirmed'
            : (offset <= 2 && n === perDay - 1 ? 'pending' : 'confirmed');
        const info = insert.run(biz.id, doctor.id, service.id, patient,
          '9665' + String(10000000 + ((Math.abs(offset) * 31 + n * 7 + biz.id) % 89999999)).slice(0, 8),
          start, end, status, offset < 0 ? 'chat' : 'chat');
        added += info.changes || 0;
      }
    }
  }
  return added;
}


/* ---------------------------------------------------------------------------
   Six weeks of conversations for every clinic. The bookings history gives the
   charts their booking line; without conversations the other line is one spike
   on the day the demo was seeded, which reads as a product nobody uses. Same
   weekly rhythm as the bookings, the patient's own words on one side and the
   bot's answer on the other. Ids are deterministic, so a second run adds
   nothing.
   --------------------------------------------------------------------------- */
function seedConversationHistory(db) {
  const today = nowParts('Asia/Riyadh').date;
  const pad = (n) => String(n).padStart(2, '0');
  const insertSession = db.prepare(
    `INSERT OR IGNORE INTO chat_sessions (id, business_id, customer_name, customer_phone, channel, status, created_at, updated_at, handled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertMessage = db.prepare(
    'INSERT INTO chat_messages (session_id, role, body, channel, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const patients = ['أحمد المطيري', 'نورة القحطاني', 'سلطان الحربي', 'هند العسيري', 'عبدالله الشمري',
    'منى الدوسري', 'فهد الدعجاني', 'ريم السبيعي', 'ماجد الغامدي', 'لمى الزهراني', 'خالد العتيبي',
    'سمر الزهراني', 'ريم الشهري', 'عمر الأنصاري', 'جواهر القحطاني', 'بدر السهلي'];
  const asks = [
    'السلام عليكم، أبغى موعد', 'كم سعر التنظيف؟', 'هل عندكم موعد بكرة الصبح؟',
    'هل تقبلون تأمين بوبا؟', 'أبغى ألغي موعدي وأعيده', 'متى أقرب موعد عندكم؟',
    'أبغى موعد مع دكتورة', 'هل تفتحون الجمعة؟',
  ];
  const answers = [
    'وعليكم السلام، حياك الله. عندنا بكرة ١٠:٠٠ و١١:٣٠، أيها يناسبك؟',
    'السعر يختلف حسب الجلسة، أقدر أحجز لك كشف وأوضح لك كل شي قبل.',
    'أبشر، عندنا فاضي بكرة الصبح. تحب الصبح ولا بعد العصر؟',
    'التأمين يتحقق منه الاستقبال قبل الموعد، أقدر أحجز لك وأحولك لهم.',
    'تم إلغاء الموعد. تحب نعيد الحجز نفس الأسبوع؟',
    'أقرب موعد فاضي بكرة ١١:٣٠، وبعده الخميس ٥:٠٠ م.',
    'أكيد، أي دكتورة تفضل؟',
    'الجمعة عندنا إجازة، السبت من ١٠:٠٠ صباحاً.',
  ];

  // Clinics seeded before this function existed (the two flagship demo tenants)
  // are not in the profile list, so they get the same treatment at a middling
  // volume instead of being left with a single day of conversations.
  const known = new Set(CLINIC_PROFILES.map((row) => row.serial));
  const profiles = CLINIC_PROFILES.concat(
    db.prepare('SELECT serial, name FROM businesses ORDER BY id').all()
      .filter((row) => !known.has(row.serial))
      .map((row) => ({ serial: row.serial, volume: 4 }))
  );

  let added = 0;
  for (const profile of profiles) {
    const biz = db.prepare('SELECT id FROM businesses WHERE serial = ?').get(profile.serial);
    if (!biz || profile.status === 'stopped') continue;
    if (db.prepare('SELECT 1 FROM chat_sessions WHERE id LIKE ? LIMIT 1').get('seed-c-' + biz.id + '-%')) continue;
    for (let offset = -41; offset <= 0; offset++) {
      const day = addDays(today, offset);
      const count = Math.round(profile.volume * weekdayLoad(weekdayOf(day)));
      for (let n = 0; n < count; n++) {
        const hour = 9 + ((n * 2 + Math.abs(offset)) % 11);
        const minute = (n * 17 + 7) % 60;
        const at = day + ' ' + pad(hour) + ':' + pad(minute) + ':00';
        const id = 'seed-c-' + biz.id + '-' + offset + '-' + n;
        // Only today and yesterday still need a human; everything older closed.
        const open = offset > -2 && (n + Math.abs(offset)) % 5 === 0;
        const info = insertSession.run(id, biz.id,
          patients[(n * 5 + Math.abs(offset)) % patients.length],
          '9665' + String(10000000 + ((Math.abs(offset) * 37 + n * 11 + biz.id) % 89999999)).slice(0, 8),
          'whatsapp', open ? 'needs' : 'done', at, at, open ? null : at);
        if (!info.changes) continue;
        added += 1;
        insertMessage.run(id, 'user', asks[(n + Math.abs(offset)) % asks.length], 'whatsapp', 'received', at);
        if (!open) {
          insertMessage.run(id, 'bot', answers[(n + Math.abs(offset)) % answers.length], 'whatsapp', 'sent', at);
        }
      }
    }
  }
  return added;
}

if (!db.prepare('SELECT COUNT(*) c FROM tickets').get().c) {
  seedPlatform(db);
  console.log('Platform demo data: clinics, bookings, review queue, tickets, serials.');
}

// History runs after the clinics exist, and is idempotent (every slot is
// inserted with OR IGNORE), so a database from an earlier version gets topped
// up instead of staying thin.
const historyAdded = seedHistory(db);
if (historyAdded) console.log('Booking history: ' + historyAdded + ' bookings across two months and two weeks ahead.');

const conversationsAdded = seedConversationHistory(db);
if (conversationsAdded) console.log('Conversation history: ' + conversationsAdded + ' conversations across six weeks.');

