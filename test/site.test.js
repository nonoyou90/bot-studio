'use strict';
// The public site says only what the product does.
//
// Two things are worth a test here. The first is that a visitor can read every
// page and that the request form actually lands a lead in the owner panel. The
// second is the promise rule: the site may not advertise a free trial, a
// self-serve signup, a card payment or a channel the product does not have, and
// that is a rule that will get broken by a well-meaning copy edit unless
// something fails when it does.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-site-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(port, urlPath, options) {
  const opts = Object.assign({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: {} }, options || {});
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function form(data) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(new URLSearchParams(data).toString()) },
    body: new URLSearchParams(data).toString(),
  };
}

const PAGES = ['/', '/what', '/how', '/pricing', '/faq', '/about', '/privacy', '/terms', '/start'];

test('every public page renders in Arabic, right to left', async (t) => {
  const server = await listen();
  t.after(() => server.close());
  const port = server.address().port;

  for (const urlPath of PAGES) {
    const res = await request(port, urlPath);
    assert.equal(res.status, 200, urlPath + ' answered ' + res.status);
    assert.match(res.body, /<html lang="ar" dir="rtl"/, urlPath + ' is not an Arabic RTL page');
    assert.match(res.body, /mk-head/, urlPath + ' has no site header');
    assert.doesNotMatch(res.body, /<aside class="rail side"/, urlPath + ' rendered the app rail for a visitor');
  }
});

test('the site never promises what the product does not do', async (t) => {
  const server = await listen();
  t.after(() => server.close());
  const port = server.address().port;

  // A free trial, self-serve signup, card payment, or a channel we do not have.
  const forbidden = [
    'تجربة مجانية',
    'جرّب مجانًا',
    'جرّب مجانا',
    'سجل الآن',
    'أنشئ حسابك',
    'الدفع بالبطاقة',
    'بطاقة الائتمان',
    'إنستقرام',
    'انستقرام',
    'مكالمات',
    'باللغة الإنجليزية',
  ];
  for (const urlPath of PAGES) {
    const res = await request(port, urlPath);
    for (const phrase of forbidden) {
      assert.ok(
        !res.body.includes(phrase),
        urlPath + ' claims "' + phrase + '", which the product does not do today'
      );
    }
  }
});

test('pricing comes from the plans the product actually bills', async (t) => {
  const server = await listen();
  t.after(() => server.close());
  const port = server.address().port;
  const plans = require('../src/lib/plans');

  const { open } = require('../src/db');
  const db = open(DB);
  const rows = plans.planRows(db);
  assert.ok(rows.length >= 2, 'two starter plans ship with the product');
  const res = await request(port, '/pricing');
  for (const row of rows) {
    assert.ok(res.body.includes(row.name), 'the pricing page is missing the ' + row.key + ' plan');
  }
  // No invented money: an amount the owner has not set is shown as not set.
  assert.ok(res.body.includes('الأسعار تحدد لكل عيادة على حدة'), 'an unset amount is one honest line, not a price');
  assert.ok(!res.body.includes('299'), 'no price the owner never set appears on the page');

  plans.savePlan(db, rows[0].key, { name: rows[0].name, price_monthly: 350, message_allowance: 500, trial_days: 14 });
  const after = await request(port, '/pricing');
  assert.ok(after.body.includes('350'), 'the price the owner set is the price the page shows');
});

test('the request form lands a lead the owner can open', async (t) => {
  const server = await listen();
  t.after(() => server.close());
  const port = server.address().port;
  const db = open(DB);

  const res = await request(port, '/start', form({
    business_name: 'عيادة الاختبار',
    city: 'الرياض',
    phone: '0551234567',
    need: 'بوت يحجز ويجاوب على الأسعار',
  }));
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/start/done');

  const row = db.prepare("SELECT * FROM site_leads WHERE business_name = 'عيادة الاختبار'").get();
  assert.ok(row, 'the lead was not written');
  assert.equal(row.status, 'new');
  assert.equal(row.city, 'الرياض');
});

test('a request without a usable phone number is refused, not stored', async (t) => {
  const server = await listen();
  t.after(() => server.close());
  const port = server.address().port;
  const db = open(DB);

  const before = db.prepare('SELECT COUNT(*) c FROM site_leads').get().c;
  const res = await request(port, '/start', form({ business_name: 'عيادة بلا رقم', phone: '12' }));
  assert.equal(res.status, 400);
  assert.match(res.body, /رقم الجوال ناقص/);
  const after = db.prepare('SELECT COUNT(*) c FROM site_leads').get().c;
  assert.equal(after, before, 'a refused request still wrote a row');
});
