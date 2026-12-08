'use strict';
const timeline = require('./timeline');
const automations = require('./automations');
// Everything the clinic owns, in one file Excel opens: one section at a time,
// each with its own header row, and a plain Arabic line at the top saying what
// the file is and when it was taken.

const SECTIONS = [
  {
    key: 'patients',
    title: 'المرضى',
    headers: ['الاسم', 'الجوال', 'تاريخ الميلاد', 'ملاحظات', 'تاريخ الإضافة'],
    rows: (db, b) => db.prepare(`SELECT name, phone, birth_date, notes, created_at FROM customers WHERE business_id = ? ORDER BY id`).all(b),
  },
  {
    key: 'bookings',
    title: 'الحجوزات',
    headers: ['الموعد', 'المريض', 'الجوال', 'الخدمة', 'الطبيب', 'الحالة', 'المصدر', 'ملاحظات', 'تاريخ الحجز'],
    rows: (db, b) => db.prepare(`
      SELECT b.start_at, b.patient_name, b.patient_phone, s.name AS service, d.name AS doctor,
             b.status, b.source, b.notes, b.created_at
      FROM bookings b
      LEFT JOIN services s ON s.id = b.service_id AND s.business_id = b.business_id
      LEFT JOIN doctors d ON d.id = b.doctor_id AND d.business_id = b.business_id
      WHERE b.business_id = ? ORDER BY b.start_at`).all(b).map((r) => [
      r.start_at, r.patient_name, r.patient_phone, r.service, r.doctor,
      // The file is read by the clinic's owner, not by the program: no codes.
      timeline.statusAr(r.status).label, timeline.sourceAr(r.source), r.notes, r.created_at,
    ]),
  },
  {
    key: 'services',
    title: 'الخدمات',
    headers: ['الخدمة', 'السعر', 'المدة بالدقائق', 'الوصف', 'مفعّلة'],
    rows: (db, b) => db.prepare(`SELECT name, price, duration_minutes, description, active FROM services WHERE business_id = ? ORDER BY sort, id`).all(b),
  },
  {
    key: 'doctors',
    title: 'الأطباء',
    headers: ['الطبيب', 'التخصص', 'مفعّل'],
    rows: (db, b) => db.prepare(`SELECT name, specialty, active FROM doctors WHERE business_id = ? ORDER BY id`).all(b),
  },
  {
    key: 'automation_log',
    title: 'سجل الأتمتة',
    headers: ['الوقت', 'النوع', 'المستلم', 'المرجع', 'الحالة', 'الخطأ', 'النص'],
    rows: (db, b) => db.prepare(`SELECT created_at, kind, target, ref, status, error, body FROM automation_log WHERE business_id = ? ORDER BY id`).all(b)
      .map((r) => [r.created_at, LOG_KIND[r.kind] || r.kind, r.target, r.ref, LOG_STATUS[r.status] || r.status, r.error, r.body]),
  },
];


// What the log's own two code columns say, in the words the clinic reads on the
// automations screen.
const LOG_STATUS = { pending: 'معلّقة', sent: 'أُرسلت', failed: 'فشلت' };
const LOG_KIND = automations.KINDS.reduce((out, kind) => Object.assign(out, { [kind.key]: kind.label }), {});

// One cell: quoted only when it has to be, quotes doubled inside.
function cell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function line(values) {
  return values.map(cell).join(',');
}

function counts(db, businessId) {
  const out = {};
  for (const section of SECTIONS) out[section.key] = section.rows(db, businessId).length;
  return out;
}

function all(db, businessId, meta = {}) {
  const clinic = meta.clinic || '';
  const date = meta.date || new Date().toISOString().slice(0, 10);
  const parts = [];
  parts.push(line([`ملف تصدير من Bot Studio لعيادة ${clinic}، اتاخد بتاريخ ${date}.`]));
  parts.push(line(['فيه كل بيانات العيادة: المرضى والحجوزات والخدمات والأطباء وسجل الأتمتة.']));
  parts.push('');
  for (const section of SECTIONS) {
    parts.push(line([`## ${section.title}`]));
    parts.push(line(section.headers));
    for (const row of section.rows(db, businessId)) {
      parts.push(line(Array.isArray(row) ? row : section.headers.map((_, i) => row[Object.keys(row)[i]])));
    }
    parts.push('');
  }
  return parts.join('\r\n');
}

module.exports = { all, counts, cell, SECTIONS };
