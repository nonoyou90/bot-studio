'use strict';
// Tests for reading a clinic's website and drafting the clinic from it.
// Everything runs on saved HTML fixtures: no network, no API key.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const sitefetch = require('../src/lib/sitefetch');
const extract = require('../src/lib/extract');

const fixtureHtml = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const fixtureText = (name) => sitefetch.htmlToText(fixtureHtml(name));

function fakeProvider(payload) {
  return {
    name: 'fake',
    chat: async () => ({ text: typeof payload === 'string' ? payload : JSON.stringify(payload), toolCalls: [] }),
  };
}

/* ---------------- reading the page ---------------- */

test('htmlToText: يشيل السكربت والستايل ويحوّل الأرقام العربية', () => {
  const html = `<html><head><title>عيادة</title><script>var x = 9999;</script></head>
    <body><style>.a{color:red}</style><p>تنظيف بـ ٢٥٠ ريال</p><p>&amp; الحشو 400</p></body></html>`;
  const text = sitefetch.htmlToText(html);
  assert.ok(text.includes('تنظيف بـ 250 ريال'), 'الأرقام العربية تتحول لإنجليزية');
  assert.ok(text.includes('& الحشو'), 'الكيانات تتفك');
  assert.ok(!text.includes('9999'), 'السكربت ما يدخل النص');
  assert.ok(!text.includes('color:red'), 'الستايل ما يدخل النص');
});

test('pickLinks: يختار صفحات الخدمات والأسعار والأطباء من نفس الموقع', () => {
  const links = sitefetch.pickLinks(fixtureHtml('saudi-prices.html'), 'https://elite-dental.sa/');
  const urls = links.map((l) => l.url);
  assert.ok(urls.some((u) => u.endsWith('/prices')), 'صفحة الأسعار');
  assert.ok(urls.some((u) => u.endsWith('/services')), 'صفحة الخدمات');
  assert.ok(urls.some((u) => u.endsWith('/doctors')), 'صفحة الأطباء');
  assert.ok(!urls.some((u) => u.includes('twitter.com')), 'ما نطلع لموقع ثاني');
  assert.ok(!urls.some((u) => u.endsWith('/login')), 'صفحة الدخول مو مفيدة');
  assert.ok(links.length <= sitefetch.MAX_PAGES, 'ما نفتح صفحات كثيرة');
});

test('normaliseUrl: يرفض العناوين المحلية', () => {
  assert.throws(() => sitefetch.normaliseUrl('http://localhost:3000/secret'), /url_private/);
  assert.throws(() => sitefetch.normaliseUrl('http://192.168.1.5/'), /url_private/);
  assert.throws(() => sitefetch.normaliseUrl('http://10.0.0.7/'), /url_private/);
  assert.strictEqual(sitefetch.normaliseUrl('elite-dental.sa'), 'https://elite-dental.sa/');
});

test('textHasPhone: يقبل الرقم بكود الدولة', () => {
  const text = fixtureText('saudi-prices.html');
  assert.ok(extract.textHasPhone(text, '+966 55 512 3456'));
  assert.ok(!extract.textHasPhone(text, '0500000000'));
});

/* ---------------- drafting the clinic ---------------- */

test('extractClinic: الأسعار من الصفحة فقط، وأي سعر مخترع ينحذف', async () => {
  const sourceText = fixtureText('saudi-prices.html');
  const provider = fakeProvider({
    name: 'عيادة النخبة لطب الأسنان',
    city: 'الرياض',
    address: 'حي الياسمين، طريق أنس بن مالك',
    phone: '0555123456',
    currency: 'SAR',
    hours: [{ day: 'الأحد', open: '09:00', close: '21:00' }, { day: 'السبت', open: '10:00', close: '14:00' }],
    services: [
      { name: 'تنظيف الأسنان', price: 250, duration_minutes: 30 },
      { name: 'حشو ضرس', price: 999, duration_minutes: 45 },
      { name: 'تبييض الأسنان', price: 1200, duration_minutes: null },
    ],
    doctors: [{ name: 'د. سارة الحربي', specialty: 'تقويم أسنان' }],
  });

  const draft = await extract.extractClinic(provider, sourceText);

  assert.strictEqual(draft.name, 'عيادة النخبة لطب الأسنان');
  assert.strictEqual(draft.city, 'الرياض');
  assert.strictEqual(draft.phone, '0555123456');
  assert.strictEqual(draft.currency, 'SAR');

  const byName = Object.fromEntries(draft.services.map((s) => [s.name, s]));
  assert.strictEqual(byName['تنظيف الأسنان'].price, 250, 'سعر مكتوب في الصفحة');
  assert.strictEqual(byName['تبييض الأسنان'].price, 1200, 'السعر المكتوب بفاصلة 1,200');
  assert.strictEqual(byName['حشو ضرس'].price, null, 'السعر المخترع ينحذف');
  assert.ok(draft.warnings.some((w) => w.includes('999')), 'وفي تنبيه عن السعر المحذوف');

  // المدة ما هي مكتوبة في الصفحة، فما تنزل كأنها حقيقة
  assert.strictEqual(byName['تنظيف الأسنان'].duration_minutes, null);

  assert.strictEqual(draft.hours.length, 2);
  assert.deepStrictEqual(draft.hours.map((h) => h.weekday), [0, 6]);
  assert.strictEqual(draft.hours[0].close, '21:00');
  assert.strictEqual(draft.doctors[0].name, 'د. سارة الحربي');
  assert.strictEqual(draft.doctors[0].specialty, 'تقويم أسنان');
});

test('extractClinic: صفحة بدون أسعار تبقى كل الأسعار فاضية', async () => {
  const sourceText = fixtureText('saudi-no-prices.html');
  const provider = fakeProvider({
    name: 'مركز الابتسامة الطبي',
    city: 'جدة',
    phone: '0126677889',
    currency: 'SAR',
    hours: [{ day: 'الأحد', open: '08:00', close: '17:00' }],
    services: [
      { name: 'تنظيف الأسنان', price: null },
      { name: 'حشو الأسنان', price: null },
      { name: 'تقويم الأسنان', price: null },
      { name: 'خلع الأسنان', price: null },
      { name: 'علاج جذور', price: null },
    ],
    doctors: [],
  });

  const draft = await extract.extractClinic(provider, sourceText);

  assert.strictEqual(draft.services.length, 5);
  assert.ok(draft.services.every((s) => s.price === null), 'ولا سعر ينزل بدون نص');
  assert.strictEqual(draft.missing.prices, true, 'الواجهة تعرف إن الموقع بدون أسعار');
  assert.strictEqual(draft.hours[0].open, '08:00');
  assert.strictEqual(draft.hours[0].close, '17:00');
});

test('extractClinic: موقع إنجليزي بأسعار بالدرهم', async () => {
  const sourceText = fixtureText('english-aed.html');
  const provider = fakeProvider({
    name: 'Bright Smile Dental Clinic',
    city: 'Dubai',
    address: 'Jumeirah, Dubai',
    phone: '+971 4 555 1234',
    currency: 'AED',
    hours: [{ day: 'sunday', open: '09:00', close: '20:00' }, { day: 'saturday', open: '10:00', close: '14:00' }],
    services: [
      { name: 'Dental cleaning', price: 300, duration_minutes: null },
      { name: 'Teeth whitening', price: 1500, duration_minutes: null },
      { name: 'Root canal', price: 1800, duration_minutes: null },
    ],
    doctors: [{ name: 'Dr. Layla Hassan', specialty: 'Orthodontics' }],
  });

  const draft = await extract.extractClinic(provider, sourceText);

  assert.strictEqual(draft.currency, 'AED', 'العملة من الموقع');
  assert.strictEqual(draft.city, 'Dubai');
  assert.strictEqual(draft.services.find((s) => s.name === 'Teeth whitening').price, 1500);
  assert.deepStrictEqual(draft.hours.map((h) => h.weekday), [0, 6]);
  assert.strictEqual(draft.doctors[0].name, 'Dr. Layla Hassan');
});

test('extractClinic: دوام مكتوب بالكلام يتحول لأوقات', async () => {
  const sourceText = fixtureText('hours-freetext.html');
  const provider = fakeProvider({
    name: 'عيادة الأمان لطب الأسنان',
    city: 'الدمام',
    phone: '0509876543',
    currency: 'SAR',
    hours: [
      { day: 'الأحد', open: '09:00', close: '21:00' },
      { day: 'الإثنين', open: '09:00', close: '21:00' },
      { day: 'الثلاثاء', open: '09:00', close: '21:00' },
      { day: 'الأربعاء', open: '09:00', close: '21:00' },
      { day: 'الخميس', open: '09:00', close: '21:00' },
      { day: 'السبت', open: '10:00', close: '14:00' },
    ],
    services: [{ name: 'كشف واستشارة', price: null }],
    doctors: [],
  });

  const draft = await extract.extractClinic(provider, sourceText);

  assert.deepStrictEqual(draft.hours.map((h) => h.weekday), [0, 1, 2, 3, 4, 6], 'الجمعة إجازة');
  assert.strictEqual(draft.hours[0].open, '09:00');
  assert.strictEqual(draft.hours[0].close, '21:00');
  assert.strictEqual(draft.hours[5].close, '14:00', '"الثانية بعد الظهر" = 14:00');
  assert.strictEqual(draft.missing.hours, false);
});

test('extractClinic: دوام مو مكتوب في الصفحة ينحذف', async () => {
  const sourceText = fixtureText('hours-freetext.html');
  const provider = fakeProvider({
    name: 'عيادة الأمان لطب الأسنان',
    hours: [{ day: 'الإثنين', open: '08:00', close: '16:00' }],
    services: [],
    doctors: [],
  });

  const draft = await extract.extractClinic(provider, sourceText);

  assert.strictEqual(draft.hours.length, 0, 'ما نعرض دوام ما هو مذكور');
  assert.strictEqual(draft.missing.hours, true);
  assert.ok(draft.warnings.some((w) => w.includes('08:00')), 'وفي تنبيه');
});

test('extractClinic: اسم عيادة مو موجود في النص ينحذف', async () => {
  const sourceText = fixtureText('saudi-prices.html');
  const provider = fakeProvider({ name: 'عيادة الوهم العالمية', services: [], doctors: [] });
  const draft = await extract.extractClinic(provider, sourceText);
  assert.strictEqual(draft.name, null);
  assert.strictEqual(draft.missing.name, true);
});

test('extractClinic: لو الموديل رد بكلام مو JSON نرمي خطأ واضح', async () => {
  const provider = fakeProvider('آسف، ما قدرت أقرأ الصفحة.');
  await assert.rejects(() => extract.extractClinic(provider, 'نص'), /model_bad_json/);
});

test('extractClinic: من غير مزوّد ما نحاول نخمّن', async () => {
  await assert.rejects(() => extract.extractClinic(null, 'نص'), /no_provider/);
});
