'use strict';
// The decisions page: seven rules over real rows, each one either finding
// something worth doing or saying plainly that the data is too thin.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const decisions = require('../src/lib/decisions');
const insights = require('../src/lib/insights');

function day(offset) {
  return new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
}

function clinic(db, name, slug, serial, options) {
  const opts = options || {};
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  if (opts.hours !== false) {
    const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
    for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  }
  const serviceA = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  const serviceB = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'حشو ضرس', 400, 30).lastInsertRowid;
  return { id, doctor, serviceA, serviceB };
}

function book(db, c, serviceId, date, time, status) {
  db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'مريض', '0555' || abs(random() % 1000000), ?, ?, ?, 'chat')`
  ).run(c.id, c.doctor, serviceId, date + ' ' + time, date + ' ' + time, status || 'confirmed');
}

function range() {
  return { from: day(-20), to: day(0) };
}

test('a service with a cancellation rate far above the clinic average gets a card', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940001');
  for (let i = 0; i < 5; i++) book(db, c, c.serviceA, day(-5 + i), '10:00', i < 3 ? 'cancelled' : 'confirmed');
  for (let i = 0; i < 5; i++) book(db, c, c.serviceB, day(-5 + i), '12:00', 'confirmed');

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'cancel_rate');
  assert.ok(card, 'the cancellation card exists');
  assert.equal(card.key, 'cancel:' + c.serviceA);
  assert.match(card.title, /تنظيف/);
  assert.match(card.number, /3 من 5/);
  assert.match(card.numberLabel, /60%/);
  assert.match(card.why, /تقديري/, 'the money is labelled as an estimate');
  assert.equal(card.action.act, 'enable_reminder');
  assert.ok(card.worth > 0);
  assert.equal(model.cards.some((row) => row.key === 'cancel:' + c.serviceB), false, 'a normal service is not flagged');
});

test('with too few bookings the cancellation card says it needs more data', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940002');
  book(db, c, c.serviceA, day(-2), '10:00', 'cancelled');
  book(db, c, c.serviceA, day(-1), '10:00', 'confirmed');

  const model = decisions.build(db, c.id, range());
  assert.equal(model.cards.some((row) => row.rule === 'cancel_rate'), false);
  const thin = model.thin.find((row) => row.rule === 'cancel_rate');
  assert.ok(thin, 'a thin card stands in for the rule');
  assert.equal(thin.number, 'محتاج بيانات أكتر');
  assert.equal(thin.action, null, 'no action on a card we cannot back with numbers');
});

test('the busiest hour and day come with the numbers behind them', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940003');
  for (let i = 0; i < 6; i++) book(db, c, c.serviceA, day(-3), '18:' + String(i * 10).padStart(2, '0'), 'confirmed');
  for (let i = 0; i < 3; i++) book(db, c, c.serviceA, day(-4), '10:' + String(i * 10).padStart(2, '0'), 'confirmed');

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'busiest');
  assert.ok(card);
  assert.match(card.number, /6 موعد/);
  assert.match(card.title, /6:00 م/);
  assert.equal(card.evidence.length >= 3, true, 'the numbers behind the card are shown');
  assert.equal(card.action.act, 'mark_done');
});

test('an hour that stays empty while the clinic is open gets a campaign suggestion', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940004');
  // one booking a day at 10:00 for 14 open days: 13:00 is always empty
  for (let i = 1; i <= 14; i++) book(db, c, c.serviceA, day(-i), '10:00', 'confirmed');

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'idle_hours');
  assert.ok(card);
  assert.match(card.number, /موعد فاضي/);
  assert.equal(card.action.act, 'create_campaign');
  assert.match(card.evidence.map((row) => row.label).join(' '), /أيام الدوام/);
});

test('a service patients ask for and the clinic does not offer gets a card', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940005');
  insights.logEvent(db, c.id, 'unmet_service', 'كم سعر الفيلر؟', { sessionId: 's1' });
  insights.logEvent(db, c.id, 'unmet_service', 'أبغى فيلر للشفايف', { sessionId: 's1' });
  insights.logEvent(db, c.id, 'unmet_service', 'عندكم فيلر؟', { sessionId: 's2' });

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'unmet_demand');
  assert.ok(card);
  assert.match(card.number, /3 استفسار/);
  assert.match(card.numberLabel, /2 محادثة/);
  assert.equal(card.action.act, 'add_service');
  assert.match(card.action.name, /فيلر/);
});

test('two mentions of a service are not enough to recommend adding it', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940006');
  insights.logEvent(db, c.id, 'unmet_service', 'كم سعر الفيلر؟', {});
  insights.logEvent(db, c.id, 'unmet_service', 'أبغى فيلر', {});

  const model = decisions.build(db, c.id, range());
  assert.equal(model.cards.some((row) => row.rule === 'unmet_demand'), false);
  const thin = model.thin.find((row) => row.rule === 'unmet_demand');
  assert.ok(thin);
  assert.equal(thin.number, 'محتاج بيانات أكتر');
});

test('a question the bot could not answer twice becomes a knowledge suggestion', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940007');
  insights.logEvent(db, c.id, 'unsure', 'هل تقبلون تأمين بوبا؟', { sessionId: 's1' });
  insights.logEvent(db, c.id, 'unsure', 'تأمين بوبا مقبول؟', { sessionId: 's2' });

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'unanswered');
  assert.ok(card);
  assert.match(card.title, /تأمين/);
  assert.equal(card.action.type, 'link');
  assert.equal(card.action.act, 'add_knowledge');
  assert.ok(card.action.topic, 'the topic is carried into the prefilled form');
});

test('handoffs that keep landing on one topic get a card', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940008');
  const insert = db.prepare(
    'INSERT INTO handoffs (business_id, session_id, question, service_name, status) VALUES (?, ?, ?, ?, \'open\')'
  );
  insert.run(c.id, 's1', 'أبغى تأكيد على سعر التبييض', 'التبييض');
  insert.run(c.id, 's2', 'كم سعر التبييض؟', 'التبييض');
  insert.run(c.id, 's3', 'استفسار عن التأمين', 'التأمين');

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'handoff_topic');
  assert.ok(card);
  assert.match(card.number, /2 من 3/);
  assert.match(card.numberLabel, /66.7%/);
});

test('a day patients asked for with nothing free suggests extending it', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940009');
  const target = day(-7);
  for (let i = 0; i < 3; i++) {
    insights.logEvent(db, c.id, 'no_availability', 'تنظيف الأسنان', { detail: target });
  }

  const model = decisions.build(db, c.id, range());
  const card = model.cards.find((row) => row.rule === 'no_availability');
  assert.ok(card);
  assert.match(card.number, /3 طلب/);
  assert.equal(card.action.act, 'mark_done');
});

test('cards are sorted by what they are worth', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940010');
  // many cancellations of the expensive service, against a healthy cheap one
  for (let i = 0; i < 8; i++) book(db, c, c.serviceB, day(-8 + i), '10:00', i < 6 ? 'cancelled' : 'confirmed');
  for (let i = 0; i < 10; i++) book(db, c, c.serviceA, day(-10 + i), '15:00', 'confirmed');
  // a couple of unanswered questions: worth less
  insights.logEvent(db, c.id, 'unsure', 'هل تقبلون تأمين بوبا؟', {});
  insights.logEvent(db, c.id, 'unsure', 'تأمين بوبا؟', {});

  const model = decisions.build(db, c.id, range());
  assert.ok(model.cards.length >= 2);
  for (let i = 1; i < model.cards.length; i++) {
    assert.ok(model.cards[i - 1].worth >= model.cards[i].worth, 'worth goes down the list');
  }
  assert.equal(model.cards.some((row) => row.rule === 'cancel_rate'), true);
  assert.equal(model.cards.some((row) => row.rule === 'unanswered'), true);
});

test('a decision that was taken stops showing', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-940011');
  for (let i = 0; i < 8; i++) book(db, c, c.serviceB, day(-8 + i), '10:00', i < 6 ? 'cancelled' : 'confirmed');
  for (let i = 0; i < 10; i++) book(db, c, c.serviceA, day(-10 + i), '15:00', 'confirmed');
  const before = decisions.build(db, c.id, range());
  const card = before.cards.find((row) => row.rule === 'cancel_rate');
  assert.ok(card);

  decisions.markDone(db, c.id, card.key, 'شغّلنا التذكير', 'enabled_reminder');
  const after = decisions.build(db, c.id, range());
  assert.equal(after.cards.some((row) => row.key === card.key), false);
  assert.equal(after.thin.some((row) => row.key === card.key), false);
  assert.equal(after.done.includes(card.key), true);
});

test('a clinic with open hours but no bookings yet still gets the empty state', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة بساعات وما فيها حجوزات', 'hours', 'BS-940013');
  const model = decisions.build(db, c.id, range());
  assert.equal(model.empty, true);
  assert.deepEqual(model.cards, [], 'no campaign card built on zero demand');
  assert.equal(model.thin.length, 7);
});

test('a brand new clinic gets the empty state, not invented insights', () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة جديدة', 'jadida', 'BS-940012', { hours: false });
  const model = decisions.build(db, c.id, range());
  assert.equal(model.empty, true);
  assert.deepEqual(model.cards, []);
  assert.equal(model.thin.length, 7, 'every rule says it needs more data');
  assert.equal(model.thin.every((row) => row.number === 'محتاج بيانات أكتر'), true);
});
