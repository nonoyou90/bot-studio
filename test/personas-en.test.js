'use strict';
// الشخصيات بالإنجليزي: الليبلات إنجليزي، والقيمة اللي بتتحفظ تفضل عربي زي ما
// باقي البرنامج بيتعامل معاها، فشخصية اتحفظت من شاشة إنجليزي هي نفس الصف.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-personas-en-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const personas = require('../src/lib/personas');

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
    req.end(opts.body || undefined);
  });
}

function post(port, urlPath, form, cookie) {
  return request(port, urlPath, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(form),
      Cookie: cookie || '',
    },
    body: form,
  });
}

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM personas').run();
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الشخصيات', 'per', 'الرياض', '0116666666', '966116666666', 'Asia/Riyadh', 'SAR', 'BS-783001', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', '0116666666', 'owner')").run(biz);
  const made = personas.create(db, biz, { name: 'سارة الهادية', tone: 'ودود', dialect: 'خليجي', reply_length: 'قصير' });
  assert.ok(made, 'a personality exists for the test');
  return biz;
}

async function signIn(port) {
  const login = await post(port, '/inbox/login', 'serial=BS-783001&phone=0116666666');
  return (login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ') + '; bs-lang=en';
}

test('شاشة الشخصيات بالإنجليزي: الليبل إنجليزي والقيمة عربي', async (t) => {
  seed();
  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const cookie = await signIn(port);

  const page = await request(port, '/personas', { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  assert.match(page.body, /<html lang="en" dir="ltr"/);
  for (const label of ['Personalities', 'Saved personalities', 'A new personality', 'Personality name',
    'Bot name', 'Dialect', 'Tone', 'Reply length', 'Greeting', 'Emoji and sharing',
    'Uses light emoji', 'Save the personality', 'Apply to the bot', 'Edit', 'Delete']) {
    assert.ok(page.body.includes(label), 'مفيش ليبل إنجليزي: ' + label);
  }
  // الليبل إنجليزي والقيمة اللي بتتحفظ عربي
  assert.match(page.body, /<option value="خليجي"[^>]*>Gulf<\/option>/, 'قيمة اللهجة اتغيّرت');
  assert.match(page.body, /<option value="ودود"[^>]*>Friendly<\/option>/, 'قيمة النبرة اتغيّرت');
  // اسم الشخصية اللي كتبته العيادة زي ما هو
  assert.ok(page.body.includes('سارة الهادية'), 'اسم الشخصية اتغيّر');
  for (const leftover of ['شخصية جديدة', 'اسم الشخصية', 'حفظ الشخصية', 'تطبيق على البوت']) {
    assert.ok(!page.body.includes(leftover), 'ليبل عربي في الواجهة الإنجليزي: ' + leftover);
  }

  // الحفظ من الشاشة الإنجليزي بيكتب نفس القيمة العربي
  const made = await post(port, '/personas/create',
    'name=' + encodeURIComponent('شخصية من الإنجليزي') + '&tone=' + encodeURIComponent('رسمي')
    + '&dialect=' + encodeURIComponent('فصحى') + '&reply_length=' + encodeURIComponent('متوسط')
    + '&greeting=' + encodeURIComponent('حياك الله') + '&use_emoji=1&shared=0', cookie);
  assert.equal(made.status, 302);
  assert.match(decodeURIComponent(String(made.headers.location || '').replace(/\+/g, ' ')), /Personality saved/);
  const db = open(DB);
  const row = db.prepare("SELECT tone, dialect, reply_length FROM personas WHERE name = 'شخصية من الإنجليزي'").get();
  assert.ok(row, 'الشخصية ما اتحفظتش');
  assert.equal(row.tone, 'رسمي');
  assert.equal(row.dialect, 'فصحى');
  assert.equal(row.reply_length, 'متوسط');
});
