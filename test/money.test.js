'use strict';
// One currency label, one place. These are the three ways a price used to be
// written on three screens, and the invented zero.
const test = require('node:test');
const assert = require('node:assert');
const money = require('../src/lib/money');
const i18n = require('../src/lib/i18n');
const timeline = require('../src/lib/timeline');

test('العملة بالعربي كلمة، وبالإنجليزي رمز — ما يختلطوا', () => {
  assert.equal(money.unit('SAR', 'ar'), 'ريال');
  assert.equal(money.unit('SAR', 'en'), 'SAR');
  assert.equal(money.unit('AED', 'ar'), 'درهم');
  assert.equal(money.unit('EGP', 'ar'), 'جنيه');
  assert.equal(money.unit(undefined, 'ar'), 'ريال');
  assert.equal(money.fmt(350, 'SAR', 'ar'), '350 ريال');
  assert.equal(money.fmt(350, 'SAR', 'en'), '350 SAR');
  assert.equal(i18n.moneyUnit('ar'), 'ريال');
  assert.equal(i18n.moneyUnit('en'), 'SAR');
});

test('السعر اللي ما حطه صاحب العيادة ما ينكتب صفر', () => {
  assert.equal(money.fmtOr(null, 'SAR', 'ar'), 'ما تحدد');
  assert.equal(money.fmtOr('', 'SAR', 'en'), 'Not set');
  assert.equal(money.fmtOr(0, 'SAR', 'ar'), '0 ريال');
  const page = timeline.page({
    row: { id: 1, status: 'confirmed', start_at: '2026-12-10 11:00', price: null, service_name: 'تنظيف', doctor_name: 'د. ريم' },
    biz: { timezone: 'Asia/Riyadh', currency: 'SAR' },
    events: [],
    lang: 'ar',
  });
  assert.ok(page.includes('ما تحدد'), 'السعر غير المحدد يظهر «ما تحدد»');
  assert.ok(!page.includes('ر.س'), 'ما فيه «ر.س» في سجل الحجز');
  assert.ok(!page.includes('0 ريال'), 'ما فيه صفر مخترع');
});

test('سجل الحجز يكتب السعر بلغة واحدة مع العملة', () => {
  const page = timeline.page({
    row: { id: 2, status: 'confirmed', start_at: '2026-12-10 11:00', price: 350, service_name: 'تنظيف', doctor_name: 'د. ريم' },
    biz: { timezone: 'Asia/Riyadh', currency: 'SAR' },
    events: [],
    lang: 'ar',
  });
  assert.ok(page.includes('350 ريال'), 'السعر بكلمة واحدة عربية');
  assert.ok(!page.includes('SAR'), 'ما فيه رمز لاتيني في الصفحة العربية');
});
