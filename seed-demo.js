'use strict';
// Demo data that looks like a clinic having a normal day, not an empty shell.
//
// One clinic, two doctors with working hours, four services with prices, twelve
// bookings across today and tomorrow, two overnight holds waiting for the desk,
// one pair of overlapping bookings for the conflicts screen, one patient on the
// waitlist, and one hold whose patient notice failed so the card shows the
// reason and the retry button.
//
//   npm run demo:seed            (wipes the local database and builds this)
//   node seed-demo.js --if-empty (only when the database is empty; start.bat uses this)

const fs = require('fs');
const path = require('path');
const { loadEnv } = require('./src/lib/env');
loadEnv();
const { open } = require('./src/db');
const booking = require('./src/lib/booking');
const waitlist = require('./src/lib/waitlist');
const { nowParts, addDays } = require('./src/lib/time');

const TZ = 'Asia/Riyadh';
const DB = process.env.DB_PATH || path.join(__dirname, 'data', 'botstudio.db');
const ifEmpty = process.argv.includes('--if-empty');

function stamp(msAgo) {
  return new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace('T', ' ');
}

function hasData(file) {
  try {
    const db = open(file);
    const row = db.prepare('SELECT count(*) c FROM businesses').get();
    db.close();
    return Number(row.c) > 0;
  } catch (err) {
    return false;
  }
}

if (ifEmpty && hasData(DB)) {
  console.log('Demo data already there — nothing to do.');
  process.exit(0);
}

for (const file of [DB, DB + '-wal', DB + '-shm']) {
  try { fs.rmSync(file, { force: true }); } catch (err) { /* not there */ }
}

let db = open(DB);
const today = nowParts(TZ).date;
const tomorrow = addDays(today, 1);

const biz = db.prepare(
  `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, bot_enabled)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
).run('عيادة الابتسامة', 'ibtsama-clinic', 'الرياض', 'حي النخيل، شارع التخصصي', '0112345678', '966501234567', TZ, 'SAR', 'BS-100001', 'سارة').lastInsertRowid;

const staffCols = db.prepare('pragma table_info(staff_contacts)').all().map((c) => c.name);
const addStaff = staffCols.includes('role')
  ? db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)')
  : db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)');
if (staffCols.includes('role')) {
  addStaff.run(biz, 'أم عبدالله', '0112345678', 'owner');
  addStaff.run(biz, 'سالم', '0501112233', 'reception');
  addStaff.run(biz, 'ريم', '0501112244', 'staff');
} else {
  addStaff.run(biz, 'أم عبدالله', '0112345678');
  addStaff.run(biz, 'سالم', '0501112233');
  addStaff.run(biz, 'ريم', '0501112244');
}

const doctors = [
  db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة العتيبي').lastInsertRowid,
  db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. خالد الشمري').lastInsertRowid,
];
const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
// The hours a clinic would actually give two doctors: shifts inside the clinic's
// opening hours, a short Saturday, and no Friday for anyone.
const SHIFTS = [
  { doctor: doctors[0], weekdays: [0, 1, 2, 3], start: '09:00', end: '19:00' },
  { doctor: doctors[0], weekdays: [4], start: '09:00', end: '18:00' },
  { doctor: doctors[0], weekdays: [6], start: '10:00', end: '14:00' },
  { doctor: doctors[1], weekdays: [0, 1, 2, 3], start: '10:00', end: '21:00' },
  { doctor: doctors[1], weekdays: [4], start: '10:00', end: '18:00' },
  { doctor: doctors[1], weekdays: [6], start: '14:00', end: '18:00' },
];
for (const shift of SHIFTS) {
  for (const weekday of shift.weekdays) hours.run(shift.doctor, weekday, shift.start, shift.end);
}

const services = {};
for (const s of [
  ['تنظيف الأسنان', 200, 30],
  ['حشو ضرس', 350, 45],
  ['تبييض الأسنان', 900, 60],
  ['استشارة', 100, 20],
]) {
  services[s[0]] = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, s[0], s[1], s[2]).lastInsertRowid;
}

const insert = db.prepare(
  `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
function add(doctorId, service, name, phone, day, time, status, hoursAgo, source) {
  const minutes = { 'تنظيف الأسنان': 30, 'حشو ضرس': 45, 'تبييض الأسنان': 60, 'استشارة': 20 }[service];
  const [h, m] = time.split(':').map(Number);
  const endMinutes = h * 60 + m + minutes;
  const end = String(Math.floor(endMinutes / 60)).padStart(2, '0') + ':' + String(endMinutes % 60).padStart(2, '0');
  return insert.run(biz, doctorId, services[service], name, phone,
    day + ' ' + time + ':00', day + ' ' + end + ':00', status, source || 'whatsapp', stamp((hoursAgo || 20) * 3600000)).lastInsertRowid;
}

// Today: a normal morning and afternoon.
add(doctors[0], 'تنظيف الأسنان', 'سارة العلي', '966500000111', today, '09:00', 'confirmed', 30);
add(doctors[1], 'تبييض الأسنان', 'محمد الزهراني', '966500000112', today, '11:00', 'confirmed', 28);
add(doctors[0], 'حشو ضرس', 'نوف السبيعي', '966500000113', today, '12:00', 'confirmed', 26);
add(doctors[1], 'استشارة', 'عبدالله الحربي', '966500000114', today, '14:00', 'confirmed', 24);
add(doctors[0], 'تنظيف الأسنان', 'لمى القحطاني', '966500000115', today, '16:30', 'confirmed', 20);
// Two overnight holds, still waiting for the desk.
add(doctors[1], 'تنظيف الأسنان', 'منى الدوسري', '966500000116', today, '18:00', 'pending', 2);
add(doctors[1], 'تنظيف الأسنان', 'ريم الشهري', '966500000117', tomorrow, '17:00', 'pending', 3);

// Tomorrow.
add(doctors[0], 'تنظيف الأسنان', 'فيصل العتيبي', '966500000118', tomorrow, '09:30', 'confirmed', 18);
add(doctors[1], 'تنظيف الأسنان', 'هند العمري', '966500000119', tomorrow, '11:00', 'confirmed', 16);
add(doctors[0], 'حشو ضرس', 'خالد المطيري', '966500000120', tomorrow, '12:30', 'confirmed', 14);
add(doctors[1], 'تبييض الأسنان', 'أمل الغامدي', '966500000121', tomorrow, '15:00', 'confirmed', 12);

// One hold whose patient could not be told: the card has to show the reason.
const noticeFailed = add(doctors[0], 'تنظيف الأسنان', 'بدر السالم', '966500000122', tomorrow, '18:30', 'pending', 8);
db.prepare('UPDATE bookings SET created_at = ? WHERE id = ?').run(stamp(8 * 3600000), noticeFailed);

// A pair of overlapping bookings, the kind a database from before the upgrade
// can already hold. Written with the guards off, then the guards come back.
db.exec('DROP TRIGGER IF EXISTS bookings_no_overlap_ins; DROP TRIGGER IF EXISTS bookings_no_overlap_upd');
add(doctors[0], 'تبييض الأسنان', 'عبدالرحمن الدوسري', '966500000123', tomorrow, '14:00', 'confirmed', 10);
add(doctors[0], 'تنظيف الأسنان', 'جواهر العنزي', '966500000124', tomorrow, '14:30', 'confirmed', 9);
db.close();
db = open(DB); // reopening runs the migrations, so both guards are back

// One patient waiting for a slot.
waitlist.addEntry(db, biz, {
  name: 'مها الشمري',
  phone: '966500000125',
  serviceId: services['تنظيف الأسنان'],
  doctorId: doctors[0],
  notes: 'تفضل الصباح',
  source: 'staff',
});

// Two conversations, so the inbox is not empty.
const sessions = [
  ['demo-session-1', 'سارة العلي', '966500000111', [
    ['user', 'السلام عليكم، كم سعر تنظيف الأسنان؟'],
    ['assistant', 'وعليكم السلام، تنظيف الأسنان 200 ريال وياخذ 30 دقيقة. تحبين أحجز لك؟'],
    ['user', 'ايوه أحجز لي بكرة الصباح'],
  ]],
  ['demo-session-2', 'محمد الزهراني', '966500000112', [
    ['user', 'عندكم موعد اليوم بعد العصر؟'],
    ['assistant', 'عندنا 4:30 م مع د. نورة. يناسبك؟'],
  ]],
];
for (const [id, name, phone, messages] of sessions) {
  db.prepare('INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone) VALUES (?, ?, ?, ?, ?)')
    .run(id, biz, '{}', name, phone);
  const msg = db.prepare('INSERT INTO chat_messages (session_id, role, body) VALUES (?, ?, ?)');
  for (const [role, body] of messages) msg.run(id, role, body);
}

// The failed notice is produced by the real code path, not by writing the
// columns by hand: the sender refuses because there is no approved template.
(async () => {
  const out = await booking.holdSweep(db, biz, { send: async () => ({ ok: false, error: 'no_template' }) });
  const counts = {
    bookings: db.prepare('SELECT count(*) c FROM bookings').get().c,
    pending: db.prepare("SELECT count(*) c FROM bookings WHERE status = 'pending'").get().c,
    conflicts: booking.conflictSummary(db, biz).open,
    waitlist: db.prepare('SELECT count(*) c FROM waitlist').get().c,
    noticeFailed: db.prepare('SELECT count(*) c FROM bookings WHERE hold_notice_attempts > 0 AND hold_notice_at IS NULL').get().c,
  };
  console.log('');
  console.log('  Demo data ready.');
  console.log('  clinic: ' + 'عيادة الابتسامة' + '  serial: BS-100001  phone: 0112345678');
  console.log('  bookings: ' + counts.bookings + '  (pending holds: ' + counts.pending + ')');
  console.log('  overlaps for the conflicts screen: ' + counts.conflicts);
  console.log('  waitlist entries: ' + counts.waitlist);
  console.log('  holds whose notice failed: ' + counts.noticeFailed + '  (warned: ' + out.warned.length + ')');
  console.log('');
  db.close();
})();
