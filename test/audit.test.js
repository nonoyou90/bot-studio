'use strict';
// The audit trail: a change is only recorded when it is recorded with a name.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const audit = require('../src/lib/audit');

function clinic() {
  const db = open(':memory:');
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة أ', 'au', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960001', 'سارة')`
  ).run().lastInsertRowid;
  return { db, id };
}

test('تغيير في إعدادات البوت ينحفظ باسم اللي غيّره، والقيمة القديمة جنب الجديدة', () => {
  const { db, id } = clinic();
  const labels = { botName: 'اسم البوت', greeting: 'رسالة الترحيب' };
  const entries = audit.diff({ botName: 'سارة', greeting: 'هلا' }, { botName: 'نورة', greeting: 'هلا' }, labels);
  assert.equal(entries.length, 1, 'only the field that changed is recorded');
  assert.deepEqual(entries[0], { field: 'اسم البوت', old: 'سارة', new: 'نورة' });
  audit.record(db, id, 'bot', entries, 'ريم', 'person');
  const rows = audit.recent(db, id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor, 'ريم', 'the person who made the change is on the row');
  assert.equal(rows[0].old_value, 'سارة');
  assert.equal(rows[0].new_value, 'نورة');
  assert.equal(rows[0].areaLabel, 'محرر البوت');
});

test('ما ينحفظش سطر لشي ما اتغير، والفلتر بالمنطقة يشتغل', () => {
  const { db, id } = clinic();
  assert.equal(audit.diff({ a: '1' }, { a: '1' }, { a: 'حقل' }).length, 0, 'no row for an unchanged field');
  assert.equal(audit.record(db, id, 'bot', [], 'ريم'), 0, 'nothing to record, nothing written');
  audit.record(db, id, 'bot', [{ field: 'اسم البوت', old: 'سارة', new: 'نورة' }], 'ريم');
  audit.record(db, id, 'settings', [{ field: 'المدينة', old: 'جدة', new: 'الرياض' }], 'سالم');
  assert.equal(audit.recent(db, id).length, 2);
  assert.equal(audit.recent(db, id, { area: 'settings' }).length, 1);
  assert.equal(audit.recent(db, id, { area: 'settings' })[0].actor, 'سالم');
  assert.equal(audit.recent(db, id)[0].field, 'المدينة', 'newest first');
});

test('قيمة طويلة أو فاضية ما تكسرش السجل', () => {
  const { db, id } = clinic();
  audit.record(db, id, 'settings', [{ field: 'ملاحظة', old: null, new: 'x'.repeat(900) }], '');
  const row = audit.recent(db, id)[0];
  assert.equal(row.old_value, '', 'a missing old value is empty, not the word null');
  assert.equal(row.new_value.length, 500, 'a long value is cut, not lost');
  assert.equal(row.actor, 'الفريق', 'a change with no name is still attributed to the team');
});

test('تغيير في محرر البوت ينزل في السجل باسم اللي غيّره، والقديم جنب الجديد', () => {
  const botconfig = require('../src/lib/botconfig');
  const { db, id } = clinic();
  const before = botconfig.getConfig(db, id);
  const saved = botconfig.saveConfig(db, id, { bot_name: 'نورة', greeting: 'هلا والله، نورت العيادة' }, 'ريم');
  assert.ok(saved, 'the save went through');
  const rows = audit.recent(db, id, { area: 'bot' });
  const name = rows.find((row) => row.field === 'اسم البوت');
  assert.ok(name, 'the bot name change is in the record');
  assert.equal(name.old_value, before.botName);
  assert.equal(name.new_value, 'نورة');
  assert.equal(name.actor, 'ريم', 'with the name of the person who made it');
  const greeting = rows.find((row) => row.field === 'رسالة الترحيب');
  assert.ok(greeting, 'and the greeting change too');
  assert.equal(greeting.new_value, 'هلا والله، نورت العيادة');
  assert.equal(rows.length, 2, 'only the two fields that changed are recorded');
});

test('تغيير في أتمتة ينزل في السجل باسم اللي غيّره', () => {
  const automations = require('../src/lib/automations');
  const { db, id } = clinic();
  const before = automations.get(db, id, 'reminder');
  const saved = automations.save(db, id, 'reminder', { enabled: '1', template: 'هلا {{name}}، موعدك بكرة الساعة {{time}}.' }, 'سالم');
  assert.ok(saved, 'the automation saved');
  const rows = audit.recent(db, id, { area: 'automations' });
  assert.ok(rows.length >= 1, 'the change is in the record');
  assert.ok(rows.every((row) => row.actor === 'سالم'), 'with the name of the person who saved it');
  const enabled = rows.find((row) => row.field.indexOf('مفعّلة') >= 0);
  assert.ok(enabled, 'the switch is recorded by its Arabic name');
  if (before) assert.notEqual(enabled.old_value, enabled.new_value, 'old and new are different');
});
