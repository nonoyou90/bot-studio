'use strict';
// A clinic can spend a month's model budget in an afternoon: a loop, an
// automation that fires on its own reply, a very busy day. The cap is a count of
// model calls per clinic per day, and over it the model is not handed out.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { open } = require('../src/db');
const aiCap = require('../src/lib/aiCap');

function tmpDb() {
  return path.join('/tmp', 'bot-studio-aicap-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
}

test('السقف بيوقف النداءات عند الحد، والعداد بيمشي', (t) => {
  const file = tmpDb();
  const db = open(file);
  const keep = process.env.AI_DAILY_CALL_CAP;
  process.env.AI_DAILY_CALL_CAP = '3';
  t.after(() => {
    if (keep === undefined) delete process.env.AI_DAILY_CALL_CAP; else process.env.AI_DAILY_CALL_CAP = keep;
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });

  assert.equal(aiCap.capFor(), 3, 'السقف مش زي ما اتظبط');
  assert.equal(aiCap.take(db, 1), true, 'أول نداء اترفض');
  assert.equal(aiCap.take(db, 1), true, 'تاني نداء اترفض');
  assert.equal(aiCap.take(db, 1), true, 'تالت نداء اترفض');
  assert.equal(aiCap.take(db, 1), false, 'رابع نداء عدّى السقف');
  const st = aiCap.state(db, 1);
  assert.equal(st.calls, 3, 'العداد غلط');
  assert.equal(st.blocked, true, 'الحالة مش موقوفة');
  assert.equal(st.left, 0, 'المتبقي مش صفر');
});

test('كل عيادة ليها سقفها، وعيادة ما تسحبش من التانية', (t) => {
  const file = tmpDb();
  const db = open(file);
  const keep = process.env.AI_DAILY_CALL_CAP;
  process.env.AI_DAILY_CALL_CAP = '1';
  t.after(() => {
    if (keep === undefined) delete process.env.AI_DAILY_CALL_CAP; else process.env.AI_DAILY_CALL_CAP = keep;
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });

  assert.equal(aiCap.take(db, 1), true);
  assert.equal(aiCap.take(db, 1), false, 'عيادة ١ عدّت سقفها');
  assert.equal(aiCap.take(db, 2), true, 'عيادة ٢ اتوقفت بسبب عيادة ١');
  assert.equal(aiCap.state(db, 2).calls, 1);
});

test('يوم جديد بيبدأ بعداد جديد', (t) => {
  const file = tmpDb();
  const db = open(file);
  const keep = process.env.AI_DAILY_CALL_CAP;
  process.env.AI_DAILY_CALL_CAP = '2';
  t.after(() => {
    if (keep === undefined) delete process.env.AI_DAILY_CALL_CAP; else process.env.AI_DAILY_CALL_CAP = keep;
    db.close();
    for (const f of [file, file + '-wal', file + '-shm']) { try { fs.unlinkSync(f); } catch (err) {} }
  });

  const day1 = Date.UTC(2026, 11, 9, 10, 0, 0);
  const day2 = Date.UTC(2026, 11, 10, 10, 0, 0);
  assert.equal(aiCap.take(db, 5, day1), true);
  assert.equal(aiCap.take(db, 5, day1), true);
  assert.equal(aiCap.take(db, 5, day1), false, 'عدّى السقف في نفس اليوم');
  assert.equal(aiCap.take(db, 5, day2), true, 'اليوم الجديد ما بدأش من أول');
  assert.equal(aiCap.state(db, 5, day2).calls, 1);
});

test('ما فيه مسار بيعدّي السقف: مفيش حد بينادي الموديل غير الباب المحروس', () => {
  // The guarantee is structural: the model is handed out in exactly one place,
  // and that place counts the call. A new caller that reaches for the provider
  // itself would quietly be free, which is the bug this test exists to prevent.
  const root = path.join(__dirname, '..', 'src');
  const allowed = new Set([path.join(root, 'lib', 'model.js'), path.join(root, 'lib', 'llm.js')]);
  const offenders = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) { walk(full); continue; }
      if (!name.endsWith('.js')) continue;
      if (allowed.has(full)) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('llm.getProvider(')) offenders.push(path.relative(root, full));
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], 'مسارات بتاخد الموديل من غير السقف: ' + offenders.join(', '));
});
