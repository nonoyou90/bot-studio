'use strict';
// The WhatsApp diagnostic answers with what Meta actually sent: the HTTP status,
// the fields on success, and the error code with its own user message on
// failure. These tests hold that shape, and hold the record to one rule: the
// code and the message go in, the token never does.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const diag = require('../src/lib/wa-diag');

const TOKEN = 'EAAG-test-token-that-must-never-be-stored';

function fixture() {
  const db = open(':memory:');
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run('عيادة الابتسامة', 'bs-1', 'الرياض', '0112345678', '0112345678', 'Asia/Riyadh', 'SAR', 'BS-100001', 'سارة').lastInsertRowid;
  return { db, id };
}

const row = { phone_number_id: '1443554542181183', token: TOKEN };

// A fetch that answers exactly like Meta does, including the failure shape.
function answer(status, body) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
}

test('a working number comes back with its real name, number and quality', async () => {
  const out = await diag.probe(row, {
    fetchImpl: answer(200, {
      display_phone_number: '+1 (555) 639-9662',
      verified_name: 'Bot Studio',
      quality_rating: 'GREEN',
      status: 'CONNECTED',
    }),
  });
  assert.equal(out.ok, true);
  assert.equal(out.http, 200);
  assert.equal(out.phone, '+1 (555) 639-9662');
  assert.equal(out.name, 'Bot Studio');
  assert.equal(out.quality, 'GREEN');
  assert.equal(out.status, 'CONNECTED');
  assert.equal(out.error, null);
});

test('131030: the number is not in the test recipient list', async () => {
  const out = await diag.sendTest(row, '+966 50 123 4567', 'تجربة', {
    fetchImpl: answer(400, {
      error: {
        message: '(#131030) Recipient phone number not in allowed list',
        type: 'OAuthException',
        code: 131030,
        error_user_title: 'رقم المستلم غير مسموح',
        error_user_msg: 'أضف الرقم في قائمة المستقبلين في لوحة Meta.',
        fbtrace_id: 'AbCdEf123',
      },
    }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.http, 400);
  assert.equal(out.error.code, 131030);
  assert.equal(out.error.userMessage, 'أضف الرقم في قائمة المستقبلين في لوحة Meta.');
  assert.equal(out.error.trace, 'AbCdEf123');
  assert.ok(out.error.label.includes('قائمة المستقبلين'));
  assert.equal(out.to, '966501234567');
  assert.equal(out.messageId, null);
});

test('190: an expired or wrong token says so, and names the fix', async () => {
  const out = await diag.probe(row, {
    fetchImpl: answer(401, {
      error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 },
    }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.http, 401);
  assert.equal(out.error.code, 190);
  assert.ok(out.error.label.includes('توكن'));
  assert.equal(out.data.error.code, 190);
});

test('131042: no payment method on the WhatsApp account', async () => {
  const out = await diag.sendTest(row, '966501234567', 'تجربة', {
    fetchImpl: answer(400, {
      error: {
        message: '(#131042) Business eligibility payment issue',
        code: 131042,
        error_user_msg: 'أضف طريقة دفع في حساب واتساب أعمال.',
      },
    }),
  });
  assert.equal(out.error.code, 131042);
  assert.ok(out.error.label.includes('طريقة دفع'));
  assert.equal(out.error.userMessage, 'أضف طريقة دفع في حساب واتساب أعمال.');
});

test('an accepted message returns Meta id, and its status can be read back', async () => {
  const sent = await diag.sendTest(row, '966501234567', 'رسالة تجريبية', {
    fetchImpl: answer(200, { messaging_product: 'whatsapp', messages: [{ id: 'wamid.HBgM123' }] }),
  });
  assert.equal(sent.ok, true);
  assert.equal(sent.messageId, 'wamid.HBgM123');

  const status = await diag.statusOf(row, sent.messageId, {
    fetchImpl: answer(200, { status: 'delivered', to: '966501234567', recipient_id: '966501234567' }),
  });
  assert.equal(status.ok, true);
  assert.equal(status.deliveryStatus, 'delivered');
  assert.deepEqual(status.deliveryErrors, []);
  assert.equal(status.messageId, 'wamid.HBgM123');
});

test('a status read that comes back failed carries the reason', async () => {
  const status = await diag.statusOf(row, 'wamid.HBgM123', {
    fetchImpl: answer(200, {
      status: 'failed',
      errors: [{ code: 131026, message: 'Message undeliverable', title: 'Undeliverable' }],
    }),
  });
  assert.equal(status.deliveryStatus, 'failed');
  assert.equal(status.deliveryErrors.length, 1);
  assert.equal(status.deliveryErrors[0].code, 131026);
  assert.ok(status.deliveryErrors[0].label.includes('ما وصلت'));
});

test('the record keeps the code and the message, and never the token', async () => {
  const { db, id } = fixture();
  const out = await diag.sendTest(row, '966501234567', 'تجربة', {
    fetchImpl: answer(400, { error: { message: 'nope', code: 131030, error_user_msg: 'أضف الرقم' } }),
  });
  const detail = diag.record(db, id, out);
  assert.ok(detail.includes('131030'));
  const saved = diag.last(db, id, 'test_send');
  assert.equal(saved.error_code, 131030);
  assert.equal(saved.http_status, 400);
  assert.equal(saved.error_message, 'أضف الرقم');
  assert.equal(saved.recipient, '966501234567');
  const all = JSON.stringify(db.prepare('SELECT * FROM channel_events').all());
  assert.ok(!all.includes(TOKEN), 'the token must never be written to the record');
  assert.ok(saved.raw.includes('131030'));
});

test('with nothing saved, the answer is the missing piece, not a crash', async () => {
  const out = await diag.probe({}, {});
  assert.equal(out.ok, false);
  assert.equal(out.http, 0);
  assert.ok(out.note.includes('Phone number ID') || out.note.includes('محفوظة'));
});
