'use strict';
// A patient describes the problem, not the service.
//
// «وجع في ضرسي», «ألم في الضرس», «سني بيوجعني», «ورمة في اللثة», «سن مكسور»,
// «أبغى أشيل الضرس»: every one of them has to be understood. The clinic's own
// service for that complaint is offered and the booking starts; if the clinic
// has no such service, the bot says so in one line and hands off. None of them
// may answer «ما فهمت عليك».

const test = require('node:test');
const assert = require('node:assert');

const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const whatsapp = require('../src/lib/whatsapp');

function clinic(serviceNames) {
  const db = open(':memory:');
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES ('عيادة الأعراض', 'sym', 'الرياض', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', 'BS-900001', 'سارة', 'حياك الله')`
  ).run().lastInsertRowid;
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)');
  for (const [name, price, minutes] of serviceNames) service.run(biz, name, price, minutes);
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) docHours.run(doc, weekday, '09:00', '21:00');
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) bizHours.run(biz, weekday, '09:00', '21:00');
  return { db, biz };
}

const DENTAL = [
  ['كشف وتشخيص', 100, 20],
  ['حشو ضرس', 350, 45],
  ['خلع ضرس', 400, 30],
  ['تنظيف الأسنان', 200, 30],
];

// One phone per case: two cases sharing a number share a thread, and the second
// one then lands inside the first one's question.
let caseNo = 0;
function reply(db, biz, text) {
  caseNo += 1;
  const session = whatsapp.sessionForPhone(db, biz, '9665000000' + String(caseNo).padStart(2, '0'), 'مريض');
  const result = bot.handleMessage(db, session.id, text);
  return { replies: (result.replies || []), text: (result.replies || []).join('\n'), session };
}

test('كل عَرَض ينفهم ويوصله خدمة العيادة، وما يقول «ما فهمت عليك»', () => {
  const { db, biz } = clinic(DENTAL);
  const cases = [
    ['وجع في ضرسي', 'كشف وتشخيص'],
    ['ألم في الضرس', 'كشف وتشخيص'],
    ['سني بيوجعني', 'كشف وتشخيص'],
    ['ورمة في اللثة', 'كشف وتشخيص'],
    ['سن مكسور', 'كشف وتشخيص'],
    ['أبغى أشيل الضرس', 'خلع ضرس'],
    ['لثتي بتنزف من أسبوع', 'كشف وتشخيص'],
    ['ضرسي بتوجعني', 'كشف وتشخيص'],
    ['عندي بورمه في اللثة', 'كشف وتشخيص'],
  ];
  for (const [phrase, expected] of cases) {
    const { text } = reply(db, biz, phrase);
    assert.doesNotMatch(text, /ما فهمت عليك/, '«' + phrase + '» رد عليها بما فهمت: ' + text);
    assert.match(text, /أفهم إن عندك/, '«' + phrase + '» ما اعترف بالعَرَض: ' + text);
    assert.ok(text.includes(expected), '«' + phrase + '» لازم تعرض ' + expected + ' — جاء: ' + text);
    assert.match(text, /أي يوم يناسبك|اكتب اليوم/, '«' + phrase + '» ما بدأ الحجز: ' + text);
  }
});

test('العَرَض اللي ما له خدمة عند العيادة: يقولها بصراحة ويحوّل، مش «ما فهمت»', () => {
  const { db, biz } = clinic([['تنظيف الأسنان', 200, 30]]);
  const { text } = reply(db, biz, 'سن مكسور');
  assert.doesNotMatch(text, /ما فهمت عليك/);
  assert.match(text, /ما عندنا خدمة مسجلة/, 'ما قال بصراحة إن ما فيه خدمة: ' + text);
  assert.ok(db.prepare('SELECT COUNT(*) c FROM handoffs').get().c >= 1, 'ما حوّل للاستقبال');
});

test('سؤال السعر بالخدمة يفضل سؤال سعر، ما يتحول لعَرَض', () => {
  const { db, biz } = clinic(DENTAL);
  const { text } = reply(db, biz, 'كم سعر خلع الضرس؟');
  assert.match(text, /سعر خلع ضرس/);
  assert.doesNotMatch(text, /أفهم إن عندك/);
});
