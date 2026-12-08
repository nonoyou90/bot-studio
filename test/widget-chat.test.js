'use strict';
// شات الموقع: صفحة عامة بلينك العيادة (slug)، ورد من نفس الدماغ، وكود لصق واحد.
//
// اللي بيتأكد منه: الصفحة تفتح بالـslug الصح وترجع 404 لغيره، والرسالة بترجع
// رد، والمحادثة بتفضل واحدة لنفس الزائر، والكود بيتخدم كجافاسكريبت فيه الـslug.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-widget-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة الموقع', 'site-clinic', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960701', 'سارة')`
  ).run().lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 350, 30);
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(biz, 'د. نورة', 'أسنان').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '17:00');
  db.close();
  return biz;
}

async function serve(fn) {
  const biz = seed();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    return await fn({ base, biz });
  } finally {
    server.close();
  }
}

function say(base, slug, text, cookie) {
  return fetch(base + '/w/' + slug + '/say', {
    method: 'POST',
    headers: Object.assign(
      { 'Content-Type': 'application/json', Origin: base },
      cookie ? { Cookie: cookie } : {}
    ),
    body: JSON.stringify({ text }),
    redirect: 'manual',
  });
}

test('صفحة الشات بتفتح بالـslug وبتعرض اسم العيادة', async () => {
  await serve(async ({ base }) => {
    const res = await fetch(base + '/w/site-clinic');
    const html = await res.text();
    assert.strictEqual(res.status, 200);
    assert.match(html, /عيادة الموقع/);
    assert.match(html, /اكتب سؤالك/);
    assert.match(html, /noindex/, 'صفحة المحادثة ما تتأرشف');
    // الصفحة بتبعت على مسارها الكامل، مش 'say' نسبي بيتحل على /w/say.
    assert.match(html, /\/w\/site-clinic\/say/, 'الصفحة بتكلم المسار الصح');
  });
});

test('slug مش معروف: 404 من غير تفاصيل', async () => {
  await serve(async ({ base }) => {
    const res = await fetch(base + '/w/no-such-clinic');
    assert.strictEqual(res.status, 404);
    assert.ok(!(await res.text()).includes('عيادة الموقع'));
  });
});

test('الرسالة بترجع رد، والمحادثة بتفضل واحدة لنفس الزائر', async () => {
  await serve(async ({ base }) => {
    const first = await say(base, 'site-clinic', 'السلام عليكم');
    assert.strictEqual(first.status, 200);
    const data = await first.json();
    assert.ok(Array.isArray(data.replies) && data.replies.length, 'في رد');
    assert.match(data.replies.join(' '), /السلام|حياك|كيف/, 'رد ترحيب');
    const cookie = (first.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie, 'فيه جلسة للزائر');

    const second = await say(base, 'site-clinic', 'كم سعر التنظيف؟', cookie);
    assert.strictEqual(second.status, 200);
    const more = await second.json();
    assert.ok(more.replies.length, 'في رد على السؤال');

    const db = open(DB);
    const sessions = db.prepare("SELECT id, channel FROM chat_sessions WHERE business_id = (SELECT id FROM businesses WHERE slug = 'site-clinic')").all();
    assert.strictEqual(sessions.length, 1, 'محادثة واحدة للزائر');
    assert.strictEqual(sessions[0].channel, 'web', 'القناة مسجلة كموقع');
    const msgs = db.prepare('SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(sessions[0].id);
    assert.ok(msgs.length >= 4, 'الرسايل والردود محفوظة في نفس المحادثة');
    db.close();
  });
});

test('رسالة فاضية: 400 من غير ما تفتح محادثة', async () => {
  await serve(async ({ base }) => {
    const res = await say(base, 'site-clinic', '   ');
    assert.strictEqual(res.status, 400);
    const db = open(DB);
    const count = db.prepare('SELECT COUNT(*) c FROM chat_sessions').get().c;
    assert.strictEqual(count, 0);
    db.close();
  });
});

test('كود اللصق: جافاسكريبت بيتخدم وفيه العيادة والمسار', async () => {
  await serve(async ({ base }) => {
    const res = await fetch(base + '/widget.js');
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /javascript/);
    const js = await res.text();
    assert.match(js, /data-clinic/, 'بيقرأ اسم العيادة من الوسم');
    assert.match(js, /\/w\//, 'وبيفتح صفحة الشات');
    assert.ok(!/<\/script>/i.test(js), 'ما فيه وسم بيقفل الوسم اللي بيحمله');
  });
});
