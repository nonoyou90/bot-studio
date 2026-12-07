'use strict';
// Phase 3: post-chat automations — fire once, respect quiet hours, stop when the
// customer replies, and stay inside one clinic.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const channels = require('../src/lib/channels');
const automations = require('../src/lib/automations');
const { nowParts } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';

function clinic(db, name, slug, serial) {
  // quiet_start = quiet_end means "no quiet window": these tests are about the
  // trigger, and the clock at run time must not decide their result.
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, review_link, quiet_start, quiet_end)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', ?, 'SAR', ?, 'سارة', 'https://g.page/r/test/review', '00:00', '00:00')`
  ).run(name, slug, TZ, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '21:00');
  const service = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30).lastInsertRowid;
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(id, 'أم عبدالله', '966501234567');
  return { id, doctor, service };
}

function connect(db, businessId) {
  channels.save(db, businessId, 'whatsapp', {
    phone_number_id: 'PN-' + businessId,
    access_token: 'EAAG-test',
    verify_token: 'v-' + businessId,
    status: 'connected',
  });
}

function stub() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.A' + calls.length }] }) };
  };
  return { calls, fetchImpl };
}

// Local wall-clock helpers: bookings are stored in the clinic's own time.
function shift(dateStr, timeStr, minutes) {
  const ms = Date.parse(dateStr + 'T' + timeStr + ':00Z') + minutes * 60000;
  const d = new Date(ms);
  return {
    date: d.toISOString().slice(0, 10),
    time: d.toISOString().slice(11, 16),
    stamp: d.toISOString().slice(0, 10) + ' ' + d.toISOString().slice(11, 16),
  };
}

function nowLocal() {
  const parts = nowParts(TZ);
  return { date: parts.date, time: parts.time };
}

function book(db, biz, doctor, service, when, phone, name) {
  const start = shift(when.date, when.time, 0);
  const end = shift(when.date, when.time, 30);
  return db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', 'chat')`
  ).run(biz, doctor, service, name || 'محمد', phone, start.stamp, end.stamp).lastInsertRowid;
}

// A reminder is a business-initiated message, so outside the 24-hour window it
// only goes out on a template the clinic had approved.
function reminderTemplate(db, businessId, name) {
  require('../src/lib/notifications').settings(db, businessId);
  db.prepare('UPDATE notification_settings SET wa_template_reminder = ? WHERE business_id = ?')
    .run(name || 'appointment_reminder', businessId);
}

// The patient wrote inside the last 24 hours, before the conversation closed,
// so free text is still allowed on this thread.
function wroteRecently(db, sessionId) {
  require('../src/lib/bot').addMessage(db, sessionId, 'user', 'تمام، شكراً');
  db.prepare("UPDATE chat_messages SET created_at = datetime('now', '-3 hours') WHERE session_id = ? AND role = 'user'")
    .run(sessionId);
}

function enable(db, businessId, kind, patch) {
  const meta = automations.KIND_MAP[kind];
  return automations.save(db, businessId, kind, Object.assign({
    enabled: '1', delay_minutes: meta.delay, template: meta.template,
  }, patch || {}));
}

test('متابعة بعد المحادثة: تنرسل مرة وحدة بس', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();

  const sessionId = require('../src/lib/bot').createSession(db, biz.id);
  db.prepare("UPDATE chat_sessions SET customer_phone = '966500000123', customer_name = 'محمد', status = 'done', handled_at = datetime('now', '-2 hours') WHERE id = ?")
    .run(sessionId);
  wroteRecently(db, sessionId);
  enable(db, biz.id, 'followup', { delay_minutes: 60, template: 'هلا {{name}}، كل شي تمام؟' });

  const first = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(first.filter((r) => r.status === 'sent').length, 1);
  assert.equal(s.calls.length, 1);
  assert.equal(JSON.parse(s.calls[0].init.body).text.body, 'هلا محمد، كل شي تمام؟');

  const second = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(second.filter((r) => r.status === 'sent').length, 0);
  assert.equal(s.calls.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM automation_log WHERE business_id = ?').get(biz.id).c, 1);

  // and the message is in the clinic's thread, so staff see what went out
  const bodies = db.prepare('SELECT body FROM chat_messages WHERE session_id = ?').all(sessionId).map((m) => m.body);
  assert.ok(bodies.some((b) => b.includes('كل شي تمام')));
});

test('المتابعة ما تنرسل لو العميل رد بعد الإغلاق', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();
  const bot = require('../src/lib/bot');
  const sessionId = bot.createSession(db, biz.id);
  db.prepare("UPDATE chat_sessions SET customer_phone = '966500000123', status = 'done', handled_at = datetime('now', '-2 hours') WHERE id = ?")
    .run(sessionId);
  bot.addMessage(db, sessionId, 'user', 'بس عندي سؤال ثاني');
  enable(db, biz.id, 'followup', { delay_minutes: 60 });

  const result = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(result.filter((r) => r.status === 'sent').length, 0);
  assert.equal(s.calls.length, 0);
});

test('ساعات الهدوء تمنع الإرسال، وبعدها ينرسل', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();
  const now = nowLocal();
  const before = shift(now.date, now.time, -90);
  const after = shift(now.date, now.time, 90);
  db.prepare('UPDATE businesses SET quiet_start = ?, quiet_end = ? WHERE id = ?').run(before.time, after.time, biz.id);

  const sessionId = require('../src/lib/bot').createSession(db, biz.id);
  db.prepare("UPDATE chat_sessions SET customer_phone = '966500000123', status = 'done', handled_at = datetime('now', '-2 hours') WHERE id = ?")
    .run(sessionId);
  wroteRecently(db, sessionId);
  enable(db, biz.id, 'followup', { delay_minutes: 60 });

  const quiet = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.ok(quiet.some((r) => r.status === 'skipped_quiet'));
  assert.equal(s.calls.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM automation_log WHERE business_id = ?').get(biz.id).c, 0);

  // quiet hours that do not include now
  db.prepare('UPDATE businesses SET quiet_start = ?, quiet_end = ? WHERE id = ?').run('03:00', '03:01', biz.id);
  const awake = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(awake.filter((r) => r.status === 'sent').length, 1);
  assert.equal(s.calls.length, 1);
});

test('تذكير بالموعد: ينرسل مرة وحدة قبل الموعد', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();
  const now = nowLocal();
  book(db, biz.id, biz.doctor, biz.service, shift(now.date, now.time, 20 * 60), '966500000555', 'سعد');
  reminderTemplate(db, biz.id);
  enable(db, biz.id, 'reminder', { delay_minutes: 1440, template: 'تذكير: موعدك {{date}} الساعة {{time}} — {{service}}' });

  const first = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(first.filter((r) => r.status === 'sent').length, 1);
  assert.equal(first.find((r) => r.status === 'sent').channel, 'template',
    'the patient never wrote to us, so free text would be refused');
  const body = JSON.parse(s.calls[0].init.body);
  assert.equal(body.type, 'template');
  assert.equal(body.template.name, 'appointment_reminder');
  const params = body.template.components[0].parameters.map((p) => p.text);
  assert.match(params[0], /سعد/, 'the name is the first variable');
  assert.match(params[2], /تنظيف الأسنان/, 'the service is the third');

  const second = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(second.filter((r) => r.status === 'sent').length, 0);
});

test('طلب تقييم: بعد الزيارة وفيه رابط التقييم', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();
  const now = nowLocal();
  book(db, biz.id, biz.doctor, biz.service, shift(now.date, now.time, -3 * 60), '966500000777', 'منال');
  reminderTemplate(db, biz.id);
  enable(db, biz.id, 'review', { delay_minutes: 120 });

  const result = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(result.filter((r) => r.status === 'sent').length, 1);
  const body = JSON.parse(s.calls[0].init.body);
  assert.equal(body.type, 'template');
  const params = body.template.components[0].parameters.map((p) => p.text);
  assert.match(params[5], /g\.page\/r\/test\/review/, 'the review link is the last variable');
});

test('إعادة تنشيط: للعميل اللي ما رجع من مدة', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();
  const now = nowLocal();
  const crm = require('../src/lib/crm');
  crm.ensureCustomer(db, biz.id, { name: 'خالد', phone: '966500000999' });
  book(db, biz.id, biz.doctor, biz.service, shift(now.date, now.time, -40 * 24 * 60), '966500000999', 'خالد');
  reminderTemplate(db, biz.id);
  enable(db, biz.id, 'reactivate', { delay_minutes: 30 * 24 * 60 });

  const result = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  assert.equal(result.filter((r) => r.status === 'sent').length, 1);
  const body = JSON.parse(s.calls[0].init.body);
  assert.equal(body.type, 'template');
  assert.match(body.template.components[0].parameters[0].text, /خالد/);
});

test('عزل الأتمتة: أتمتة عيادة ما تشتغل على عملاء عيادة ثانية', async () => {
  const db = open(':memory:');
  const a = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  const b = clinic(db, 'عيادة النور', 'noor', 'BS-100002');
  connect(db, a.id);
  const s = stub();
  const bot = require('../src/lib/bot');

  const sessionB = bot.createSession(db, b.id);
  db.prepare("UPDATE chat_sessions SET customer_phone = '966500000123', status = 'done', handled_at = datetime('now', '-2 hours') WHERE id = ?")
    .run(sessionB);
  enable(db, a.id, 'followup', { delay_minutes: 60 });

  const result = await automations.run(db, { businessId: a.id, fetchImpl: s.fetchImpl });
  assert.equal(result.filter((r) => r.status === 'sent').length, 0);
  assert.equal(s.calls.length, 0);
  assert.equal(automations.list(db, b.id).length, 4);
  assert.equal(automations.list(db, b.id).every((row) => !row.enabled), true);
});

test('خارج نافذة ٢٤ ساعة وما فيه قالب: ما ينرسل، والسجل والعيادة يعرفون ليش', async () => {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  connect(db, biz.id);
  const s = stub();
  const now = nowLocal();
  book(db, biz.id, biz.doctor, biz.service, shift(now.date, now.time, 20 * 60), '966500000555', 'سعد');
  enable(db, biz.id, 'reminder', { delay_minutes: 1440 });

  const result = await automations.run(db, { businessId: biz.id, fetchImpl: s.fetchImpl });
  const failed = result.find((r) => r.status === 'failed');
  assert.ok(failed, 'not reported as sent');
  assert.equal(failed.error, 'no_template');
  assert.equal(s.calls.length, 0, 'nothing was handed to Meta to be rejected');

  const log = db.prepare('SELECT status, error FROM automation_log WHERE business_id = ?').get(biz.id);
  assert.equal(log.status, 'failed');
  assert.equal(log.error, 'no_template');

  // The message is still in the clinic's own thread, and the desk is told.
  assert.ok(db.prepare("SELECT COUNT(*) c FROM chat_messages WHERE body LIKE '%تذكير%'").get().c >= 1);
  const note = db.prepare("SELECT * FROM notifications WHERE business_id = ? AND title = 'تذكير ما انرسل'").get(biz.id);
  assert.ok(note, 'the shift hears about it once');
});
