'use strict';
// الباب التاني للموافقة: العيادة عندها ملف قديم فيه أرقام مرضىها، والملف نفسه هو
// اللي بيقول مين وافق على الرسائل التسويقية. الملف بيقى دليل، والسطر اللي جت منه
// الموافقة بيتكتب معاها.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-importconsent-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');
const importer = require('../src/lib/importer');
const consent = require('../src/lib/consent');

function clinics() {
  const db = open(DB);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM serials').run();
  db.exec('PRAGMA foreign_keys = ON');
  const out = signup.provision(db, {
    name: 'عيادة الملف القديم', owner: 'د. سلمى', phone: '+966 55 800 9000',
    email: 'old@clinic.sa', city: 'الرياض', password: 'Salma-2026-clinic', source: 'signup',
  });
  return { db, a: out.businessId, out };
}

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
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
function form(values) { return new URLSearchParams(values).toString(); }

test('العمود بيقبل اللي الملفات القديمة بتكتبه، والباقي لا', () => {
  for (const yes of ['نعم', 'أيوه', 'ايوه', 'yes', 'Y', '1', 'true', 'موافق', 'نعم.']) {
    assert.equal(importer.consentYes(yes), true, yes + ' is a yes');
  }
  for (const no of ['', ' ', 'لا', 'no', '0', '2', 'مش موافق', 'نع', '?', null, undefined, 'maybe']) {
    assert.equal(importer.consentYes(no), false, String(no) + ' is not a yes');
  }
});

test('المعاينة بتقول كام سطر عليه موافقة قبل ما يتكتب أي حاجة', () => {
  const { db, a } = clinics();
  const planned = importer.plan(db, a, 'patients', [
    'الاسم,الجوال,موافقة تسويقية',
    'هند,0501112223,نعم',
    'سعد,0500000777,',
    'نورة,0500000888,لا',
    'هند تاني,0501112223,نعم',
  ].join('\n'));
  assert.equal(planned.ok, true);
  assert.equal(planned.counts.add, 3);
  assert.equal(planned.counts.marketing, 1, 'only the line that will be added with a yes counts');
  assert.equal(planned.rows[0].marketing, true);
  assert.equal(planned.rows[1].marketing, false, 'a blank cell is not a yes');
  assert.equal(planned.rows[2].marketing, false);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM customers WHERE business_id = ?').get(a).c, 0, 'a preview writes nothing');
});

test('الكتابة بتسجّل الموافقة، والسطر اللي جت منه هو الدليل', () => {
  const { db, a } = clinics();
  const planned = importer.plan(db, a, 'patients', [
    'الاسم,الجوال,موافقة تسويقية',
    'هند,0501112223,نعم',
    'سعد,0500000777,',
  ].join('\n'));
  const result = importer.apply(db, a, 'patients', planned);
  assert.deepEqual(result, { added: 2, skipped: 0, granted: 1, held: 0 });

  const yes = consent.state(db, a, '+966501112223');
  assert.equal(yes.state, consent.GRANTED);
  assert.equal(yes.scope, 'marketing');
  assert.equal(yes.source, 'import');
  const row = consent.history(db, a, '+966501112223')[0];
  assert.match(String(row.note), /سطر 2/, 'the line in the file is where the yes can be pointed at');

  assert.equal(consent.state(db, a, '+966500000777').state, consent.MISSING, 'silence stays missing, not a quiet no');
});

test('رقم سحب موافقته قبل كده ما بترجع له موافقة من ملف قديم', () => {
  const { db, a } = clinics();
  consent.withdraw(db, { businessId: a, phone: '+966501112223', scope: 'both', source: 'whatsapp', note: 'قال لا' });
  const planned = importer.plan(db, a, 'patients', 'الاسم,الجوال,الموافقة\nهند,0501112223,نعم\n');
  const result = importer.apply(db, a, 'patients', planned);
  assert.equal(result.added, 1);
  assert.equal(result.granted, 0);
  assert.equal(result.held, 1);
  assert.equal(consent.state(db, a, '+966501112223').state, consent.WITHDRAWN);
});

test('المعاينة والكتابة من الشاشة: العدد قبل، والنتيجة بعد', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const db = open(DB);
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('DELETE FROM businesses').run();
    db.prepare('DELETE FROM serials').run();
    db.exec('PRAGMA foreign_keys = ON');
    const out = signup.provision(db, {
      name: 'عيادة الاستيراد', owner: 'د. سلمى', phone: '+966 55 800 9001',
      email: 'imp@clinic.sa', city: 'الرياض', password: 'Salma-2026-clinic', source: 'signup',
    });
    const login = await request(port, '/inbox/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port },
      body: form({ serial: out.serial, password: 'Salma-2026-clinic' }),
    });
    const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
    const text = 'الاسم,الجوال,موافقة تسويقية\nهند,0501112223,نعم\nسعد,0500000777,لا\n';

    const preview = await request(port, '/import/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port, cookie },
      body: form({ kind: 'patients', text }),
    });
    assert.equal(preview.status, 200);
    assert.match(preview.body, /عليهم موافقة تسويقية/, 'the count is on the preview');
    assert.match(preview.body, /السكوت ما هو موافقة/, 'and the rule is said where the file is read');

    const applied = await request(port, '/import/apply', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port, cookie },
      body: form({ kind: 'patients', text }),
    });
    assert.equal(applied.status, 302);
    const flash = decodeURIComponent(String(applied.headers.location)).replace(/\+/g, ' ');
    assert.match(flash, /سجلنا 1 موافقة تسويقية/, 'the clinic is told what was recorded');
    assert.equal(consent.state(db, out.businessId, '+966501112223').state, consent.GRANTED);
    assert.equal(consent.state(db, out.businessId, '+966500000777').state, consent.MISSING);
  } finally {
    server.close();
  }
});
