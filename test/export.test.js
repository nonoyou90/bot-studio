'use strict';
// The one-file export. What matters most is that a clinic's file never carries
// another clinic's rows, and that a person opening it months later can tell
// what it is.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const exporter = require('../src/lib/exporter');

function clinics() {
  const db = open(':memory:');
  const make = (name, slug, serial, phone) => {
    const id = db.prepare(
      `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
       VALUES (?, ?, 'الرياض', '0112345678', ?, 'Asia/Riyadh', 'SAR', ?, 'سارة')`
    ).run(name, slug, phone, serial).lastInsertRowid;
    db.prepare('INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, ?, ?, ?)').run(id, 'مريض ' + slug, phone, phone);
    db.prepare('INSERT INTO services (business_id, name, price) VALUES (?, ?, 100)').run(id, 'خدمة ' + slug);
    db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(id, 'دكتور ' + slug);
    return id;
  };
  return { db, a: make('عيادة أ', 'xa', 'BS-800001', '966501110001'), b: make('عيادة ب', 'xb', 'BS-800002', '966501110002') };
}

test('التصدير: كل حاجة العيادة عايزاها، وما فيه ولا سطر من عيادة تانية', () => {
  const { db, a, b } = clinics();
  const file = exporter.all(db, a, { clinic: 'عيادة أ', date: '2026-12-08' });
  for (const title of ['المرضى', 'الحجوزات', 'الخدمات', 'الأطباء', 'سجل الأتمتة']) {
    assert.ok(file.includes('## ' + title), 'section missing: ' + title);
  }
  assert.ok(file.includes('966501110001'), 'the clinic\'s own patient is in the file');
  assert.ok(!file.includes('966501110002'), 'another clinic\'s patient is not');
  assert.ok(!file.includes('xb'), 'nothing from the other clinic at all');
  assert.ok(file.split('\r\n')[0].includes('عيادة أ') && file.split('\r\n')[0].includes('2026-12-08'),
    'the first line says what the file is and the date it was taken');
});

test('التصدير: خلية فيها فاصلة أو علامة تنصيص أو سطر جديد ما تكسرش الملف', () => {
  assert.equal(exporter.cell('الشمري, هند'), '"الشمري, هند"');
  assert.equal(exporter.cell('قال "تم"'), '"قال ""تم"""');
  assert.equal(exporter.cell('سطر\nتاني'), '"سطر\nتاني"');
  assert.equal(exporter.cell(null), '');
  assert.equal(exporter.cell(120), '120');
});

test('التصدير: الأعداد بتطابق اللي جوّه الملف سطر بسطر', () => {
  const { db, a } = clinics();
  const counts = exporter.counts(db, a);
  assert.deepEqual(counts, { patients: 1, bookings: 0, services: 1, doctors: 1, automation_log: 0 });
  const lines = exporter.all(db, a, { clinic: 'عيادة أ', date: '2026-12-08' }).split('\r\n');
  const start = lines.indexOf('## المرضى');
  assert.ok(lines[start + 1].startsWith('الاسم'), 'header row follows the section title');
  assert.ok(lines[start + 2].includes('مريض xa'), 'one patient row, matching the count');
  assert.equal(lines[start + 3], '', 'the section ends with a blank line');
});
