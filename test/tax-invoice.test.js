'use strict';
// الفاتورة الضريبية: التفكيك والـQR وبيانات البائع، والدفع الإلكتروني كواجهة
// واحدة بتقول «مش متوصّلة» بصراحة قبل ما أي بوابة تتحدد.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-tax-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const tax = require('../src/lib/tax');
const pay = require('../src/lib/pay');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الفاتورة', 'tax', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960202', 'سارة')`
  ).run().lastInsertRowid;
  return { db, biz };
}

test('المبلغ شامل الضريبة بيتفكّ لصافي وضريبة، ومجموعهم هو المبلغ', () => {
  const a = tax.breakdown(1150, 15);
  assert.deepStrictEqual(a, { total: 1150, net: 1000, vat: 150, rate: 15 });
  const b = tax.breakdown(100, 15);
  assert.strictEqual(b.net, 86.96);
  assert.strictEqual(b.vat, 13.04);
  assert.strictEqual(Math.round((b.net + b.vat) * 100) / 100, 100, 'الصافي + الضريبة = الإجمالي');
  const c = tax.breakdown(500, 0);
  assert.deepStrictEqual(c, { total: 500, net: 500, vat: 0, rate: 0 }, 'نسبة صفر = فاتورة بدون ضريبة');
});

test('الـQR بيحمل الخمس حقول بترتيبها وأطوالها', () => {
  const payload = tax.tlv({
    sellerName: 'عيادة النور', vatNumber: '310000000000003', issuedAt: '2026-12-08T00:00:00Z', total: 1150, vat: 150,
  });
  const raw = Buffer.from(payload, 'base64');
  const read = [];
  let at = 0;
  while (at < raw.length) {
    const tag = raw[at];
    const len = raw[at + 1];
    const value = raw.slice(at + 2, at + 2 + len).toString('utf8');
    read.push([tag, value]);
    at += 2 + len;
  }
  assert.deepStrictEqual(read, [
    [1, 'عيادة النور'],
    [2, '310000000000003'],
    [3, '2026-12-08T00:00:00Z'],
    [4, '1150.00'],
    [5, '150.00'],
  ]);
});

test('الفاتورة: بيانات البائع الفاضية بتتكتب «ما تحدد»، والـQR بيترسم', () => {
  const { db, biz } = clinic();
  const invoice = { number: 'INV-1', plan_key: 'basic', amount: 1150, status: 'due', period_label: 'ديسمبر', issued_at: '2026-12-08 09:00:00' };
  const blank = tax.document(db, invoice, { name: 'عيادة', city: 'الرياض', phone: '011' });
  assert.strictEqual(blank.seller.vatNumber, '', 'ما فيه رقم ضريبي مخترع');
  assert.strictEqual(blank.split.net, 1000);
  assert.match(blank.qrSvg, /^<svg/, 'الـQR صورة SVG جوه الصفحة');
  assert.match(blank.qrSvg, /<path d="M/, 'فيها المربعات');

  tax.save(db, { seller_name: 'شركة المنصة', vat_number: '310000000000003', seller_address: 'الرياض', vat_rate: '15' });
  const full = tax.document(db, invoice, { name: 'عيادة', city: 'الرياض', phone: '011' });
  assert.strictEqual(full.seller.vatNumber, '310000000000003');
  assert.strictEqual(full.seller.sellerName, 'شركة المنصة');
  const raw = Buffer.from(full.payload, 'base64').toString('utf8');
  assert.ok(raw.includes('310000000000003'), 'الرقم الضريبي جوه رمز الفاتورة');
  assert.ok(raw.includes('1150.00'));
  assert.strictEqual(full.qrSvg === blank.qrSvg, false, 'الرمز بيتغير لما البيانات تتغير');
  db.close();
});

test('الدفع: من غير بوابة، الواجهة بتقول «مش متوصّلة» وما بتحاولش تتصّل بأي حد', async () => {
  const saved = { provider: process.env.PAY_PROVIDER, key: process.env.MOYASAR_SECRET_KEY };
  delete process.env.PAY_PROVIDER;
  delete process.env.MOYASAR_SECRET_KEY;
  try {
    let called = 0;
    const out = await pay.createLink({ number: 'INV-1', amount: 1150 }, { fetchImpl: async () => { called += 1; return { ok: true, status: 200, json: async () => ({}) }; } });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.reason, 'not_configured');
    assert.strictEqual(called, 0, 'ما فيه أي اتصال من غير مفتاح');
    assert.strictEqual(pay.config().ready, false);
  } finally {
    if (saved.provider != null) process.env.PAY_PROVIDER = saved.provider;
    if (saved.key != null) process.env.MOYASAR_SECRET_KEY = saved.key;
  }
});

test('الدفع: ميسر بياخد المبلغ بالهللات ويرجّع رابط الدفع', async () => {
  process.env.PAY_PROVIDER = 'moyasar';
  process.env.MOYASAR_SECRET_KEY = 'sk_test_123';
  let seen = null;
  const out = await pay.createLink({ number: 'INV-7', amount: 1150 }, {
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init };
      return { ok: true, status: 200, json: async () => ({ id: 'inv_1', url: 'https://pay.moyasar.com/inv_1' }) };
    },
  });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.url, 'https://pay.moyasar.com/inv_1');
  assert.strictEqual(seen.url, 'https://api.moyasar.com/v1/invoices');
  const body = JSON.parse(seen.init.body);
  assert.strictEqual(body.amount, 115000, 'الهللات، مش الريال');
  assert.strictEqual(body.currency, 'SAR');
  assert.match(seen.init.headers.Authorization, /^Basic /);
  delete process.env.PAY_PROVIDER;
  delete process.env.MOYASAR_SECRET_KEY;
});

test('الدفع: تاب بياخد المبلغ العشري ويرجّع رابط المعاملة', async () => {
  process.env.PAY_PROVIDER = 'tap';
  process.env.TAP_SECRET_KEY = 'sk_tap';
  let seen = null;
  const out = await pay.createLink({ number: 'INV-9', amount: 1150 }, {
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init };
      return { ok: true, status: 200, json: async () => ({ id: 'chg_1', transaction: { url: 'https://tap.company/pay/chg_1' } }) };
    },
  });
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.url, 'https://tap.company/pay/chg_1');
  assert.strictEqual(seen.url, 'https://api.tap.company/v2/charges');
  assert.strictEqual(JSON.parse(seen.init.body).amount, 1150, 'تاب بياخد المبلغ العشري');
  delete process.env.PAY_PROVIDER;
  delete process.env.TAP_SECRET_KEY;
});

test('الدفع: رفض البوابة بيوصل بنصّه، مش برسالة عامة', async () => {
  process.env.PAY_PROVIDER = 'moyasar';
  process.env.MOYASAR_SECRET_KEY = 'sk_test_123';
  const out = await pay.createLink({ number: 'INV-3', amount: 100 }, {
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: 'Invalid API key' }) }),
  });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.http, 401);
  assert.match(out.error, /Invalid API key/);
  delete process.env.PAY_PROVIDER;
  delete process.env.MOYASAR_SECRET_KEY;
});

// The page a clinic's accountant opens: it has to carry the VAT number, the
// split, and the QR, and it has to say «ما تحدد» when the owner has not filled
// the seller data in yet.
test('صفحة الفاتورة: الرقم الضريبي والضريبة والـQR على الصفحة', async () => {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM platform_settings').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الفاتورة', 'taxpage', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960203', 'سارة')`
  ).run().lastInsertRowid;
  const id = db.prepare(
    `INSERT INTO invoices (business_id, number, plan_key, amount, status, period_label, issued_at)
     VALUES (?, 'INV-2026-0001', 'basic', 1150, 'due', 'ديسمبر 2026', '2026-12-08 09:00:00')`
  ).run(biz).lastInsertRowid;
  db.close();

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(base + '/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
    body: 'password=' + encodeURIComponent(process.env.ADMIN_PASSWORD || 'admin123'),
    redirect: 'manual',
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const save = await fetch(base + '/billing/seller', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base, Cookie: cookie },
    body: 'seller_name=' + encodeURIComponent('شركة المنصة') + '&vat_number=310000000000003&seller_address=' + encodeURIComponent('الرياض') + '&vat_rate=15',
    redirect: 'manual',
  });
  assert.ok(save.status >= 300 && save.status < 400, 'حفظ بيانات البائع رجّع تحويل');

  const page = await fetch(base + '/billing/invoice/' + id, { headers: { Cookie: cookie } });
  const html = await page.text();
  assert.strictEqual(page.status, 200);
  assert.match(html, /فاتورة ضريبية/);
  assert.match(html, /310000000000003/, 'الرقم الضريبي مطبوع');
  assert.match(html, /شركة المنصة/);
  assert.match(html, /ضريبة القيمة المضافة \(15%\)/);
  assert.match(html, /1,000\.00/, 'الصافي');
  assert.match(html, /150\.00/, 'الضريبة');
  assert.match(html, /1,150\.00/, 'الإجمالي');
  assert.match(html, /<svg[^>]*aria-label="QR"/, 'رمز الفاتورة موجود');
  assert.match(html, /ما هو موصول بعد/, 'البوابة ما هي موصولة، والصفحة تقول ذلك');

  server.close();
});
