'use strict';
// The lapsed list is the second thing a clinic pays for after reminders, so the
// people on it must be people worth calling: not someone who cancelled, not
// someone who already has an appointment coming.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const lapsed = require('../src/lib/lapsed');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة أ', 'la', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-600001', 'سارة')`
  ).run().lastInsertRowid;
  const doctor = (name) => db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, name).lastInsertRowid;
  const service = (name) => db.prepare('INSERT INTO services (business_id, name, price) VALUES (?, ?, 100)').run(biz, name).lastInsertRowid;
  const patient = (name, phone) => db.prepare(
    'INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, ?, ?, ?)'
  ).run(biz, name, phone, phone).lastInsertRowid;
  const visit = (phone, start, status, doctorId, serviceId) => db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
     VALUES (?, ?, ?, 'مريض', ?, ?, ?, ?)`
  ).run(biz, doctorId, serviceId, phone, start, start, status);
  return { db, biz, doctor, service, patient, visit };
}

test('المنقطعين: الملغي بس واللي عنده موعد جاي واللي ما زار ولا مرة ما ينحسبوش', () => {
  const { db, biz, doctor, service, patient, visit } = clinic();
  const d = doctor('د. نورة');
  const s = service('تنظيف');
  patient('قديم', '966500000001');
  visit('966500000001', '2024-03-10 10:00:00', 'confirmed', d, s);
  patient('ملغي بس', '966500000002');
  visit('966500000002', '2024-04-10 10:00:00', 'cancelled', d, s);
  patient('ما حضر بس', '966500000003');
  visit('966500000003', '2024-04-11 10:00:00', 'no_show', d, s);
  patient('عنده موعد جاي', '966500000004');
  visit('966500000004', '2024-05-10 10:00:00', 'confirmed', d, s);
  visit('966500000004', '2027-01-10 10:00:00', 'confirmed', d, s);
  patient('لسه ما زار', '966500000005');

  const result = lapsed.list(db, biz, { since: '2026-06-01' });
  assert.deepEqual(result.rows.map((r) => r.name), ['قديم']);
  assert.equal(result.rows[0].visits, 1);
  assert.equal(result.rows[0].doctor, 'د. نورة');
  assert.equal(result.rows[0].service, 'تنظيف');
  assert.ok(result.rows[0].daysAway > 0);
});

test('المنقطعين: الأبعد أولاً، وعدد الزيارات من الزيارات اللي حصلت فعلاً', () => {
  const { db, biz, doctor, service, patient, visit } = clinic();
  const d = doctor('د. نورة');
  const s = service('تنظيف');
  patient('قريب', '966500000011');
  visit('966500000011', '2025-12-01 10:00:00', 'confirmed', d, s);
  patient('بعيد', '966500000012');
  visit('966500000012', '2023-01-05 10:00:00', 'confirmed', d, s);
  visit('966500000012', '2024-01-05 10:00:00', 'completed', d, s);
  visit('966500000012', '2024-02-05 10:00:00', 'cancelled', d, s);
  const rows = lapsed.list(db, biz, { since: '2026-06-01' }).rows;
  assert.deepEqual(rows.map((r) => r.name), ['بعيد', 'قريب']);
  assert.equal(rows[0].visits, 2, 'the cancelled visit is not counted as a visit');
});

test('المنقطعين: الفلتر بالطبيب والخدمة، والجملة بتقول مين بره الحساب', () => {
  const { db, biz, doctor, service, patient, visit } = clinic();
  const d1 = doctor('د. نورة');
  const d2 = doctor('د. خالد');
  const s1 = service('تنظيف');
  const s2 = service('تبييض');
  patient('عند نورة', '966500000021');
  visit('966500000021', '2024-01-05 10:00:00', 'confirmed', d1, s1);
  patient('عند خالد', '966500000022');
  visit('966500000022', '2024-01-06 10:00:00', 'confirmed', d2, s2);
  assert.deepEqual(lapsed.list(db, biz, { since: '2026-06-01', doctorId: d1 }).rows.map((r) => r.name), ['عند نورة']);
  assert.deepEqual(lapsed.list(db, biz, { since: '2026-06-01', serviceId: s2 }).rows.map((r) => r.name), ['عند خالد']);
  const result = lapsed.list(db, biz, { since: '2026-06-01' });
  const said = lapsed.sentence(result);
  assert.ok(said.includes('2026-06-01'), 'the sentence names the date the clinic picked');
  assert.ok(said.includes('ملغاة') && said.includes('ما حضروش'), 'the sentence says what it leaves out');
  assert.equal(result.rows.length, 2, 'the number on the screen is the list itself');
});

test('المنقطعين: التاريخ الافتراضي ستة أشهر لورا', () => {
  const { db, biz, doctor, service, patient, visit } = clinic();
  const d = doctor('د. نورة');
  const s = service('تنظيف');
  patient('قديم', '966500000031');
  visit('966500000031', '2020-01-05 10:00:00', 'confirmed', d, s);
  patient('حديث', '966500000032');
  const recent = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
  visit('966500000032', recent + ' 10:00:00', 'confirmed', d, s);
  const result = lapsed.list(db, biz);
  assert.equal(result.since, lapsed.monthsAgo(6));
  assert.deepEqual(result.rows.map((r) => r.name), ['قديم'], 'a visit last month is not lapsed');
});
