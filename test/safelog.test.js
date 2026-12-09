'use strict';
// Nothing patient-identifying in a log line, including the error paths: the
// console is wrapped once, so a line keeps its tag and its status code and loses
// the phone number and the email address. A date survives, because a line
// without a date stops being useful.

const test = require('node:test');
const assert = require('node:assert');

const { scrub, install } = require('../src/lib/safelog');

test('رقم الجوال والإيميل بيتشالوا من سطر اللوج', () => {
  const line = scrub('booking failed for سعد الحربي +966 55 123 4567, mail to saad@example.com');
  assert.ok(!line.includes('55 123 4567'), 'رقم الجوال لسه في السطر');
  assert.ok(!line.includes('966551234567'), 'الرقم من غير مسافات لسه في السطر');
  assert.ok(!line.includes('saad@example.com'), 'الإيميل لسه في السطر');
  assert.ok(line.includes('[phone]'), 'مكان الرقم مش معلّم');
  assert.ok(line.includes('[email]'), 'مكان الإيميل مش معلّم');
  // واللي بعده بيفضل مقروء
  assert.ok(line.includes('booking failed for'), 'بداية السطر اتغيّرت');
});

test('رقم جوه JSON بيتشال كقيمة', () => {
  const line = scrub('{"from":"966501234567","phone_number":"+20 103 670 1884","text":"hi"}');
  assert.ok(!line.includes('966501234567'), 'الرقم في JSON لسه ظاهر');
  assert.ok(!line.includes('670 1884'), 'الرقم التاني لسه ظاهر');
  assert.ok(line.includes('"text":"hi"'), 'باقي الـJSON اتشال');
});

test('التاريخ ورمز الحالة والسعر بيفضلوا زي ما هم', () => {
  const line = scrub('HTTP 400 · 2026-12-09 10:30 · total 1,250.00 · row 12345');
  assert.ok(line.includes('2026-12-09'), 'التاريخ اتشال');
  assert.ok(line.includes('HTTP 400'), 'رمز الحالة اتشال');
  assert.ok(line.includes('1,250.00'), 'السعر اتشال');
  assert.ok(line.includes('row 12345'), 'رقم السطر اتشال');
});

test('الكونسول نفسه هو اللي بيتغيّر، مش كل سطر لوحده', () => {
  const written = [];
  const sink = { log: (...args) => written.push(args.join(' ')), error: (...args) => written.push(args.join(' ')) };
  install(sink);
  sink.log('notice to', '+966 55 123 4567', 'about', 'the booking');
  sink.error('[webhook] failed for +201036701884');
  const all = written.join('\n');
  assert.ok(!all.includes('55 123 4567'), 'رقم وصل للوج');
  assert.ok(!all.includes('201036701884'), 'رقم تاني وصل للوج');
  assert.ok(all.includes('notice to'), 'السطر ما وصلش خالص');
  assert.ok(all.includes('about the booking'), 'نص السطر اتغيّر');
});
