'use strict';
// The public demo clinic: one tenant, clearly marked, and unable to touch a
// real clinic's rows. Tested through the real HTTP surface, the way a visitor
// uses it.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-demo-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';

const { open } = require('../src/db');
const app = require('../server');
const demo = require('../src/lib/demo');

const db = open(DB);

// A real clinic that must stay exactly as it is.
const realId = db.prepare(
  `INSERT INTO businesses (name, slug, city, timezone, currency, serial, bot_name)
   VALUES ('عيادة حقيقية', 'real-clinic', 'الرياض', 'Asia/Riyadh', 'SAR', 'BS-888888', 'هند')`
).run().lastInsertRowid;
const realService = db.prepare(
  "INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف', 111, 30)"
).run(realId).lastInsertRowid;
const realDoctor = db.prepare("INSERT INTO doctors (business_id, name) VALUES (?, 'د. حقيقي')").run(realId).lastInsertRowid;
db.prepare(
  `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status)
   VALUES (?, ?, ?, 'مريض حقيقي', '0550000000', '2026-12-20 10:00', '2026-12-20 10:30', 'confirmed')`
).run(realId, realDoctor, realService);

function realSnapshot() {
  return {
    services: db.prepare('SELECT COUNT(*) c FROM services WHERE business_id = ?').get(realId).c,
    doctors: db.prepare('SELECT COUNT(*) c FROM doctors WHERE business_id = ?').get(realId).c,
    bookings: db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(realId).c,
    sessions: db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?').get(realId).c,
    handoffs: db.prepare('SELECT COUNT(*) c FROM handoffs WHERE business_id = ?').get(realId).c,
    name: db.prepare('SELECT name FROM businesses WHERE id = ?').get(realId).name,
  };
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
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test('العرض التجريبي: عيادة واحدة معلَّمة، فيها نشاط حقيقي', () => {
  const biz = demo.ensure(db);
  const info = { businessId: biz.id };
  assert.strictEqual(Number(biz.is_demo), 1, 'the demo tenant is not marked');
  assert.match(biz.name, /عرض تجريبي/);
  const counts = {
    bookings: db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(biz.id).c,
    services: db.prepare('SELECT COUNT(*) c FROM services WHERE business_id = ?').get(biz.id).c,
    doctors: db.prepare('SELECT COUNT(*) c FROM doctors WHERE business_id = ?').get(biz.id).c,
  };
  assert.ok(counts.bookings > 40, 'not enough demo bookings: ' + counts.bookings);
  assert.ok(counts.services >= 5 && counts.doctors >= 2, 'demo clinic has no real catalogue');
  const conversations = db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?').get(info.businessId).c;
  assert.ok(conversations >= 8, 'not enough demo conversations: ' + conversations);
  const handoffs = db.prepare('SELECT reason FROM handoffs WHERE business_id = ?').all(info.businessId);
  assert.ok(handoffs.length >= 2, 'no demo handoffs');
  for (const row of handoffs) assert.ok(row.reason && row.reason.length > 3, 'demo handoff without a reason');
  // ensure() twice is the same clinic, not a second one
  assert.strictEqual(demo.ensure(db).id, info.businessId);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM businesses WHERE is_demo = 1').get().c, 1);
});

test('تصفير العرض التجريبي يرجع البيانات ولا يمس العيادة الحقيقية', () => {
  const before = realSnapshot();
  const first = demo.demoBusiness(db);
  const info = demo.reset(db);
  assert.notStrictEqual(info.businessId, first.id, 'reset reused the same tenant row');
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM businesses WHERE is_demo = 1').get().c, 1);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(first.id).c, 0, 'old demo rows survived');
  assert.deepStrictEqual(realSnapshot(), before, 'the real clinic changed');
});

test('صفحة العرض التجريبي تفتح للزائر ومعلَّمة كتجربة', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const res = await request(port, '/demo');
    assert.strictEqual(res.status, 200);
    assert.match(res.body, /بيانات تجريبية/);
    assert.match(res.body, /تصفير البيانات التجريبية/);
    assert.match(res.body, /chat-shell/, 'no chat panel on the demo page');
  } finally {
    server.close();
  }
});

test('محادثة العرض التجريبي تجاوب من بيانات العيادة التجريبية فقط', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const page = await request(port, '/demo');
    const cookie = String(page.headers['set-cookie'] || '').split(';')[0];
    const origin = 'http://127.0.0.1:' + port;
    const ask = async (text) => {
      const res = await request(port, '/demo/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, cookie, 'content-length': Buffer.byteLength(JSON.stringify({ text })) },
        body: JSON.stringify({ text }),
      });
      return JSON.parse(res.body);
    };

    const price = await ask('كم سعر التبييض؟');
    assert.match(price.replies.join('\n'), /1,200/, 'demo price not from the demo clinic');

    // A body that names the real clinic must not reach it.
    const before = realSnapshot();
    const sneaky = await ask('أبغى أحجز تنظيف في عيادة حقيقية');
    assert.ok(sneaky.replies.length > 0);
    assert.deepStrictEqual(realSnapshot(), before, 'a demo message wrote to the real clinic');
  } finally {
    server.close();
  }
});

test('الحجز داخل العرض التجريبي ينزل في العيادة التجريبية فقط', async () => {
  const server = await listen();
  const port = server.address().port;
  try {
    const page = await request(port, '/demo');
    const cookie = String(page.headers['set-cookie'] || '').split(';')[0];
    const origin = 'http://127.0.0.1:' + port;
    const biz = demo.demoBusiness(db);
    const before = realSnapshot();
    const demoBefore = db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(biz.id).c;

    const ask = async (text) => {
      const body = JSON.stringify({ text });
      const res = await request(port, '/demo/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, cookie, 'content-length': Buffer.byteLength(body) },
        body,
      });
      return JSON.parse(res.body);
    };

    await ask('أبغى موعد تنظيف');
    await ask('1');
    await ask('بكرة');
    await ask('1');
    await ask('اسمي سعد');
    await ask('0551234567');
    const done = await ask('نعم');
    // العيادة التجريبية دوامها ٠٩:٠٠–١٩:٠٠ بتوقيت الرياض، والمنتج بيمسك الحجز
    // كطلب لما تكون العيادة مقفولة في لحظة الحجز. الاختبار كان بيثبّت جملة
    // التأكيد، فكان بيفشل بعد الساعة ٧ م. الصح إنه يطابق حال العيادة الحين.
    const openNow = require('../src/lib/botconfig').isOpenNow(db, biz.id, biz.timezone);
    const held = Boolean(openNow.known && !openNow.open);
    assert.match(done.replies.join('\n'), held ? /تم حفظ طلبك/ : /تم الحجز بنجاح/);

    const demoAfter = db.prepare('SELECT COUNT(*) c FROM bookings WHERE business_id = ?').get(biz.id).c;
    assert.strictEqual(demoAfter, demoBefore + 1, 'the demo booking did not land in the demo clinic');
    const landed = db.prepare('SELECT status FROM bookings WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(biz.id);
    assert.strictEqual(landed.status, held ? 'pending' : 'confirmed', 'the booking state does not match the clinic state at that moment');
    assert.deepStrictEqual(realSnapshot(), before, 'the demo booking landed in the real clinic');
  } finally {
    server.close();
  }
});

test('المحادثات التجريبية مكتوبة بمحرك البوت الحالي، بلا حلقات ولا نهايات ميتة', () => {
  const biz = demo.demoBusiness(db);
  assert.ok(biz, 'the demo clinic is not seeded');
  const sessions = db.prepare(
    "SELECT id, customer_name FROM chat_sessions WHERE business_id = ? AND id LIKE 'cs_demo_%' ORDER BY id"
  ).all(biz.id);
  assert.ok(sessions.length >= 12, 'not enough seeded threads: ' + sessions.length);
  const STEP = /^(اختر رقم|اكتب اسمك|اكتب رقم جوالك|اكتب اليوم|أي يوم يناسبك)/;
  let readBacks = 0;
  let prices = 0;
  for (const session of sessions) {
    const messages = db.prepare('SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(session.id);
    assert.ok(messages.length >= 2, 'empty thread: ' + session.customer_name);
    const last = messages[messages.length - 1];
    assert.ok(!(last.role === 'bot' && STEP.test(last.body.trim())), 'thread ends on a step prompt: ' + session.customer_name);
    for (let i = 1; i < messages.length; i += 1) {
      if (messages[i].role === 'bot' && messages[i - 1].role === 'bot') {
        assert.notStrictEqual(messages[i].body, messages[i - 1].body, 'repeated bot line: ' + session.customer_name);
      }
    }
    for (const message of messages) {
      if (/أراجع معك/.test(message.body)) readBacks += 1;
      if (/ريال/.test(message.body)) prices += 1;
      assert.ok(!/^الحين (مقفولين|مفتوحين)/.test(message.body.trim()), 'live state inside history: ' + session.customer_name);
    }
  }
  assert.ok(readBacks > 0, 'no thread shows the read-back before a booking');
  assert.ok(prices > 0, 'no thread quotes a real price');
});
