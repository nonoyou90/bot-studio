'use strict';
// The patient's dialect is the bot's dialect.
//
// An Egyptian patient and a Gulf patient walk through the same booking. The
// words the bot uses to ask change; every fact it states — service, doctor,
// price, slot, booking number — stays identical, because that is what the clinic
// is responsible for.

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');

function clinic() {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة اللهجة', 'dial', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-960001', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف الأسنان', 200, 30);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '21:00');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '21:00');
  return { db, biz };
}

function walk(db, biz, phone, lines) {
  const session = whatsapp.sessionForPhone(db, biz, phone, 'منى');
  const turns = [];
  for (const text of lines) {
    const result = bot.handleMessage(db, session.id, text);
    turns.push((result.replies || []).join('\n'));
  }
  return { all: turns.join('\n'), turns, session };
}

const BOOKING = ['1', 'منى', '01000000000'];

test('المريض المصري يترد عليه بالمصري، والخليجي بالخليجي', () => {
  const { db, biz } = clinic();
  const eg = walk(db, biz, '966551111111', ['عايز أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['أيوه'])).all;
  assert.match(eg, /تحب تحجز أنهي يوم/, 'ما سأل بالمصري: ' + eg);
  assert.match(eg, /اختار رقم الموعد/, 'لسه بيقول «اختر»');
  assert.match(eg, /الحجز باسم مين/, 'لسه بيقول «باسم مين الحجز»');
  assert.match(eg, /هحجز على الرقم ده، تمام؟ \(أيوه \/ لأ\)/, 'سؤال الرقم لسه بالفصحى');
  assert.match(eg, /أحجزلك/, 'لسه بيقول «أحجز لك»');
  assert.match(eg, /تحب حاجة تانية/, 'لسه بيقول «تبغى شي ثاني»');
  assert.match(eg, /تم الحجز بنجاح/);

  const gulf = walk(db, biz, '966552222222', ['أبغى أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['نعم'])).all;
  assert.match(gulf, /أي يوم يناسبك/, 'الخليجي ما رجع لصيغته');
  assert.match(gulf, /اختر رقم الموعد/);
  assert.match(gulf, /هحجز على الرقم ده، تمام؟ \(نعم \/ لا\)/);
  assert.match(gulf, /تبغى شي ثاني/);
  assert.doesNotMatch(gulf, /تحب حاجة تانية/, 'صيغة مصرية في محادثة خليجية');
});

test('الحقائق واحدة في اللهجتين: نفس الخدمة والسعر والدكتور والموعد', () => {
  // Two clinics, so the two patients are offered the same first slot and the
  // comparison is about the words, not about who booked first.
  const first = clinic();
  const second = clinic();
  const eg = walk(first.db, first.biz, '966553333333', ['عايز أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['أيوه'])).all;
  const gulf = walk(second.db, second.biz, '966554444444', ['أبغى أحجز موعد تنظيف', 'بكرة'].concat(BOOKING, ['نعم'])).all;

  for (const text of [eg, gulf]) {
    assert.match(text, /تنظيف الأسنان/);
    assert.match(text, /200 ريال/);
    assert.match(text, /د\. نورة/);
    assert.match(text, /الأربعاء 9 ديسمبر/);
  }
  const slotOf = (text) => (/الموعد: ([^\n]+)/.exec(text) || [])[1];
  assert.ok(slotOf(eg), 'ما فيه سطر موعد في المصري');
  assert.equal(slotOf(eg), slotOf(gulf), 'الموعد اختلف بين اللهجتين');
});

test('«النهارده» يوم زي «اليوم»، واللهجة تفضل مع المحادثة', () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966555555555', 'منى');
  bot.handleMessage(db, session.id, 'عايز أحجز موعد تنظيف');
  const today = bot.handleMessage(db, session.id, 'النهارده').replies.join('\n');
  assert.doesNotMatch(today, /ما فهمت/, '«النهارده» ما اتفهمت: ' + today);
  assert.match(today, /المواعيد (المتاحة|الفاضية)|ما فيه مواعيد/, 'ما تعامل مع اليوم: ' + today);
  const picked = bot.handleMessage(db, session.id, '1').replies.join('\n');
  assert.match(picked, /الحجز باسم مين/, 'اللهجة اتبدلت في نص المحادثة: ' + picked);
});

test('التحويل للاستقبال بلهجة المريض، مش نص خليجي في نص مصري', () => {
  const { db, biz } = clinic();
  const { all } = walk(db, biz, '966555555555', ['عايز أعرف، عندكم أشعة بانوراما؟']);
  assert.match(all, /تمام، وصلتني رسالتك وحوّلتها لفريق الاستقبال وهيكلموك في أقرب وقت/, all);
  assert.doesNotMatch(all, /أبشر/, 'لفظ خليجي في محادثة مصرية');
});

test('اللهجة ما بتتقلبش بكلمة واحدة: المصري يفضل مصري', () => {
  const { db, biz } = clinic();
  const session = whatsapp.sessionForPhone(db, biz, '966556666666', 'منى');
  bot.handleMessage(db, session.id, 'السلام عليكم، عايزة أسأل عن حاجة');
  // «عندكم» بيتقال في مصر كمان، فما يصحش يقلب المحادثة خليجي.
  const handoff = bot.handleMessage(db, session.id, 'لو سمحت عندكم أشعة بانوراما؟').replies.join('\n');
  assert.match(handoff, /وهيكلموك/, 'التحويل رجع خليجي: ' + handoff);
  assert.doesNotMatch(handoff, /أبشر/);
});
