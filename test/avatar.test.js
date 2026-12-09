'use strict';
// The sender avatars: one component for the inbox thread, the demo chat and the
// public chat. These tests pin what the feature exists for: the same person
// always gets the same avatar, different people differ, and the bot can never
// be mistaken for a person.
//
// The artwork is pending, so the product ships the monogram. The tests for a
// wired illustration set run against a temporary one, which is exactly what
// filling SET in public/js/avatar.js will do.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const DB = path.join('/tmp', 'bot-studio-avatar-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;
process.env.ADMIN_PASSWORD = 'admin123';

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const avatar = require('../src/lib/avatar');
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

function post(port, urlPath, values, cookie, origin) {
  const body = Object.keys(values)
    .map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(values[key]))
    .join('&');
  return request(port, urlPath, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin, cookie: cookie || '' },
    body,
  });
}

async function signIn(port, origin) {
  const login = await post(port, '/admin/login', { password: 'admin123' }, '', origin);
  assert.equal(login.status, 302);
  return String(login.headers['set-cookie'][0]).split(';')[0];
}

// Install an illustration set for one test, then put the real (empty) slot back.
function withSet(names, fn) {
  const saved = {
    bot: avatar.SET.bot,
    staff: avatar.SET.staff.slice(),
    patient: avatar.SET.patient.slice(),
    women: avatar.SET.women.slice(),
    men: avatar.SET.men.slice(),
  };
  Object.assign(avatar.SET, names);
  try {
    return fn();
  } finally {
    Object.assign(avatar.SET, saved);
  }
}

function seed(db) {
  db.prepare('DELETE FROM chat_messages').run();
  db.prepare('DELETE FROM chat_sessions').run();
  db.prepare('DELETE FROM customers').run();
  db.prepare('DELETE FROM staff_contacts').run();
  db.prepare('DELETE FROM businesses').run();
  return db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, vertical)
     VALUES ('عيادة الوجوه', 'avatars', 'الرياض', '0111111111', '9661111111', 'Asia/Riyadh', 'SAR', 'BS-810001', 'سارة', 'clinic')`
  ).run().lastInsertRowid;
}

function avatarCount(html) {
  return (html.match(/class="av av-/g) || []).length;
}

// Every avatar element in a page, so a test can look inside them.
function avatarTags(html) {
  return html.match(/<span class="av av-[\s\S]*?<\/span>/g) || [];
}

/* ---------------- the component ---------------- */

test('نفس المريض يرجع بنفس الشكل واللون كل مرة', () => {
  const a = avatar.actor('user', { name: 'محمد سامي', phone: '0551234567' });
  const b = avatar.actor('user', { name: 'محمد سامي', phone: '0551234567' });
  assert.equal(a.hue, b.hue);
  assert.equal(a.initial, b.initial);
  // a renamed patient with the same number is still the same person
  assert.equal(avatar.actor('user', { name: 'محمد س', phone: '0551234567' }).hue, a.hue);
  // and the number matches whether or not it carries a country code
  assert.equal(avatar.actor('user', { phone: '+966551234567' }).hue, a.hue);
});

test('مريضين مختلفين يطلعون بألوان مختلفة في الغالب', () => {
  const phones = ['0551234567', '0559876543', '0503334444', '0531112222', '0546667777', '0568889999', '0501230000', '0576543210'];
  const hues = new Set(phones.map((phone) => avatar.actor('user', { phone }).hue));
  assert.ok(hues.size >= 5, 'ثمانية مرضى لازم يطلعون بخمسة ألوان على الأقل، طلع ' + hues.size);
  // and never in the teal band, which belongs to the clinic's staff
  hues.forEach((h) => assert.ok(h < 150 || h > 205, 'لون المريض ما يقرب التيل ' + h));
});

test('الجنس المسجّل يحصر الوجه في النص الصح، والغير مسجّل ما يخمّن', () => {
  const women = ['patient-03', 'patient-04', 'patient-05', 'patient-08'];
  const men = ['patient-01', 'patient-02', 'patient-06', 'patient-07'];
  withSet({ patient: women.concat(men), women, men }, () => {
    const phones = ['0551234567', '0559876543', '0503334444', '0531112222', '0546667777', '0568889999'];
    phones.forEach((phone) => {
      assert.ok(women.indexOf(avatar.actor('user', { phone, gender: 'أنثى' }).face) > -1, 'أنثى لازم تطلع من وجوه النساء');
      assert.ok(men.indexOf(avatar.actor('user', { phone, gender: 'ذكر' }).face) > -1, 'ذكر لازم يطلع من وجوه الرجال');
      assert.ok(women.indexOf(avatar.actor('user', { phone, gender: 'female' }).face) > -1);
      assert.ok(men.indexOf(avatar.actor('user', { phone, gender: 'male' }).face) > -1);
    });
    // no gender on the record: any of the eight, never a guess from the name
    const unknown = avatar.actor('user', { name: 'فاطمة', phone: '0551234567' });
    assert.equal(unknown.face, avatar.actor('user', { phone: '0551234567' }).face);
  });
});

test('كل موظفة استقبال تثبت على شكلها بمعرّفها', () => {
  const one = avatar.actor('staff', { name: 'منى', staffId: 7 });
  const again = avatar.actor('staff', { name: 'منى عبدالله', staffId: 7 });
  assert.equal(one.key, again.key, 'نفس المعرّف، نفس المفتاح');
  withSet({ staff: ['staff-01', 'staff-02', 'staff-03'] }, () => {
    const faces = new Set([1, 2, 3, 4].map((id) => avatar.actor('staff', { staffId: id }).face));
    assert.ok(faces.size >= 2, 'ثلاثة وجوه استقبال لازم يطلع منها أكثر من واحد');
    assert.equal(avatar.actor('staff', { name: 'منى', staffId: 7 }).src, avatar.actor('staff', { name: 'منى عبدالله', staffId: 7 }).src);
    assert.ok(avatar.SET.staff.indexOf(avatar.actor('staff', { staffId: 7 }).face) > -1);
  });
});

test('الموظف والمريض بنفس الاسم ما يتشابهون', () => {
  const patient = avatar.actor('user', { name: 'سارة', phone: '0551111111' });
  const staff = avatar.actor('staff', { name: 'سارة', phone: '0551111111' });
  assert.equal(patient.kind, 'patient');
  assert.equal(staff.kind, 'staff');
  assert.equal(patient.role, 'user');
  assert.equal(staff.role, 'staff');
  assert.equal(typeof patient.hue, 'number', 'المريض له لون من لوحة المرضى');
  assert.equal(staff.hue, null, 'الموظفة تاخذ تيل العيادة، مو لون من اللوحة');
  assert.notEqual(patient.key, staff.key);
});

test('البوت ما يطلع وجه ولا حرف، حتى لو انعطى اسم', () => {
  const b = avatar.actor('bot', { name: 'سارة' });
  assert.equal(b.kind, 'bot');
  assert.equal(b.initial, '');
  assert.equal(b.hue, null);
  assert.equal(b.src, '', 'ما فيه رسمة موصولة، فالبوت علامته المرسومة');
  // a system line is the same side of the conversation, never a person
  assert.equal(avatar.kindOf('system'), 'bot');
  const html = avatar.html(b);
  assert.ok(html.indexOf('av-bot') > -1);
  assert.ok(html.indexOf('data-initial=""') > -1, 'البوت ما له حرف بديل');
  assert.ok(html.indexOf('av-fallback') > -1, 'لازم تكون فيه علامة بوت مرسومة');
  assert.ok(html.indexOf('<img') === -1);
  withSet({ bot: 'bot' }, () => {
    assert.equal(avatar.actor('bot').src, '/assets/avatars/64/bot.png');
    assert.equal(avatar.actor('bot').initial, '');
  });
});

test('الترتيب: صورة مرفوعة، بعدين الرسمة، بعدين الحرف', () => {
  withSet({ patient: ['patient-01', 'patient-02'], staff: ['staff-01'] }, () => {
    const withPhoto = avatar.actor('staff', { name: 'منى', photo: '/uploads/mona.jpg' });
    assert.equal(withPhoto.src, '/uploads/mona.jpg');
    assert.equal(withPhoto.photo, true);
    const illustrated = avatar.actor('staff', { name: 'منى' });
    assert.equal(illustrated.src, '/assets/avatars/64/staff-01.png');
    assert.equal(illustrated.photo, false);
  });
  // with no set wired the initial is what is left, and it is drawn by the CSS
  const monogram = avatar.actor('staff', { name: 'منى' });
  assert.equal(monogram.src, '');
  const html = avatar.html(monogram);
  assert.ok(html.indexOf('data-initial="م"') > -1);
  assert.ok(html.indexOf('<img') === -1);
});

test('الصورة حجمها صغير، والاسم ما ينعرض ولا ينكشف', () => {
  withSet({ patient: ['patient-01'] }, () => {
    const html = avatar.html(avatar.actor('user', { name: 'محمد سامي', phone: '0551234567' }));
    assert.ok(html.indexOf('/assets/avatars/64/') > -1, 'المنتج يعرض ملف 64 بكسل');
    assert.ok(html.indexOf('/assets/avatars/256/') === -1);
    assert.ok(html.indexOf('width="64"') > -1);
    assert.ok(html.indexOf('alt=""') > -1, 'الرسمة زينة، مو صورة شخص');
  });
  const mono = avatar.html(avatar.actor('user', { name: 'محمد سامي', phone: '0551234567' }));
  assert.ok(mono.indexOf('<img') === -1, 'بلا رسمة، ما فيه صورة أصلاً');
  assert.ok(mono.indexOf('title=') === -1, 'ولا تلميح يدّعي إنها صورة المريض');
  assert.ok(mono.indexOf('aria-hidden="true"') > -1, 'الاسم مكتوب في الفقاعة، فالصورة مخفية عن قارئ الشاشة');
});

test('الاسم ينكتب مهرّب في الصورة والوسم', () => {
  const html = avatar.html(avatar.actor('user', { name: '"><script>alert(1)</script>', phone: '0500000000' }));
  assert.ok(html.indexOf('<script') === -1, 'الاسم ما يدخل الصفحة كوسم');
  // the name itself is not printed on the avatar; its first letter is, and it
  // still has to be escaped inside the attribute
  assert.ok(html.indexOf('data-initial="&quot;"') > -1);
  assert.ok(html.indexOf('onerror="BSAvatar.fail(this)"') > -1 || html.indexOf('<img') === -1);
});

test('الصورة تنعرض أول رسالة في الدور، وعند تغيّر المتكلم بس', () => {
  const messages = [
    { role: 'user', body: 'أ' }, { role: 'user', body: 'ب' },
    { role: 'bot', body: 'ج' }, { role: 'bot', body: 'د' }, { role: 'bot', body: 'هـ' },
    { role: 'staff', body: 'و' }, { role: 'user', body: 'ز' },
  ];
  const shown = avatar.threadAvatars(messages, () => ({ name: 'محمد', phone: '0551234567' }))
    .map((html, i) => (html ? i : null)).filter((i) => i !== null);
  assert.deepEqual(shown, [0, 2, 5, 6]);
});

test('سطر النظام يقطع الدور، فاللي بعده يتعرّف من جديد', () => {
  const shown = avatar.threadAvatars([{ role: 'user' }, { role: 'system' }, { role: 'user' }], () => ({ name: 'محمد' }))
    .map((html, i) => (html ? i : null)).filter((i) => i !== null);
  assert.deepEqual(shown, [0, 2]);
});

test('اسم الموظف يوصل للصورة حقه بلا ما ينكتب عليها', () => {
  const htmls = avatar.threadAvatars([{ role: 'staff', author: 'منى' }], (m) => ({ name: m.author, staffId: 2 }));
  assert.ok(htmls[0].indexOf('av-staff') > -1);
  assert.ok(htmls[0].indexOf('title=') === -1);
  assert.equal(avatar.threadAvatars([{ role: 'staff' }], () => ({ name: 'منى', staffId: 2 }))[0], htmls[0]);
});

/* ---------------- the slot, and the three surfaces ---------------- */

test('ما فيه رسمة موصولة، فالمكان محفوظ ومكتوب وش ينحط فيه', () => {
  assert.equal(avatar.SET.patient.length, 0);
  assert.equal(avatar.SET.staff.length, 0);
  assert.equal(avatar.SET.bot, '');
  const readme = path.join(__dirname, '..', 'public', 'avatars', 'README.md');
  assert.ok(fs.existsSync(readme), 'مكان الصور موثّق');
  assert.ok(fs.readFileSync(readme, 'utf8').indexOf('64/<name>.png') > -1);
});

test('الوجوه تنعرض على صفحة المحادثة في العيادة، وعلى العرض التجريبي', async () => {
  const db = open(DB);
  const businessId = seed(db);
  db.prepare(
    "INSERT INTO customers (business_id, name, phone, phone_key) VALUES (?, 'محمد سامي', '0551234567', '0551234567')"
  ).run(businessId);
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, 'منى', '0500000001')").run(businessId);
  db.prepare(
    "INSERT INTO chat_sessions (id, business_id, customer_name, customer_phone, channel) VALUES ('s-av-1', ?, 'محمد سامي', '0551234567', 'chat')"
  ).run(businessId);
  bot.addMessage(db, 's-av-1', 'user', 'أبغى موعد');
  bot.addMessage(db, 's-av-1', 'bot', 'أبشر، وش الخدمة؟');
  bot.addMessage(db, 's-av-1', 'bot', 'عندنا تنظيف وتبييض.');
  db.prepare(
    "INSERT INTO chat_messages (session_id, role, body, channel, status, author) VALUES ('s-av-1', 'staff', 'أهلاً، أنا منى من الاستقبال.', 'chat', 'local', 'منى')"
  ).run();

  const server = await listen();
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;

  try {
    const cookie = await signIn(port, origin);
    const thread = await request(port, '/inbox/c/s-av-1', { headers: { cookie } });
    assert.equal(thread.status, 200);
    assert.ok(thread.body.indexOf('class="thread has-av"') > -1, 'المحادثة لازم تحجز عمود الصور');
    // patient, then one bot run (two messages, one avatar), then staff
    assert.equal(avatarCount(thread.body), 3, 'الصورة تنعرض ثلاث مرات بس: المريض، البوت مرة، الموظفة');
    const tags = avatarTags(thread.body);
    assert.equal(tags.length, 3);
    assert.ok(tags[0].indexOf('av-patient') > -1);
    assert.ok(tags[1].indexOf('av-bot') > -1 && tags[1].indexOf('av-fallback') > -1);
    assert.ok(tags[2].indexOf('av-staff') > -1 && tags[2].indexOf('data-initial="م"') > -1);
    tags.forEach((tag) => {
      assert.ok(tag.indexOf('title=') === -1, 'ما فيه تلميح على الصورة');
      if (tag.indexOf('<img') > -1) assert.ok(tag.indexOf('alt=""') > -1, 'الصورة زينة، بلا نص بديل');
    });

    const demo = await request(port, '/demo');
    assert.equal(demo.status, 200);
    assert.ok(demo.body.indexOf('chat-log has-av') > -1);
    assert.ok(demo.body.indexOf('/assets/js/avatar.js') > -1, 'صفحة العرض التجريبي تحمّل نفس المكوّن');
  } finally {
    server.close();
  }
});
