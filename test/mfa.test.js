'use strict';
// Two-step on a staff account: offered not forced, recovery codes that work once,
// turning it off only with a live code, and the secret kept in the same encrypted
// store as the channel tokens.

const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const mfa = require('../src/lib/mfa');
const totp = require('../src/lib/totp');

function clinic(db) {
  const biz = db.prepare(
    "INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial) VALUES ('عيادة', 'mfa', 'الرياض', 'حي', '011', '9665', 'Asia/Riyadh', 'SAR', 'BS-950001')"
  ).run().lastInsertRowid;
  const staffId = db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'ريم', '0550000001', 'owner')")
    .run(biz).lastInsertRowid;
  return { biz, staffId };
}

test('الخطوة الثانية: ما تنفع قبل ما يتأكد الكود، وبعدها تنفع', () => {
  const db = open(':memory:');
  const { staffId } = clinic(db);
  assert.equal(mfa.status(db, staffId).enrolled, false, 'not enrolled by default');

  const start = mfa.begin(db, staffId, 'BS-950001');
  assert.match(start.secret, /^[A-Z2-7]{32}$/);
  assert.ok(start.uri.startsWith('otpauth://totp/'));
  assert.equal(mfa.status(db, staffId).pending, true);
  assert.equal(mfa.status(db, staffId).enrolled, false, 'still not on');

  const wrong = mfa.confirm(db, staffId, '000000');
  assert.equal(wrong.ok, false);
  assert.equal(mfa.status(db, staffId).enrolled, false);

  const done = mfa.confirm(db, staffId, totp.code(start.secret, Date.now()));
  assert.equal(done.ok, true);
  assert.equal(done.recoveryCodes.length, 10, 'ten codes, handed over once');
  assert.equal(mfa.status(db, staffId).enrolled, true);
  assert.equal(mfa.status(db, staffId).recoveryLeft, 10);
});

test('السر ينحفظ مشفّرًا، مو في عمود عادي', () => {
  const db = open(':memory:');
  const { staffId } = clinic(db);
  const start = mfa.begin(db, staffId, 'BS-950002');
  const row = db.prepare('SELECT mfa_secret_cipher FROM staff_contacts WHERE id = ?').get(staffId);
  assert.ok(row.mfa_secret_cipher, 'something is stored');
  assert.notEqual(row.mfa_secret_cipher, start.secret, 'not the secret itself');
  assert.ok(row.mfa_secret_cipher.startsWith('v1:'), 'the channel-token store, same shape');
  // And the codes are hashes, not the codes.
  const done = mfa.confirm(db, staffId, totp.code(start.secret, Date.now()));
  const after = db.prepare('SELECT mfa_recovery FROM staff_contacts WHERE id = ?').get(staffId);
  for (const c of done.recoveryCodes) {
    assert.ok(!after.mfa_recovery.includes(c), 'no recovery code is stored in the clear');
  }
  assert.ok(after.mfa_recovery.startsWith('["'), 'a list of hashes');
});

test('كود الاسترجاع ينفع مرة وحدة وينشال من القائمة', () => {
  const db = open(':memory:');
  const { staffId } = clinic(db);
  const start = mfa.begin(db, staffId, 'BS-950003');
  const done = mfa.confirm(db, staffId, totp.code(start.secret, Date.now()));
  const first = done.recoveryCodes[0];

  const used = mfa.verify(db, staffId, first);
  assert.equal(used.ok, true);
  assert.equal(used.kind, 'recovery');
  assert.equal(used.recoveryLeft, 9);
  const again = mfa.verify(db, staffId, first);
  assert.equal(again.ok, false, 'the same code a second time is refused');
  assert.equal(mfa.status(db, staffId).recoveryLeft, 9);
});

test('كود التطبيق ما ينفع مرتين', () => {
  const db = open(':memory:');
  const { staffId } = clinic(db);
  const start = mfa.begin(db, staffId, 'BS-950004');
  mfa.confirm(db, staffId, totp.code(start.secret, Date.now()));
  // The code that confirmed enrolment is spent: it cannot sign in as well.
  assert.equal(mfa.verify(db, staffId, totp.code(start.secret, Date.now())).ok, false);
  const next = totp.code(start.secret, Date.now() + 30000);
  assert.equal(mfa.verify(db, staffId, next).ok, true);
  assert.equal(mfa.verify(db, staffId, next).ok, false, 'replay is refused');
});

test('ما ينطفي إلا بكود حي، وما ينطفي حساب ما عليه خطوة ثانية', () => {
  const db = open(':memory:');
  const { staffId } = clinic(db);
  assert.equal(mfa.disable(db, staffId, '123456').ok, false, 'nothing to turn off');
  const start = mfa.begin(db, staffId, 'BS-950005');
  mfa.confirm(db, staffId, totp.code(start.secret, Date.now()));
  assert.equal(mfa.disable(db, staffId, '000000').ok, false, 'a wrong code does not turn it off');
  assert.equal(mfa.status(db, staffId).enrolled, true);
  assert.equal(mfa.disable(db, staffId, totp.code(start.secret, Date.now() + 30000)).ok, true);
  assert.equal(mfa.status(db, staffId).enrolled, false);
  assert.equal(mfa.status(db, staffId).recoveryLeft, 0, 'the codes go with it');
});
