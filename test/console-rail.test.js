'use strict';
// One console rail. Every console screen renders the same doors, so the console
// home can reach the clinics list and the analytics, and the page you are on is
// the one marked. The counter has its own test here too: a count that reads
// «1 بنود» is the same defect as a broken plural anywhere else.

const test = require('node:test');
const assert = require('node:assert');
const { shell } = require('../src/views/layout');
const i18n = require('../src/lib/i18n');

function rail(active, owner) {
  const markup = shell({ lang: 'ar', title: 'عنوان', active, owner, body: '' });
  return [...markup.matchAll(/class="rail-item([^"]*)" href="([^"]+)"/g)]
    .map((m) => ({ href: m[2], active: /is-active/.test(m[1]) }));
}

const marked = (items) => items.filter((item) => item.active).map((item) => item.href);

test('كل شاشة في المنصة تعرض نفس أبواب المنصة', () => {
  const home = rail('admin', true);
  const clinics = rail('businesses', true);
  const plans = rail('plans', true);
  assert.deepEqual(home.map((i) => i.href), clinics.map((i) => i.href));
  assert.deepEqual(home.map((i) => i.href), plans.map((i) => i.href));
  for (const door of ['/admin', '/businesses', '/analytics', '/tickets']) {
    assert.ok(home.some((i) => i.href === door), 'الباب ' + door + ' ناقص من القائمة');
  }
});

test('الصفحة اللي أنت عليها هي المعلّمة', () => {
  assert.deepEqual(marked(rail('admin', true)), ['/admin']);
  assert.deepEqual(marked(rail('businesses', true)), ['/businesses']);
  assert.deepEqual(marked(rail('analytics', true)), ['/analytics']);
  // صفحات المنصة اللي مالها باب خاص تعلّم نظرة عامة، مش «المزيد».
  assert.deepEqual(marked(rail('plans', true)), ['/admin']);
  assert.deepEqual(marked(rail('backup', true)), ['/admin']);
});

test('عيادة ما تشوف أبواب المنصة', () => {
  const staff = rail('dashboard', false);
  assert.ok(!staff.some((i) => i.href === '/businesses'));
  assert.ok(!staff.some((i) => i.href === '/admin'));
  assert.deepEqual(marked(staff), ['/dashboard']);
});

test('العدّاد يقول بند وبندين وبنود', () => {
  assert.equal(i18n.counted('ar', 1, 'item', ['item', 'items']), '1 بند');
  assert.equal(i18n.counted('ar', 2, 'item', ['item', 'items']), '2 بندين');
  assert.equal(i18n.counted('ar', 3, 'item', ['item', 'items']), '3 بنود');
  assert.equal(i18n.counted('ar', 11, 'item', ['item', 'items']), '11 بند');
  assert.equal(i18n.counted('en', 1, 'item', ['item', 'items']), '1 item');
  assert.equal(i18n.counted('en', 2, 'item', ['item', 'items']), '2 items');
});
