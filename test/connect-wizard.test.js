'use strict';
// ربط رقم واتساب: الخطوات بالترتيب، وكل خطوة بتتحقق من رد ميتا.
//
// العيادة اللي بتبدأ عندهاش توكن ولا معرّفات، ومش عارفة إن لازم تسجل الويب هوك
// قبل ما تفحص. المعالج بيمشي الخطوات ورا بعض، وبيوقف عند أول واحدة ميتا ما
// قبلتهاش — وما بيقول «مربوط» على رقم ما حد شافش رد ميتا عنه.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const connect = require('../src/lib/connect');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الربط', 'connect', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960101', 'سارة')`
  ).run().lastInsertRowid;
  return { db, biz };
}

function reply(status, body, extra) {
  return Object.assign({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }, extra || {});
}

// One fake network, routing by URL the way Meta and our own endpoint would.
function network(opts) {
  const o = opts || {};
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/subscribed_apps')) return reply(o.subscribedStatus || 200, o.subscribedBody || { success: true });
    if (u.includes('/messages')) return reply(o.sendStatus || 200, o.sendBody || { messaging_product: 'whatsapp', messages: [{ id: 'wamid.TEST1' }] });
    if (u.includes('fields=display_phone_number')) {
      return reply(o.checkStatus || 200, o.checkBody || {
        display_phone_number: '+966 55 111 2233', verified_name: 'عيادة النور', quality_rating: 'GREEN', status: 'CONNECTED',
      });
    }
    if (u.startsWith('https://clinic.example/webhook/whatsapp')) {
      // Our own webhook, asked the way Meta asks it: echo the challenge back.
      const challenge = (u.match(/hub\.challenge=([^&]+)/) || [])[1] || '';
      return { ok: true, status: 200, text: async () => decodeURIComponent(challenge), json: async () => ({}) };
    }
    return reply(404, {});
  };
  return { calls, fetchImpl };
}

const INPUT = {
  phone_number_id: 'PN-7788',
  waba_id: 'WABA-7788',
  access_token: 'EAAG-permanent',
  verify_token: 'verify-7788',
  provider: 'meta',
  public_base: 'https://clinic.example',
  test_to: '966551112233',
};

test('الربط الكامل: أربع خطوات، وكل واحدة من رد ميتا نفسه', async () => {
  const { db, biz } = clinic();
  const net = network();
  const out = await connect.run(db, biz, INPUT, { fetchImpl: net.fetchImpl });

  assert.deepStrictEqual(out.steps.map((s) => s.key), ['account', 'token', 'hook', 'test']);
  assert.deepStrictEqual(out.steps.map((s) => s.state), ['ok', 'ok', 'ok', 'ok']);
  assert.strictEqual(out.connected, true);

  const row = channels.get(db, biz, 'whatsapp');
  assert.strictEqual(row.status, 'connected', 'الرقم مربوط بعد ما ميتا قبلت الرسالة');
  assert.strictEqual(row.display_phone, '+966 55 111 2233', 'رقم الرقم المعروض محفوظ من رد ميتا');
  assert.ok(row.token_enc && row.token_enc !== 'EAAG-permanent', 'التوكن مشفّر في القاعدة');
  assert.strictEqual(row.token, 'EAAG-permanent', 'ويتفكّ داخل المنصة');
  assert.strictEqual(row.verify_token, 'verify-7788');
  assert.ok(net.calls.some((u) => u.includes('subscribed_apps')), 'سجلنا الويب هوك عند ميتا');
  assert.ok(net.calls.some((u) => u.includes('/messages')), 'رسالة التجربة خرجت');
});

test('توكن ميت: الخطوة تفشل برمز ميتا، والرقم ما ينقال عنه مربوط', async () => {
  const { db, biz } = clinic();
  const net = network({
    checkStatus: 401,
    checkBody: { error: { message: 'Invalid OAuth access token', code: 190, type: 'OAuthException' } },
  });
  const out = await connect.run(db, biz, INPUT, { fetchImpl: net.fetchImpl });

  const tokenStep = out.steps.find((s) => s.key === 'token');
  assert.strictEqual(tokenStep.state, 'fail');
  assert.match(tokenStep.detail, /190/, 'رمز ميتا نفسه في السطر، مش كلام عام');
  assert.strictEqual(out.steps.find((s) => s.key === 'hook').state, 'skip', 'ما نكملش ويب هوك على توكن ميت');
  assert.strictEqual(out.connected, false);

  const row = channels.get(db, biz, 'whatsapp');
  assert.notStrictEqual(row.status, 'connected', 'الرقم ما اتصفهش مربوط');
  assert.ok(!net.calls.some((u) => u.includes('subscribed_apps')), 'ما لمّسنا حساب واتساب بتوكن ميت');
});

test('بدون رابط HTTPS عام: الوقفة سببها الرابط، مش ميتا', async () => {
  const { db, biz } = clinic();
  const net = network();
  const out = await connect.run(db, biz, Object.assign({}, INPUT, { public_base: 'http://localhost:3000' }), { fetchImpl: net.fetchImpl });

  const hook = out.steps.find((s) => s.key === 'hook');
  assert.strictEqual(hook.state, 'fail');
  assert.match(hook.detail, /HTTPS/);
  assert.strictEqual(out.connected, false);
  assert.ok(!net.calls.some((u) => u.includes('subscribed_apps')), 'ما حاولنا نسجل رابط مش عام');
});

test('رسالة التجربة لو ميتا رفضتها: الربط تام والرسالة لأ', async () => {
  const { db, biz } = clinic();
  const net = network({
    sendStatus: 400,
    sendBody: { error: { message: 'Message outside the 24h window', code: 131047 } },
  });
  const out = await connect.run(db, biz, INPUT, { fetchImpl: net.fetchImpl });

  assert.strictEqual(out.connected, true, 'الرقم مربوط: التوكن والويب هوك شغالين');
  const testStep = out.steps.find((s) => s.key === 'test');
  assert.strictEqual(testStep.state, 'fail');
  assert.match(testStep.detail, /131047/, 'سبب الرفض من ميتا مكتوب برقمه');
});

test('شاشة الحالة: أربع خطوات، والربط ما بيظهرش قبل ما يتحقق', async () => {
  const { db, biz } = clinic();
  const before = connect.state(db, biz);
  assert.deepStrictEqual(before.steps.map((s) => s.key), ['account', 'token', 'hook', 'test']);
  assert.ok(before.steps.every((s) => s.state === 'todo'), 'عيادة جديدة: مفيش خطوة متعلمة');
  assert.strictEqual(before.connected, false);

  const net = network();
  await connect.run(db, biz, INPUT, { fetchImpl: net.fetchImpl });
  const after = connect.state(db, biz);
  assert.ok(after.steps.every((s) => s.state === 'ok'), 'بعد الربط كل الخطوات متعلمة');
  assert.strictEqual(after.connected, true);
});

test('ربط بضغطة من فيسبوك: مش مفعّل غير لما إعداد تطبيق ميتا يبقى موجود', async () => {
  const saved = {
    id: process.env.META_APP_ID, config: process.env.META_ES_CONFIG_ID, secret: process.env.META_APP_SECRET,
  };
  delete process.env.META_APP_ID;
  delete process.env.META_ES_CONFIG_ID;
  delete process.env.META_APP_SECRET;
  try {
    assert.strictEqual(connect.embedded().ready, false);
    const off = await connect.exchangeCode('code-123', { fetchImpl: async () => reply(200, {}) });
    assert.strictEqual(off.ok, false);
    assert.strictEqual(off.reason, 'not_configured');

    process.env.META_APP_ID = '111';
    process.env.META_ES_CONFIG_ID = '222';
    process.env.META_APP_SECRET = 'shh';
    assert.strictEqual(connect.embedded().ready, true);
    const on = await connect.exchangeCode('code-123', {
      fetchImpl: async (url) => {
        assert.match(String(url), /oauth\/access_token/);
        assert.match(String(url), /code=code-123/);
        return reply(200, { access_token: 'EAAG-from-code' });
      },
    });
    assert.strictEqual(on.ok, true);
    assert.strictEqual(on.token, 'EAAG-from-code');
  } finally {
    const put = (k, v) => { if (v == null) delete process.env[k]; else process.env[k] = v; };
    put('META_APP_ID', saved.id);
    put('META_ES_CONFIG_ID', saved.config);
    put('META_APP_SECRET', saved.secret);
  }
});
