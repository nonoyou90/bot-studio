'use strict';
// رقم واحد لكل المنتج: أرقام لاتينية داخل النص العربي، زي اللي واتساب بيطبعها
// وزي كل لوحة خليجية العيادة بتتقارن بيها. الاختبار ده بيمنع رجوع الأرقام العربية
// لشاشة، لأنه رجع مرة وكان لازم يتلقط بالعين.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const AR_DIGITS = /[\u0660-\u0669]/;

// الملفات اللي بتقرا الأرقام العربية من رسالة مريض أو بتعرفها كجدول: دي مش عرض،
// دي مدخلات، وبتفضل زي ما هي.
const PARSING = new Set([
  'src/lib/time.js',
  'src/lib/assistant.js',
  'src/lib/waitlist.js',
  'src/lib/qr.js',
]);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('ما فيه رقم عربي في أي نص بيطلع للشاشة', () => {
  const root = path.join(__dirname, '..');
  const offenders = [];
  for (const file of walk(path.join(root, 'src'))) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (PARSING.has(rel)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
      if (AR_DIGITS.test(line)) offenders.push(rel + ':' + (index + 1) + ' ' + trimmed.slice(0, 90));
    });
  }
  assert.deepStrictEqual(offenders, [], 'أرقام عربية في نصوص الشاشة:\n' + offenders.join('\n'));
});
