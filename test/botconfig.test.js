'use strict';
// Phase 2: the bot editor, knowledge bases, personas and version history.
const test = require('node:test');
const assert = require('node:assert');
const { open } = require('../src/db');
const bot = require('../src/lib/bot');
const ai = require('../src/lib/ai');
const botconfig = require('../src/lib/botconfig');
const knowledge = require('../src/lib/knowledge');
const personas = require('../src/lib/personas');

class MockProvider {
  constructor(steps, name) {
    this.steps = steps.slice();
    this.name = name || 'mock';
    this.calls = [];
  }
  async chat(req) {
    this.calls.push(req);
    const step = this.steps.shift();
    if (!step) return { text: 'تمام.', toolCalls: [] };
    return typeof step === 'function' ? step(req) : step;
  }
}

function clinic(db, name, slug, serial) {
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES (?, ?, 'الرياض', 'حي النخيل', '0112345678', '966501234567', 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(name, slug, serial).lastInsertRowid;
  const doctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)')
    .run(id, 'د. نورة', 'تقويم').lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) hours.run(doctor, wd, '09:00', '12:00');
  db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(id, 'تنظيف الأسنان', 200, 30);
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
    .run(id, 'أم عبدالله', '966501234567');
  return id;
}

function fixture() {
  const db = open(':memory:');
  const biz = clinic(db, 'عيادة الابتسامة', 'demo', 'BS-100001');
  const other = clinic(db, 'عيادة النور', 'noor', 'BS-100002');
  const sessionId = bot.createSession(db, biz);
  return { db, biz, other, sessionId };
}

function bizRow(db, id) {
  return db.prepare('SELECT * FROM businesses WHERE id = ?').get(id);
}

/* ---------- knowledge reaches the model ---------- */

test('قاعدة المعرفة المربوطة توصل لنص البوت', async () => {
  const { db, biz } = fixture();
  const base = knowledge.createBase(db, biz, { name: 'سياسات العيادة', description: 'تعليمات' });
  knowledge.addEntry(db, base.id, biz, { kind: 'qa', question: 'هل تقبلون تأمين بوبا؟', answer: 'نعم نقبل بوبا وفروعها.' });
  knowledge.addEntry(db, base.id, biz, { kind: 'note', title: 'المواعيد', body: 'التأخير أكثر من ربع ساعة يتأجل الموعد.' });
  knowledge.setLinked(db, base.id, biz, true);

  const cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.knowledge.length, 1);
  assert.equal(cfg.knowledgeEntries, 2);
  assert.match(cfg.knowledgeBody, /بوبا/);

  const row = bizRow(db, biz);
  const system = ai.buildSystemPrompt(row, ai.factsFor(db, row), cfg);
  assert.match(system, /قاعدة المعرفة/);
  assert.match(system, /نعم نقبل بوبا وفروعها/);
  assert.match(system, /ربع ساعة/);

  // and through a real model turn
  const session = bot.createSession(db, biz);
  const provider = new MockProvider([{ text: 'نعم نقبل بوبا.', toolCalls: [] }]);
  await ai.runModelTurn(db, row, { sessionId: session }, 'تقبلون بوبا؟', provider);
  assert.match(provider.calls[0].system, /نعم نقبل بوبا وفروعها/);
});

test('قاعدة غير مربوطة ما توصل لنص البوت', () => {
  const { db, biz } = fixture();
  const base = knowledge.createBase(db, biz, { name: 'مسودة' });
  knowledge.addEntry(db, base.id, biz, { kind: 'note', body: 'معلومة سرية ما تنربط' });
  const cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.knowledgeEntries, 0);
  assert.doesNotMatch(String(cfg.knowledgeBody || ''), /سرية/);
});

test('ربط قاعدة من عيادة ثانية ما ينفع', () => {
  const { db, biz, other } = fixture();
  const base = knowledge.createBase(db, other, { name: 'قاعدة النور' });
  knowledge.setLinked(db, base.id, biz, true);
  const cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.knowledge.length, 0);
});

/* ---------- abilities change real behaviour ---------- */

test('إيقاف صلاحية الحجز يشيل أدوات الحجز من البوت', async () => {
  const { db, biz } = fixture();
  const cfg = botconfig.getConfig(db, biz);
  const names = botconfig.allowedTools(cfg).map((t) => t.name);
  assert.ok(names.includes('get_availability'));
  assert.ok(names.includes('book_slot'));

  // turn it off (a checkbox that is not sent means off)
  db.prepare("UPDATE businesses SET abilities = ? WHERE id = ?")
    .run(JSON.stringify({ book: false, prices: true, location: true, handoff: true, collect_phone: true, off_topic: true }), biz);
  const off = botconfig.getConfig(db, biz);
  const offNames = botconfig.allowedTools(off).map((t) => t.name);
  assert.ok(!offNames.includes('get_availability'));
  assert.ok(!offNames.includes('book_slot'));
  assert.ok(offNames.includes('get_price'));

  const row = bizRow(db, biz);
  const system = ai.buildSystemPrompt(row, ai.factsFor(db, row), off);
  assert.match(system, /الحجز مو من صلاحياتك/);

  const session = bot.createSession(db, biz);
  const provider = new MockProvider([{ text: 'الاستقبال يحجز لك.', toolCalls: [] }]);
  await ai.runModelTurn(db, row, { sessionId: session }, 'أبغى موعد', provider);
  const sent = provider.calls[0].tools.map((t) => t.name);
  assert.ok(!sent.includes('book_slot'));
  assert.ok(sent.includes('get_price'));
});

test('إيقاف صلاحية يخفي بياناتها من نص البوت كمان', () => {
  const { db, biz } = fixture();
  db.prepare('UPDATE businesses SET abilities = ? WHERE id = ?')
    .run(JSON.stringify({ book: false, prices: false, location: false, handoff: false, collect_phone: true, off_topic: true }), biz);
  const row = bizRow(db, biz);
  const cfg = botconfig.getConfig(db, biz);
  const system = ai.buildSystemPrompt(row, ai.factsFor(db, row), cfg);
  assert.doesNotMatch(system, /200/);            // no price
  assert.doesNotMatch(system, /حي النخيل/);       // no address
  assert.doesNotMatch(system, /09:00/);           // no hours
  assert.doesNotMatch(system, /د\. نورة/);        // no doctors
  assert.doesNotMatch(system, /966501234567/);    // no staff numbers
  assert.match(system, /مو من صلاحياتك/);
});

test('نموذج الصلاحيات: المفتاح اللي ما ينرسل يعني مقفول', () => {
  const { db, biz } = fixture();
  // the form sends abilities=1 plus one field per checked ability only
  botconfig.saveConfig(db, biz, { abilities: '1', ability_book: '1', ability_prices: '1' }, 'test');
  let cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.abilities.book, true);
  assert.equal(cfg.abilities.prices, true);
  assert.equal(cfg.abilities.handoff, false);
  assert.equal(cfg.abilities.off_topic, false);

  botconfig.saveConfig(db, biz, {
    abilities: '1', ability_book: '1', ability_prices: '', ability_location: '1',
    ability_handoff: '1', ability_collect_phone: '1', ability_off_topic: '1',
  }, 'test');
  cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.abilities.prices, false);
  assert.equal(cfg.abilities.location, true);
  const names = botconfig.allowedTools(cfg).map((t) => t.name);
  assert.ok(!names.includes('get_price'));
  assert.ok(!names.includes('list_services'));
});

test('إيقاف صلاحية التحويل يمنع التحويل التلقائي بعد تكرار «ما عرف»', async () => {
  const { db, biz } = fixture();
  db.prepare("UPDATE businesses SET abilities = ?, handoff_after = 2 WHERE id = ?")
    .run(JSON.stringify({ book: true, prices: true, location: true, handoff: false, collect_phone: true, off_topic: true }), biz);
  const row = bizRow(db, biz);
  const session = bot.createSession(db, biz);
  const state = { sessionId: session, unsure: 4 };
  const provider = new MockProvider([{ text: 'ما عندي علم.', toolCalls: [] }]);
  const replies = await ai.runModelTurn(db, row, state, 'سؤال صعب', provider);
  const handoffs = db.prepare('SELECT COUNT(*) c FROM handoffs WHERE business_id = ?').get(biz).c;
  assert.equal(handoffs, 0);
  assert.ok(!replies.join(' ').includes('حوّلتك'));

  // with the ability on, the same situation hands off
  db.prepare("UPDATE businesses SET abilities = ? WHERE id = ?")
    .run(JSON.stringify({ book: true, prices: true, location: true, handoff: true, collect_phone: true, off_topic: true }), biz);
  const row2 = bizRow(db, biz);
  const session2 = bot.createSession(db, biz);
  const provider2 = new MockProvider([{ text: 'ما عندي علم.', toolCalls: [] }]);
  const replies2 = await ai.runModelTurn(db, row2, { sessionId: session2, unsure: 4 }, 'سؤال صعب', provider2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM handoffs WHERE business_id = ?').get(biz).c, 1);
  assert.ok(replies2.join(' ').includes('حوّلتك'));
});

test('حد التحويل يقرأ من إعدادات العيادة', async () => {
  const { db, biz } = fixture();
  db.prepare('UPDATE businesses SET handoff_after = 4 WHERE id = ?').run(biz);
  const row = bizRow(db, biz);
  const session = bot.createSession(db, biz);
  const provider = new MockProvider([{ text: 'ما عندي علم.', toolCalls: [] }]);
  await ai.runModelTurn(db, row, { sessionId: session, unsure: 3 }, 'سؤال صعب', provider);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM handoffs WHERE business_id = ?').get(biz).c, 0);
});

test('حفظ تبويب ما يلمس إعدادات تبويب ثاني', () => {
  const { db, biz } = fixture();
  db.prepare('UPDATE businesses SET use_emoji = 1, bot_enabled = 1, tone = ? WHERE id = ?').run('مرح', biz);
  botconfig.saveConfig(db, biz, { abilities: '1', ability_book: '1' }, 'test');
  let cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.useEmoji, true);
  assert.equal(cfg.botEnabled, true);
  assert.equal(cfg.tone, 'مرح');

  botconfig.saveConfig(db, biz, { bot_notes: 'ملاحظة' }, 'test');
  cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.useEmoji, true);
  assert.equal(cfg.botEnabled, true);
  assert.equal(cfg.abilities.book, true);
});

/* ---------- personas ---------- */

test('تطبيق شخصية يغيّر أسلوب البوت ويسجّل نسخة', () => {
  const { db, biz } = fixture();
  const persona = personas.create(db, biz, {
    name: 'سارة الرسمية', bot_name: 'نورة', tone: 'رسمي', dialect: 'فصحى', greeting: 'السلام عليكم، كيف نخدمك؟', reply_length: 'متوسط', use_emoji: '0',
  });
  const before = botconfig.versions(db, biz).length;
  const result = personas.apply(db, biz, persona.id, 'فريق العيادة');
  assert.ok(result.ok);

  const cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.botName, 'نورة');
  assert.equal(cfg.tone, 'رسمي');
  assert.equal(cfg.dialect, 'فصحى');
  assert.equal(cfg.replyLength, 'متوسط');
  assert.equal(cfg.useEmoji, false);
  assert.equal(cfg.personaId, persona.id);

  const list = botconfig.versions(db, biz);
  assert.equal(list.length, before + 1);
  assert.match(list[0].summary, /تطبيق شخصية/);
  assert.equal(list[0].created_by, 'فريق العيادة');

  const row = bizRow(db, biz);
  const system = ai.buildSystemPrompt(row, ai.factsFor(db, row), cfg);
  assert.match(system, /فصحى/);
  assert.match(system, /نبرتك رسمية/);
});

/* ---------- versions ---------- */

test('كل حفظ يسجّل نسخة، والاسترجاع يرجع الإعدادات', () => {
  const { db, biz } = fixture();
  const first = botconfig.saveConfig(db, biz, { tone: 'رسمي', bot_notes: 'ما نحجز لأطفال أقل من 6 سنوات.' }, 'المالك');
  assert.match(first.summary, /النبرة/);
  assert.match(first.summary, /ملاحظات/);
  const firstVersion = botconfig.versions(db, biz)[0].id;

  botconfig.saveConfig(db, biz, { tone: 'مرح', bot_name: 'لمى' }, 'المالك');
  let cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.tone, 'مرح');
  assert.equal(cfg.botName, 'لمى');

  assert.ok(botconfig.restoreVersion(db, firstVersion, biz, 'المالك'));
  cfg = botconfig.getConfig(db, biz);
  assert.equal(cfg.tone, 'رسمي');
  assert.equal(cfg.botName, 'سارة');
  assert.match(cfg.notes, /أطفال/);
  assert.match(botconfig.versions(db, biz)[0].summary, /استرجاع/);
});

test('نحفظ آخر 50 نسخة بس', () => {
  const { db, biz } = fixture();
  for (let i = 0; i < 55; i++) botconfig.saveConfig(db, biz, { handoff_after: (i % 5) + 1 }, 'test');
  const list = botconfig.versions(db, biz);
  assert.equal(list.length, 50);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM bot_versions WHERE business_id = ?').get(biz).c, 50);
});

test('الاسترجاع من نسخة عيادة ثانية مرفوض', () => {
  const { db, biz, other } = fixture();
  botconfig.saveConfig(db, other, { tone: 'رسمي' }, 'test');
  const foreign = botconfig.versions(db, other)[0].id;
  assert.equal(botconfig.restoreVersion(db, foreign, biz, 'test'), null);
  assert.notEqual(botconfig.getConfig(db, biz).tone, 'رسمي');
});

/* ---------- clinic isolation ---------- */

test('عزل قواعد المعرفة بين العيادات', () => {
  const { db, biz, other } = fixture();
  const mine = knowledge.createBase(db, biz, { name: 'قاعدتي' });
  const theirs = knowledge.createBase(db, other, { name: 'قاعدتهم' });
  knowledge.addEntry(db, theirs.id, other, { kind: 'note', body: 'معلومة النور' });

  assert.equal(knowledge.getBase(db, theirs.id, biz), null);
  assert.equal(knowledge.entriesOf(db, theirs.id, biz).length, 0);
  assert.equal(knowledge.listBases(db, biz).length, 1);
  assert.equal(knowledge.deleteBase(db, theirs.id, biz), false);
  assert.ok(knowledge.getBase(db, theirs.id, other));
  assert.equal(knowledge.searchEntries(db, biz, 'النور').length, 0);
  assert.equal(knowledge.searchEntries(db, other, 'النور').length, 1);
  assert.equal(knowledge.deleteEntry(db, knowledge.entriesOf(db, theirs.id, other)[0].id, biz), false);
  assert.equal(knowledge.setLinked(db, theirs.id, biz, true), false);
  assert.ok(knowledge.getBase(db, mine.id, biz));
});

test('عزل الشخصيات: شخصية عيادة ثانية تنطبق بس لو مشتركة', () => {
  const { db, biz, other } = fixture();
  const privateOne = personas.create(db, other, { name: 'شخصية النور', tone: 'رسمي' });
  assert.equal(personas.get(db, privateOne.id, biz), null);
  assert.equal(personas.apply(db, biz, privateOne.id, 'test'), null);
  assert.equal(personas.list(db, biz).length, 0);
  assert.equal(personas.update(db, privateOne.id, biz, { name: 'محاولة' }), null);
  assert.equal(personas.remove(db, privateOne.id, biz), false);

  const shared = personas.create(db, other, { name: 'شخصية مشتركة', tone: 'مرح', shared: '1' });
  const visible = personas.list(db, biz);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].mine, 0);
  assert.ok(personas.apply(db, biz, shared.id, 'test'));
  assert.equal(botconfig.getConfig(db, biz).tone, 'مرح');
});

test('عزل النسخ: حفظ عيادة ما يلمس نسخ عيادة ثانية', () => {
  const { db, biz, other } = fixture();
  botconfig.saveConfig(db, biz, { tone: 'رسمي' }, 'test');
  assert.equal(botconfig.versions(db, other).length, 0);
  assert.equal(botconfig.getConfig(db, other).tone, 'ودود');
});

/* ---------- silence rule ---------- */

test('قاعدة الصمت: متابعة وحدة بس بعد المدة', () => {
  const { db, biz, sessionId } = fixture();
  db.prepare('UPDATE businesses SET silence_minutes = 10 WHERE id = ?').run(biz);
  bot.addMessage(db, sessionId, 'bot', 'تحب أحجز لك؟');
  const nowMs = Date.now();

  assert.equal(ai.silenceSweep(db, { now: new Date(nowMs + 2 * 60000) }).length, 0);
  const sent = ai.silenceSweep(db, { now: new Date(nowMs + 11 * 60000) });
  assert.equal(sent.length, 1);
  // no second nudge in the same silence window
  assert.equal(ai.silenceSweep(db, { now: new Date(nowMs + 20 * 60000) }).length, 0);
});
