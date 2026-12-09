'use strict';
// The audit asked for a consent record, not only an opt-out list. An opt-out can
// only ever answer "who said no"; everyone else is silence, and silence is not a
// yes. These tests hold the record to that: what was agreed, when, where, what it
// covers, and a number with no row reported as missing.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { open } = require('../src/db');
const consent = require('../src/lib/consent');

function tmpDb() {
  return path.join('/tmp', 'bot-studio-consent-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

test('رقم ما له سجل: missing، مو موافقة مفترضة', () => {
  const db = open(tmpDb());
  const st = consent.state(db, 1, '+966550000061');
  assert.equal(st.state, consent.MISSING);
  assert.equal(st.at, null);
  assert.deepEqual(consent.history(db, 1, '+966550000061'), []);
});

test('رسالة من المريض تسجّل موافقة مع دليلها', () => {
  const db = open(tmpDb());
  consent.grant(db, {
    businessId: 1, phone: '+966550000061', scope: 'service', source: 'inbound',
    channel: 'whatsapp', conversationId: 'conv-9', messageId: 'wamid.ABC123',
  });
  const st = consent.state(db, 1, '0550000061');
  assert.equal(st.state, consent.GRANTED);
  assert.equal(st.scope, 'service');
  assert.equal(st.source, 'inbound');
  assert.equal(st.channel, 'whatsapp');
  assert.equal(st.conversationId, 'conv-9');
  assert.equal(st.messageId, 'wamid.ABC123');
  assert.ok(st.at, 'the moment it was given is recorded');
});

test('السحب ما يمسح الموافقة: يضيف سطرًا، والسجل يقرأ كسجل', () => {
  const db = open(tmpDb());
  consent.grant(db, { businessId: 1, phone: '0550000061', source: 'inbound', channel: 'whatsapp', messageId: 'm1' });
  consent.withdraw(db, { businessId: 1, phone: '0550000061', source: 'stop', channel: 'whatsapp', messageId: 'm2' });
  const rows = consent.history(db, 1, '0550000061');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].state, consent.GRANTED);
  assert.equal(rows[1].state, consent.WITHDRAWN);
  assert.equal(consent.state(db, 1, '0550000061').state, consent.WITHDRAWN);
  // And a later yes is a third line, not an edit of the second.
  consent.grant(db, { businessId: 1, phone: '0550000061', source: 'inbound', channel: 'whatsapp', messageId: 'm3' });
  assert.equal(consent.history(db, 1, '0550000061').length, 3);
  assert.equal(consent.state(db, 1, '0550000061').state, consent.GRANTED);
});

test('نفس الرقم بأي صيغة يقع على نفس السجل', () => {
  const db = open(tmpDb());
  consent.grant(db, { businessId: 1, phone: '+966 55 000 0061', source: 'booking' });
  for (const phone of ['00966550000061', '0550000061', '550000061']) {
    assert.equal(consent.state(db, 1, phone).state, consent.GRANTED, phone);
  }
});

test('عيادة ثانية ما تشوف موافقة العيادة الأولى', () => {
  const db = open(tmpDb());
  consent.grant(db, { businessId: 1, phone: '0550000061', source: 'inbound' });
  assert.equal(consent.state(db, 2, '0550000061').state, consent.MISSING);
});

test('قائمة كاملة: الموافق والمسحوب والذي ما له سجل، بقراءة واحدة', () => {
  const db = open(tmpDb());
  consent.grant(db, { businessId: 1, phone: '0550000061', source: 'inbound' });
  consent.grant(db, { businessId: 1, phone: '0550000062', source: 'inbound' });
  consent.withdraw(db, { businessId: 1, phone: '0550000062', source: 'stop' });
  const map = consent.statesFor(db, 1, ['0550000061', '0550000062', '0550000063']);
  assert.equal(map.get(consent.key('0550000061')), consent.GRANTED);
  assert.equal(map.get(consent.key('0550000062')), consent.WITHDRAWN);
  assert.equal(map.get(consent.key('0550000063')), consent.MISSING);
});

test('الحجز يسجّل موافقة على رسائل الخدمة، ودليلها رقم الحجز', () => {
  const db = open(tmpDb());
  consent.grantFromBooking(db, { businessId: 1, phone: '0550000061', channel: 'widget', bookingId: 44 });
  const st = consent.state(db, 1, '0550000061');
  assert.equal(st.scope, 'service');
  assert.equal(st.source, 'booking');
  assert.equal(consent.history(db, 1, '0550000061')[0].note, 'booking 44');
});
