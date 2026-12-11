'use strict';
// The field-rep composer: one self-contained page, served as written at
// /composer, open to anyone. It keeps its own message numbering in localStorage,
// which only works from a real origin, so the route is what makes it usable.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-composer-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const app = require('../server');

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers: { cookie: '' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

test('/composer يعرض الملف نفسه زي ما هو، من غير تسجيل دخول', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const res = await get(port, '/composer');
    assert.strictEqual(res.status, 200);
    assert.match(String(res.type), /text\/html/);
    const onDisk = fs.readFileSync(path.join(__dirname, '..', 'public', 'composer.html'));
    assert.ok(res.body.equals(onDisk), 'الصفحة اللي انعرضت مش نفس الملف');
    // What makes it the rep's tool and not a template.
    assert.match(res.body.toString(), /localStorage/);
  } finally {
    server.close();
  }
});

test('الملف ما ينعرض على /composer.html', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const res = await get(port, '/composer.html');
    assert.strictEqual(res.status, 404, 'الملف متاح على مسار تاني');
  } finally {
    server.close();
  }
});
