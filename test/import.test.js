'use strict';
// Importing a clinic's own CSV. The plan is what the screen shows before a
// single row is written, so these tests read the plan as carefully as the write.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const importer = require('../src/lib/importer');

function clinics() {
  const db = open(':memory:');
  const make = (name, slug, serial) => db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  return { db, a: make('عيادة أ', 'ia', 'BS-700001'), b: make('عيادة ب', 'ib', 'BS-700002') };
}

test('الملف: فواصل وجداول و BOM وأسطر جوّه خلية', () => {
  assert.deepEqual(importer.parse('\ufeffالاسم,الجوال\r\nمنى,0501112223\r\n'), [['الاسم', 'الجوال'], ['منى', '0501112223']]);
  assert.deepEqual(importer.parse('name,phone\n"الشمري, هند","0501112223"\n'),
    [['name', 'phone'], ['الشمري, هند', '0501112223']]);
  assert.deepEqual(importer.parse('name;phone\nهند;0501112223\n'), [['name', 'phone'], ['هند', '0501112223']]);
  assert.deepEqual(importer.parse('name\tphone\nهند\t0501112223\n'), [['name', 'phone'], ['هند', '0501112223']]);
  assert.deepEqual(importer.parse('name\n"هند ""أم سعد"""\n'), [['name'], ['هند "أم سعد"']]);
});

test('العناوين بالعربي والإنجليزي، والعمود الناقص بيوقف الاستيراد', () => {
  const { db, a } = clinics();
  const ar = importer.plan(db, a, 'patients', 'الاسم,رقم الجوال,تاريخ الميلاد,ملاحظات\nهند,0501112223,05/12/1990,تحب المواعيد الصبح\n');
  assert.equal(ar.ok, true);
  assert.equal(ar.rows[0].status, 'add');
  assert.equal(ar.rows[0].birth_date, '1990-12-05');
  assert.equal(ar.rows[0].notes, 'تحب المواعيد الصبح');
  const en = importer.plan(db, a, 'patients', 'Patient Name,Mobile,Notes\nهند,0501112223,\n');
  assert.equal(en.ok, true, 'english headers map too');
  const missing = importer.plan(db, a, 'patients', 'الاسم\nهند\n');
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'missing_columns');
  assert.deepEqual(missing.missing, ['الجوال']);
});

test('الصفوف: الجديد والمكرر والغلط، وكل واحد بسببه', () => {
  const { db, a } = clinics();
  db.prepare("INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, 'قديمة', '966500000111', '500000111')").run(a);
  const out = importer.plan(db, a, 'patients', [
    'الاسم,الجوال',
    'هند,0501112223',
    'هند تاني,+966501112223',
    'قديمة,0500000111',
    'بلا رقم,',
    ',0501119999',
    'سعد,12345',
  ].join('\n'));
  assert.equal(out.ok, true);
  const byLine = new Map(out.rows.map((row) => [row.line, row]));
  assert.equal(byLine.get(2).status, 'add');
  assert.equal(byLine.get(3).status, 'duplicate');
  assert.match(byLine.get(3).reason, /نفس الملف/);
  assert.equal(byLine.get(4).status, 'duplicate');
  assert.match(byLine.get(4).reason, /موجود عند العيادة/);
  assert.equal(byLine.get(5).status, 'bad');
  assert.match(byLine.get(5).reason, /الجوال/);
  assert.equal(byLine.get(6).status, 'bad');
  assert.match(byLine.get(6).reason, /الاسم/);
  assert.equal(byLine.get(7).status, 'bad');
  assert.match(byLine.get(7).reason, /مش صحيح/);
  assert.deepEqual(out.counts, { total: 6, add: 1, duplicate: 2, bad: 3, marketing: 0 });
});

test('الأرقام بتتوحد بنفس الشكل اللي النظام بيستخدمه', () => {
  const { db, a } = clinics();
  const out = importer.plan(db, a, 'patients', 'الاسم,الجوال\nهند,+966 (50) 111-2223\nسعد,00966500000777\n');
  assert.equal(out.rows[0].phone, '966501112223');
  assert.equal(out.rows[0].phone_key, '501112223');
  assert.equal(out.rows[1].phone, '966500000777');
});

test('الكتابة: بيكتب اللي في الخطة بس، ومرة واحدة', () => {
  const { db, a } = clinics();
  const planned = importer.plan(db, a, 'patients', 'الاسم,الجوال\nهند,0501112223\nهند,0501112223\nسعد,0500000777\n');
  const first = importer.apply(db, a, 'patients', planned);
  assert.deepEqual(first, { added: 2, skipped: 1, granted: 0, held: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM customers WHERE business_id = ?').get(a).c, 2);
  const again = importer.plan(db, a, 'patients', 'الاسم,الجوال\nهند,0501112223\n');
  assert.equal(again.counts.add, 0);
  assert.deepEqual(importer.apply(db, a, 'patients', again), { added: 0, skipped: 1, granted: 0, held: 0 });
});

test('الخدمات: الاسم والسعر والمدة', () => {
  const { db, a } = clinics();
  const out = importer.plan(db, a, 'services', 'الخدمة,السعر,المدة\nتنظيف,200,30\nحشو,350 ريال,\nتنظيف,250,30\nبلا سعر,,\n');
  assert.equal(out.ok, true);
  const rows = out.rows;
  assert.equal(rows[0].status, 'add');
  assert.equal(rows[0].price, 200);
  assert.equal(rows[1].price, 350, 'the currency word is dropped from the price');
  assert.equal(rows[1].duration_minutes, 30, 'a missing duration is the clinic default');
  assert.equal(rows[2].status, 'duplicate');
  assert.equal(rows[3].status, 'bad');
  const result = importer.apply(db, a, 'services', out);
  assert.equal(result.added, 2);
  const saved = db.prepare('SELECT name, price FROM services WHERE business_id = ? ORDER BY id').all(a);
  assert.deepEqual(saved.map((row) => row.name + ':' + row.price), ['تنظيف:200', 'حشو:350']);
});

test('العزل: استيراد عيادة ما بيكتب في عيادة تانية، والرقم اللي عند واحدة مسموح للتانية', () => {
  const { db, a, b } = clinics();
  db.prepare("INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, 'هند', '966501112223', '501112223')").run(a);
  const forB = importer.plan(db, b, 'patients', 'الاسم,الجوال\nهند,0501112223\n');
  assert.equal(forB.counts.add, 1, 'the same number is new for the other clinic');
  importer.apply(db, b, 'patients', forB);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM customers WHERE business_id = ?').get(a).c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM customers WHERE business_id = ?').get(b).c, 1);
});

test('الرقم المحلي بيتحول لكود الدولة قبل الحفظ وقبل فحص التكرار', () => {
  const { db, a } = clinics();
  const text = 'الاسم,الجوال\nسعودي محلي,0501112233\nسعودي دولي,+966501112233\nسعودي بصفرين,00966501112233\nمصري محلي,01011122233\n';
  const sa = importer.plan(db, a, 'patients', text, { country: 'SA' });
  assert.equal(sa.rows[0].phone, '966501112233', 'local saudi form gets the code');
  assert.equal(sa.rows[1].phone, '966501112233', 'international form is left alone');
  assert.equal(sa.rows[2].phone, '966501112233', '00 prefix is dropped, not doubled');
  assert.equal(sa.rows[0].status, 'add');
  assert.equal(sa.rows[1].status, 'duplicate', 'the second form is the same patient');
  assert.equal(sa.rows[2].status, 'duplicate');
  assert.equal(sa.rows[3].status, 'bad', 'a local number that cannot be saudi is refused, not given the wrong code');
  const eg = importer.plan(db, a, 'patients', 'الاسم,الجوال\nمصري,01011122233\n', { country: 'EG' });
  assert.equal(eg.rows[0].phone, '201011122233');
});
