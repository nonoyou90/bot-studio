'use strict';
// A clinic can spend a month's model budget in an afternoon: a loop, an
// automation that fires on its own reply, a very busy day. The allowance is
// counted in tokens, because that is what the provider bills, and over it the
// model is not handed out.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { open } = require('../src/db');
const aiCap = require('../src/lib/aiCap');

function tmpDb() {
  return path.join('/tmp', 'bot-studio-aicap-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

function withEnv(t, value) {
  const keep = process.env.AI_DAILY_TOKEN_CAP;
  process.env.AI_DAILY_TOKEN_CAP = String(value);
  t.after(() => {
    if (keep === undefined) delete process.env.AI_DAILY_TOKEN_CAP; else process.env.AI_DAILY_TOKEN_CAP = keep;
  });
}

test('السقف بالتوكن: يقفل لما الرصيد يخلص، والعداد يمشي', (t) => {
  const file = tmpDb();
  const db = open(file);
  withEnv(t, 3000);
  t.after(() => {
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });

  assert.equal(aiCap.capFor(db, 1), 3000);
  assert.equal(aiCap.allow(db, 1), true);
  aiCap.record(db, 1, { input: 800, output: 200 });
  aiCap.record(db, 1, { input: 1500, output: 400 });
  assert.equal(aiCap.state(db, 1).tokens, 2900, 'التوكنز مش متجمعة صح');
  assert.equal(aiCap.allow(db, 1), true, 'لسه فيه رصيد');
  aiCap.record(db, 1, { total: 400 });
  const st = aiCap.state(db, 1);
  assert.equal(st.tokens, 3300);
  assert.equal(st.calls, 3, 'النداءات بتتعد كمان، للعرض');
  assert.equal(st.blocked, true, 'عدّى الرصيد وما وقفش');
  assert.equal(aiCap.allow(db, 1), false);
});

test('رد ما فيهوش عدّاد بيتسجل كنداء على الأقل', (t) => {
  const file = tmpDb();
  const db = open(file);
  withEnv(t, 100000);
  t.after(() => {
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });
  aiCap.record(db, 1, null);
  const st = aiCap.state(db, 1);
  assert.equal(st.calls, 1, 'النداء ما اتسجلش');
  assert.equal(st.tokens, 0);
});

test('كل عيادة ليها رصيدها، وعيادة ما تسحبش من التانية', (t) => {
  const file = tmpDb();
  const db = open(file);
  withEnv(t, 1000);
  t.after(() => {
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });
  aiCap.record(db, 1, { total: 1000 });
  assert.equal(aiCap.allow(db, 1), false, 'عيادة 1 عدّت رصيدها');
  assert.equal(aiCap.allow(db, 2), true, 'عيادة 2 اتوقفت بسبب عيادة 1');
  assert.equal(aiCap.state(db, 2).tokens, 0);
});

test('يوم جديد بيبدأ برصيد جديد', (t) => {
  const file = tmpDb();
  const db = open(file);
  withEnv(t, 1000);
  t.after(() => {
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });
  const day1 = Date.parse('2026-12-09T10:00:00Z');
  const day2 = Date.parse('2026-12-10T10:00:00Z');
  aiCap.record(db, 5, { total: 1200 }, day1);
  assert.equal(aiCap.allow(db, 5, day1), false, 'عدّى الرصيد في نفس اليوم');
  assert.equal(aiCap.allow(db, 5, day2), true, 'اليوم الجديد ما بدأش من أول');
  assert.equal(aiCap.state(db, 5, day2).tokens, 0);
});

test('رقم العيادة بيغلب الافتراضي، وفاضي بيرجّعه للافتراضي', (t) => {
  const file = tmpDb();
  const db = open(file);
  withEnv(t, 2000);
  t.after(() => {
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });
  const biz = db.prepare("INSERT INTO businesses (name, slug, city, phone, timezone, currency, serial) VALUES ('عيادة الرقم', 'cap', 'الرياض', '011', 'Asia/Riyadh', 'SAR', 'BS-960399')").run().lastInsertRowid;

  const before = aiCap.state(db, biz);
  assert.equal(before.own, false, 'ما فيه رقم للعيادة، فلازم يتقرا كذا');
  assert.equal(before.cap, 2000, 'وقتها يمشي الافتراضي');

  assert.equal(aiCap.setClinicTokens(db, biz, 50000), 50000);
  const after = aiCap.state(db, biz);
  assert.equal(after.own, true);
  assert.equal(after.cap, 50000, 'رقم العيادة هو اللي يمشي');

  assert.equal(aiCap.setClinicTokens(db, biz, ''), 0);
  assert.equal(aiCap.state(db, biz).cap, 2000, 'الفاضي بيرجع للافتراضي');
  assert.equal(aiCap.state(db, biz).own, false);
});
