'use strict';
// The owner account's second factor: the code has to be the one the app shows at
// that moment, a used code cannot be used twice, and nothing about it is stored
// except hashes.

const test = require('node:test');
const assert = require('node:assert');
const totp = require('../src/lib/totp');

// RFC 6238's own test secret, so the implementation is checked against the
// standard instead of against itself.
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('الكود يطابق متجهات RFC 6238', () => {
  assert.equal(totp.code(RFC_SECRET, 59 * 1000), '287082');
  assert.equal(totp.code(RFC_SECRET, 1111111109 * 1000), '081804');
  assert.equal(totp.code(RFC_SECRET, 1234567890 * 1000), '005924');
});

test('التحقق يقبل كود اللحظة، ويرفض الغلط', () => {
  const at = 1700000000000;
  const good = totp.code(RFC_SECRET, at);
  assert.equal(totp.verify(RFC_SECRET, good, at).ok, true);
  assert.equal(totp.verify(RFC_SECRET, '000000', at).ok, false);
  assert.equal(totp.verify(RFC_SECRET, '', at).ok, false);
  assert.equal(totp.verify(RFC_SECRET, '12345', at).ok, false);
  // A little clock drift is tolerated, on either side.
  assert.equal(totp.verify(RFC_SECRET, totp.code(RFC_SECRET, at - 30000), at).ok, true);
  assert.equal(totp.verify(RFC_SECRET, totp.code(RFC_SECRET, at + 30000), at).ok, true);
  // Two steps away is not drift, it is a stale code.
  assert.equal(totp.verify(RFC_SECRET, totp.code(RFC_SECRET, at - 90000), at).ok, false);
});

test('الكود المستعمل ما ينفع مرة ثانية', () => {
  const at = 1700000000000;
  const good = totp.code(RFC_SECRET, at);
  const first = totp.verify(RFC_SECRET, good, at);
  assert.equal(first.ok, true);
  const second = totp.verify(RFC_SECRET, good, at + 1000, first.step);
  assert.equal(second.ok, false, 'the same code again is refused');
  const next = totp.verify(RFC_SECRET, totp.code(RFC_SECRET, at + 30000), at + 30000, first.step);
  assert.equal(next.ok, true, 'the next step still works');
});

test('السر بصيغة التطبيقات، والرابط اللي ينقرأ بالكاميرا', () => {
  const s = totp.secret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  const uri = totp.otpauthUri(s, 'BS-100001', 'Bot Studio');
  assert.ok(uri.startsWith('otpauth://totp/'));
  assert.ok(uri.includes('secret=' + s));
  assert.ok(uri.includes('issuer=Bot+Studio'));
  assert.ok(uri.includes('digits=6'));
  assert.ok(uri.includes('period=30'));
});

test('أكواد الاسترجاع: تظهر مرة، وتنحفظ كبصمة مو كنص', () => {
  const codes = totp.recoveryCodes(8);
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const c of codes) assert.match(c, /^[A-F0-9]{5}-[A-F0-9]{5}$/);
  // The same code in any shape hashes the same, and the hash is not the code.
  assert.equal(totp.hashRecovery(codes[0].toLowerCase()), totp.hashRecovery(codes[0]));
  assert.notEqual(totp.hashRecovery(codes[0]), codes[0]);
  assert.notEqual(totp.hashRecovery(codes[0]), totp.hashRecovery(codes[1]));
});
