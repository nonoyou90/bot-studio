'use strict';
// The five examples on the assistant screen are the demo's best feature, so
// every one of them has to work with no model key - and every one has to show a
// change. An example that parses into «من قصير إلى قصير» reads as a dead end to
// a stranger trying the product for the first time.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-assistant-examples-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const demo = require('../src/lib/demo');
const assistant = require('../src/lib/assistant');

const db = open(DB);
const seeded = demo.seed(db);
const bizId = seeded.businessId;

test('كل مثال في شاشة المساعد يشتغل على بيانات العرض', async () => {
  assert.equal(assistant.EXAMPLES.length, 5, 'خمسة أمثلة، ولا واحد ناقص');
  for (const example of assistant.EXAMPLES) {
    const change = await assistant.preview(db, bizId, example);
    assert.ok(change.ok, 'المثال ما انفهمش: ' + example + ' -> ' + (change.message || change.error));
    assert.ok(change.action, 'المثال ما طلع بتغيير: ' + example);
  }
});

test('كل مثال يعرض قبل غير بعد', async () => {
  for (const example of assistant.EXAMPLES) {
    const change = await assistant.preview(db, bizId, example);
    const before = String(change.before == null ? '' : change.before);
    const after = String(change.after == null ? '' : change.after);
    assert.ok(after.length > 0, 'ما فيه بعد للتغيير: ' + example);
    assert.notEqual(before, after, 'التغيير ما يغيّر شي: ' + example + ' (' + before + ')');
  }
});
