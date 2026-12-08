'use strict';
// The demo strip: the demo says out loud that it is a demo, and only when
// DEMO_MODE is set. Without the flag the pages are byte-for-byte what they were.
//
// The second half is the console hint: a default password is printed only while
// it is still the password, on a demo and on a live install alike.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-demostrip-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';
delete process.env.DEMO_MODE;

const { open } = require('../src/db');
const app = require('../server');
const ownerPassword = require('../src/lib/ownerPassword');
const demoStrip = require('../src/lib/demoStrip');

const db = open(DB);

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}
function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const DEMO_AR = demoStrip.AR;
const DEMO_EN = demoStrip.EN;

test('without DEMO_MODE no page carries the strip', async () => {
  delete process.env.DEMO_MODE;
  const server = await listen();
  const port = server.address().port;
  try {
    for (const url of ['/demo', '/admin/login', '/inbox/login']) {
      const res = await get(port, url);
      assert.strictEqual(res.status, 200, url);
      assert.ok(!res.body.includes('demo-strip'), url + ' has no strip');
      assert.ok(!res.body.includes('DemoConsole2026'), url + ' does not name the demo console password');
      assert.ok(!res.body.includes('DemoOwner2026'), url + ' does not name the demo clinic password');
    }
  } finally {
    server.close();
  }
});

test('with DEMO_MODE the strip is on /demo and above both logins', async () => {
  process.env.DEMO_MODE = '1';
  const server = await listen();
  const port = server.address().port;
  try {
    for (const url of ['/demo', '/admin/login', '/inbox/login']) {
      const res = await get(port, url);
      assert.strictEqual(res.status, 200, url);
      assert.ok(res.body.includes('demo-strip'), url + ' carries the strip');
      assert.ok(res.body.includes(DEMO_AR), url + ' carries the Arabic line');
      assert.ok(res.body.includes('DemoConsole2026'), url + ' names the console password');
      assert.ok(res.body.includes('DemoOwner2026'), url + ' names the clinic password');
      assert.ok(res.body.includes('BS-100001'), url + ' names the clinic serial');
    }
  } finally {
    server.close();
  }
});

test('the strip follows the page language', () => {
  process.env.DEMO_MODE = '1';
  assert.ok(demoStrip.strip('ar').includes(DEMO_AR));
  assert.ok(demoStrip.strip('en').includes(DEMO_EN));
  assert.ok(!demoStrip.strip('en').includes(DEMO_AR));
  // The exact words the demo promises, in both languages.
  assert.ok(DEMO_AR.includes('البيانات هنا نموذجية لعيادة وهمية'));
  assert.ok(DEMO_AR.includes('أي تغيير يمسح نفسه عند إعادة التشغيل'));
  assert.ok(DEMO_EN.includes('sample data for a fictional clinic'));
  assert.ok(DEMO_EN.includes('changes are wiped when the service restarts'));
});

test('the console hint names admin123 only while that is still the password', async () => {
  delete process.env.DEMO_MODE;
  const server = await listen();
  const port = server.address().port;
  try {
    // Nobody has chosen a password yet: the hint is true, so it is shown.
    db.prepare("DELETE FROM app_keys WHERE name = 'admin_password_hash'").run();
    const before = await get(port, '/admin/login');
    assert.ok(before.body.includes('admin123'), 'the default is printed while it is the default');

    ownerPassword.set(db, 'Clinic-Owner-2026');
    const after = await get(port, '/admin/login');
    assert.ok(!after.body.includes('admin123'), 'the default is not printed once the owner sets one');
  } finally {
    server.close();
  }
});

test('on the demo the console hint shows the demo password, never admin123', async () => {
  process.env.DEMO_MODE = '1';
  db.prepare("DELETE FROM app_keys WHERE name = 'admin_password_hash'").run();
  const server = await listen();
  const port = server.address().port;
  try {
    const res = await get(port, '/admin/login');
    assert.ok(res.body.includes('DemoConsole2026'), 'names the demo console password');
    assert.ok(!res.body.includes('admin123'), 'never advertises the live default on the demo');
  } finally {
    server.close();
  }
});

test('isDefault is true only with no stored hash and the built-in default', () => {
  db.prepare("DELETE FROM app_keys WHERE name = 'admin_password_hash'").run();
  const saved = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_PASSWORD = 'admin123';
  assert.strictEqual(ownerPassword.isDefault(db), true);
  process.env.ADMIN_PASSWORD = 'something-else';
  assert.strictEqual(ownerPassword.isDefault(db), false);
  process.env.ADMIN_PASSWORD = saved;
  ownerPassword.set(db, 'Chosen-2026-pass');
  assert.strictEqual(ownerPassword.isDefault(db), false);
});
