'use strict';
// Creates the demo data so the platform works the moment it starts.
// Usage: npm run seed   (add --reset to wipe and rebuild)

const fs = require('fs');
const path = require('path');
const { open } = require('./src/db');
const { nowParts, addDays, weekdayOf } = require('./src/lib/time');
const { getSlots } = require('./src/lib/booking');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = process.env.DB_PATH || path.join(DATA_DIR, 'botstudio.db');

if (process.argv.includes('--reset')) {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = DB_FILE + suffix;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  console.log('تم حذف قاعدة البيانات القديمة.');
}

const db = open(DB_FILE);

if (db.prepare('SELECT COUNT(*) c FROM businesses').get().c > 0 && !process.argv.includes('--force')) {
  console.log('البيانات موجودة بالفعل. لو تبغى تعيد من الأول: npm run reset');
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

console.log('');
console.log('تم تجهيز البيانات التجريبية:');
console.log('  عيادة الابتسامة (الرياض)  — الرقم التسلسلي BS-100001 — جوال 0112345678');
console.log('  عيادة لمسة للجلدية (جدة)  — الرقم التسلسلي BS-100002 — جوال 0122345678');
if (b1) console.log('  حجز تجريبي: ' + b1);
if (b2) console.log('  حجز تجريبي: ' + b2);
console.log('  إجازة مسجلة: ' + holiday + ' (د. خالد الشمري)');
console.log('');
