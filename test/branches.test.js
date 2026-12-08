'use strict';
// الفروع: نفس العيادة في أكتر من مكان. كل فرع منشأة لوحدها، وبياخد نسخة من
// الخدمات والأطباء وساعات العمل، وحجوزاته منفصلة تماماً عن الفرع التاني.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const booking = require('../src/lib/booking');
const branches = require('../src/lib/branches');
const { nowParts, addDays } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const today = nowParts(TZ).date;
const start = addDays(today, 1);
const NOW = { date: today, time: '07:00' };

function fixture() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial)
     VALUES ('عيادة الفروع', 'branches', 'الرياض', '0111111111', '966500000001', 'Asia/Riyadh', 'SAR', 'BS-960101')`
  ).run().lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'أسنان').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  return { db, biz, service, doctor };
}

test('الفرع الجديد بياخد الخدمات والأطباء وساعات العمل', () => {
  const { db, biz, service } = fixture();
  const out = branches.create(db, biz, { name: 'فرع العليا', city: 'الرياض', address: 'شارع العليا' });
  assert.equal(out.ok, true);
  const services = db.prepare('SELECT * FROM services WHERE business_id = ?').all(out.id);
  assert.equal(services.length, 1);
  assert.equal(services[0].name, 'تنظيف الأسنان');
  assert.equal(services[0].price, 200);
  const doctors = db.prepare('SELECT * FROM doctors WHERE business_id = ?').all(out.id);
  assert.equal(doctors.length, 1);
  const hours = db.prepare('SELECT * FROM doctor_hours WHERE doctor_id = ?').all(doctors[0].id);
  assert.equal(hours.length, 7);
  assert.notEqual(doctors[0].id, service); // الفرع طبيب جديد مش نفس صف الأصل
});

test('القائمة بترجع الفرع الرئيسي الأول وبعده الفروع', () => {
  const { db, biz } = fixture();
  branches.create(db, biz, { name: 'فرع العليا' });
  branches.create(db, biz, { name: 'فرع النخيل' });
  const rows = branches.list(db, biz);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].id, biz);
  assert.equal(rows[0].parent_id, null);
  assert.deepEqual(rows.slice(1).map((r) => r.name).sort(), ['فرع العليا', 'فرع النخيل']);
  // ومن أي فرع، القائمة بترجع نفس المجموعة
  assert.equal(branches.list(db, rows[1].id).length, 3);
});

test('نفس الوقت متاح في فرعين في نفس اللحظة، والحجز ما بيتلخبطش', () => {
  const { db, biz, doctor } = fixture();
  const out = branches.create(db, biz, { name: 'فرع العليا' });
  const branchDoctor = db.prepare('SELECT * FROM doctors WHERE business_id = ?').get(out.id);
  const branchService = db.prepare('SELECT * FROM services WHERE business_id = ?').get(out.id);
  const first = booking.createBooking(db, {
    businessId: biz, doctorId: doctor, serviceId: db.prepare('SELECT id FROM services WHERE business_id = ?').get(biz).id,
    patientName: 'محمد', patientPhone: '0551234567', date: start, time: '10:00', nowOverride: NOW,
  });
  const second = booking.createBooking(db, {
    businessId: out.id, doctorId: branchDoctor.id, serviceId: branchService.id,
    patientName: 'سارة', patientPhone: '0559876543', date: start, time: '10:00', nowOverride: NOW,
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  // ونفس الفرع في نفس الوقت بيترفض
  const clash = booking.createBooking(db, {
    businessId: out.id, doctorId: branchDoctor.id, serviceId: branchService.id,
    patientName: 'خالد', patientPhone: '0551112223', date: start, time: '10:00', nowOverride: NOW,
  });
  assert.equal(clash.ok, false);
  assert.equal(clash.error, 'slot_unavailable');
});

test('الفرع بيتفتح من الحساب اللي بيملكه بس', () => {
  const { db, biz } = fixture();
  const out = branches.create(db, biz, { name: 'فرع العليا' });
  const stranger = db.prepare(
    `INSERT INTO businesses (name, slug, city, serial) VALUES ('عيادة تانية', 'other', 'جدة', 'BS-960102')`
  ).run().lastInsertRowid;
  assert.equal(branches.inGroup(db, biz, out.id), true);
  assert.equal(branches.inGroup(db, out.id, biz), true);
  assert.equal(branches.inGroup(db, biz, stranger), false);
  assert.equal(branches.isMain(db, biz), true);
  assert.equal(branches.isMain(db, out.id), false);
});

test('كل فرع بياخد سلَج وسيريال مختلفين', () => {
  const { db, biz } = fixture();
  const a = branches.create(db, biz, { name: 'فرع العليا' });
  const b = branches.create(db, biz, { name: 'فرع النخيل' });
  assert.notEqual(a.slug, b.slug);
  assert.notEqual(a.serial, b.serial);
  assert.notEqual(a.serial, db.prepare('SELECT serial FROM businesses WHERE id = ?').get(biz).serial);
});

test('فرع من غير اسم ما بيتعملش', () => {
  const { db, biz } = fixture();
  const out = branches.create(db, biz, { name: '   ' });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'no_name');
  assert.equal(branches.list(db, biz).length, 1);
});

/* ------------------------------- the setting ---------------------------- */

const bot = require('../src/lib/bot');

test('طريقة الفروع بتتحفظ على حساب العيادة، والفرع بيقراها', () => {
  const { db, biz } = fixture();
  const branch = branches.create(db, biz, { name: 'فرع العليا' });
  assert.equal(branches.modeOf(db, biz), 'separate');
  assert.equal(branches.setMode(db, branch.id, 'one_number').ok, true);
  assert.equal(branches.modeOf(db, biz), 'one_number');
  assert.equal(branches.modeOf(db, branch.id), 'one_number');
  assert.equal(branches.setMode(db, biz, 'nonsense').ok, false);
  assert.equal(branches.modeOf(db, biz), 'one_number');
});

test('رقم واحد وفروع: البوت بيسأل أي فرع قبل الخدمة', () => {
  const { db, biz } = fixture();
  branches.create(db, biz, { name: 'فرع العليا', city: 'الرياض' });
  branches.create(db, biz, { name: 'فرع النخيل', city: 'الرياض' });
  branches.setMode(db, biz, 'one_number');
  const sessionId = bot.createSession(db, biz);
  const ask = bot.handleMessage(db, sessionId, 'أبغى أحجز تنظيف').replies.join('\n');
  assert.match(ask, /أي فرع/);
  assert.match(ask, /فرع العليا/);
  assert.match(ask, /فرع النخيل/);
  const next = bot.handleMessage(db, sessionId, '2').replies.join('\n');
  assert.doesNotMatch(next, /أي فرع/);
  // الخدمة اللي قالها قبل السؤال ما بتضيع
  assert.match(next, /تنظيف الأسنان/);
  const state = JSON.parse(db.prepare('SELECT state FROM chat_sessions WHERE id = ?').get(sessionId).state);
  const branch = db.prepare("SELECT id FROM businesses WHERE name = 'فرع العليا'").get();
  assert.equal(state.branchId, branch.id);
});

test('كل فرع برقمه: ما بيسألش عن الفرع', () => {
  const { db, biz } = fixture();
  branches.create(db, biz, { name: 'فرع العليا' });
  const sessionId = bot.createSession(db, biz);
  const reply = bot.handleMessage(db, sessionId, 'أبغى أحجز تنظيف').replies.join('\n');
  assert.doesNotMatch(reply, /أي فرع/);
});
