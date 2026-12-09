'use strict';
// الباب اللي يدخّل الموافقة من الاستقبال: المريض قالها في العيادة أو على التلفون،
// والموظف يسجّلها بيده، والاسم اللي سجّلها يبقى معها كدليل.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-staffconsent-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const signup = require('../src/lib/signup');
const crm = require('../src/lib/crm');
const consent = require('../src/lib/consent');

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

async function signedIn(port) {
  const db = open(DB);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('DELETE FROM businesses').run();
  db.prepare('DELETE FROM serials').run();
  db.exec('PRAGMA foreign_keys = ON');
  const out = signup.provision(db, {
    name: 'عيادة الاستقبال', owner: 'د. ريم', phone: '+966 55 800 4000',
    email: 'desk@clinic.sa', city: 'الرياض', password: 'Rima-2026-clinic', source: 'signup',
  });
  const customer = crm.ensureCustomer(db, out.businessId, { name: 'نورة', phone: '+966 55 444 0001' });
  const login = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port },
    body: form({ serial: out.serial, password: 'Rima-2026-clinic' }),
  });
  const cookie = String(login.headers['set-cookie'] || '').split(';')[0];
  return { db, out, customer, cookie };
}

test('الاستقبال يسجّل موافقة تسويقية، والاسم يبقى معها', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const { db, out, customer, cookie } = await signedIn(port);
    assert.equal(consent.state(db, out.businessId, '+966 55 444 0001').state, consent.MISSING);

    const res = await request(port, '/customers/' + customer.id + '/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port, cookie },
      body: form({ consent_state: 'granted', scope: 'marketing', note: 'قالتها في الاستقبال' }),
    });
    assert.equal(res.status, 302);
    assert.match(decodeURIComponent(String(res.headers.location)), /ok=/);

    const st = consent.state(db, out.businessId, '+966 55 444 0001');
    assert.equal(st.state, consent.GRANTED);
    assert.equal(st.scope, 'marketing');
    assert.equal(st.source, 'staff');
    const row = consent.history(db, out.businessId, '+966 55 444 0001')[0];
    assert.match(String(row.note), /ريم/, 'the name of the person who took it is the evidence');
    assert.match(String(row.note), /الاستقبال/);
  } finally {
    server.close();
  }
});

test('والسحب ينكتب بنفس الطريق', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const { db, out, customer, cookie } = await signedIn(port);
    await request(port, '/customers/' + customer.id + '/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port, cookie },
      body: form({ consent_state: 'granted', scope: 'both' }),
    });
    await request(port, '/customers/' + customer.id + '/consent', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://127.0.0.1:' + port, cookie },
      body: form({ consent_state: 'withdrawn', scope: 'both' }),
    });
    const st = consent.state(db, out.businessId, '+966 55 444 0001');
    assert.equal(st.state, consent.WITHDRAWN);
    assert.equal(consent.history(db, out.businessId, '+966 55 444 0001').length, 2, 'the yes stays in the history');
  } finally {
    server.close();
  }
});
