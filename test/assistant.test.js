'use strict';
// Phase 5B: the assistant — plain Arabic in, an exact change out, confirmed
// before it is applied, and a version written with the assistant as author.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const assistant = require('../src/lib/assistant');
const botconfig = require('../src/lib/botconfig');

function clinic(db, name, slug, serial) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting, dialect, tone, reply_length, abilities)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة', 'هلا بك', 'خليجي', 'ودود', 'متوسط', ?)`
  ).run(name, slug, serial, JSON.stringify(botconfig.DEFAULT_ABILITIES)).lastInsertRowid;
  db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)').run(id, 'د. نورة', 'تقويم');
  return { id };
}

test('the five example requests are understood exactly', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930001');

  const dialect = await assistant.preview(db, c.id, 'خلّ البوت يرد بالإماراتي');
  assert.equal(dialect.ok, true);
  assert.equal(dialect.action, 'set_dialect');
  assert.equal(dialect.params.dialect, 'إماراتي');
  assert.equal(dialect.before, 'خليجي');
  assert.equal(dialect.after, 'إماراتي');

  const prices = await assistant.preview(db, c.id, 'اقفل ذكر الأسعار');
  assert.equal(prices.ok, true);
  assert.equal(prices.action, 'set_ability');
  assert.equal(prices.params.ability, 'prices');
  assert.equal(prices.params.value, false);

  const short = await assistant.preview(db, c.id, 'خلّ الردود قصيرة');
  assert.equal(short.ok, true);
  assert.equal(short.action, 'set_length');
  assert.equal(short.params.length, 'قصير');
  assert.equal(short.before, 'متوسط');

  const service = await assistant.preview(db, c.id, 'أضف خدمة تنظيف الأسنان بـ250 ريال ومدتها 30 دقيقة');
  assert.equal(service.ok, true);
  assert.equal(service.action, 'add_service');
  assert.equal(service.params.name, 'تنظيف الأسنان');
  assert.equal(service.params.price, 250);
  assert.equal(service.params.duration, 30);

  const greeting = await assistant.preview(db, c.id, 'خلّ الترحيب: هلا بك في عيادة الابتسامة، كيف نقدر نخدمك؟');
  assert.equal(greeting.ok, true);
  assert.equal(greeting.action, 'set_greeting');
  assert.match(greeting.params.greeting, /هلا بك في عيادة الابتسامة/);
});

test('an ambiguous request is refused with an explanation, not a guess', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930002');
  const out = await assistant.preview(db, c.id, 'خلّه أحسن شوي');
  assert.equal(out.ok, false);
  assert.equal(out.error, 'unclear');
  assert.match(out.message, /مش فاهم الطلب/);
  const cfg = botconfig.getConfig(db, c.id);
  assert.equal(cfg.dialect, 'خليجي');
  assert.equal(cfg.replyLength, 'متوسط');
});

test('a request outside the bot settings is refused and explained', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930003');
  const out = await assistant.preview(db, c.id, 'احذف كل المرضى');
  assert.equal(out.ok, false);
  assert.equal(out.error, 'out_of_scope');
  assert.match(out.message, /خارج إعدادات البوت/);
});

test('applying each change really changes the setting and writes a version', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930004');
  const requests = [
    'خلّ البوت يرد بالإماراتي',
    'اقفل ذكر الأسعار',
    'خلّ الردود قصيرة',
    'خلّ الترحيب: هلا بك في عيادة النخيل',
    'أضف خدمة تنظيف الأسنان بـ250 ريال ومدتها 30 دقيقة',
  ];

  for (const request of requests) {
    const change = await assistant.preview(db, c.id, request);
    assert.equal(change.ok, true, request);
    change.request = request;
    const out = assistant.apply(db, c.id, change, assistant.AUTHOR);
    assert.equal(out.ok, true, request);
    assert.ok(out.versionId, 'version for: ' + request);
  }

  const cfg = botconfig.getConfig(db, c.id);
  assert.equal(cfg.dialect, 'إماراتي');
  assert.equal(cfg.abilities.prices, false);
  assert.equal(cfg.replyLength, 'قصير');
  assert.equal(cfg.greeting, 'هلا بك في عيادة النخيل');
  const service = db.prepare("SELECT * FROM services WHERE business_id = ? AND name = 'تنظيف الأسنان'").get(c.id);
  assert.ok(service);
  assert.equal(service.price, 250);
  assert.equal(service.duration_minutes, 30);

  const versions = botconfig.versions(db, c.id);
  assert.equal(versions.length, 5);
  assert.ok(versions.every((row) => row.created_by === 'المساعد الذكي'));
  assert.match(versions[0].summary, /خدمة/);
  assert.equal(assistant.recent(db, c.id, 10).length, 5);
});

test('an applied change can be undone', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930005');

  const dialect = await assistant.preview(db, c.id, 'خلّ البوت يرد بالإماراتي');
  dialect.request = 'خلّ البوت يرد بالإماراتي';
  const appliedDialect = assistant.apply(db, c.id, dialect, assistant.AUTHOR);
  assert.equal(botconfig.getConfig(db, c.id).dialect, 'إماراتي');
  const back = assistant.undoChange(db, c.id, appliedDialect.id, 'المالك');
  assert.equal(back.ok, true);
  assert.equal(botconfig.getConfig(db, c.id).dialect, 'خليجي');

  const service = await assistant.preview(db, c.id, 'أضف خدمة تبييض بـ900 ريال ومدتها 60 دقيقة');
  service.request = 'أضف خدمة تبييض بـ900 ريال ومدتها 60 دقيقة';
  const appliedService = assistant.apply(db, c.id, service, assistant.AUTHOR);
  assert.ok(db.prepare("SELECT 1 AS ok FROM services WHERE business_id = ? AND name = 'تبييض'").get(c.id));
  assistant.undoChange(db, c.id, appliedService.id, 'المالك');
  assert.equal(db.prepare("SELECT 1 AS ok FROM services WHERE business_id = ? AND name = 'تبييض'").get(c.id), undefined);
});

test('with no model key the assistant says it did not understand', async () => {
  const db = open(':memory:');
  const c = clinic(db, 'عيادة النخيل', 'nakhil', 'BS-930006');
  const out = await assistant.preview(db, c.id, 'سو شي حلو للعيادة');
  assert.equal(out.ok, false);
  assert.equal(out.error, 'unclear');
  assert.match(out.message, /مش فاهم الطلب/);
});
