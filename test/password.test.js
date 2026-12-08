'use strict';
// كلمة سر العيادة: تتخزن مشفّرة، وما تتطابقش إلا مع نفس الكلمة، وليها حد أدنى
// واضح، وما ينفعش تكون رقم العيادة أو رقم الدخول.

const test = require('node:test');
const assert = require('node:assert');
const password = require('../src/lib/password');

test('كلمة السر تتخزن مشفّرة وتتطابق مع نفسها بس', () => {
  const record = password.hash('Rima-2026-clinic');
  assert.match(record, /^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.ok(!record.includes('Rima'), 'الكلمة نفسها ما تتخزنش');
  assert.equal(password.matches(record, 'Rima-2026-clinic'), true);
  assert.equal(password.matches(record, 'Rima-2026-clinic '), false);
  assert.equal(password.matches(record, 'rima-2026-clinic'), false);
  assert.equal(password.matches('', 'Rima-2026-clinic'), false);
  assert.equal(password.matches('scrypt:bad', 'x'), false);
});

test('نفس الكلمة مرتين بتطلع تخزينين مختلفين', () => {
  const a = password.hash('same-password-9');
  const b = password.hash('same-password-9');
  assert.notEqual(a, b, 'الملح لازم يختلف كل مرة');
  assert.equal(password.matches(a, 'same-password-9'), true);
  assert.equal(password.matches(b, 'same-password-9'), true);
});

test('الرفض بيقول السبب بكلام واضح', () => {
  assert.match(password.weak('short'), /قصيرة/);
  assert.match(password.weak('1234567890'), /أرقام بس/);
  assert.match(password.weak('+966 55 612 3480', { phone: '+966 55 612 3480' }), /رقم العيادة/);
  assert.match(password.weak('BS-123456', { serial: 'BS-123456' }), /رقم الدخول/);
  assert.equal(password.weak('Rima-2026-clinic'), '');
  assert.equal(password.weak('عيادة-الابتسامة-1'), '');
});
