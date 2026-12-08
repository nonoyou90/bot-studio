'use strict';
// The demo says out loud that it is a demo.
//
// A public deployment with published logins is one screenshot away from looking
// like a real clinic, so the strip names the fictional clinic, says the data is
// sample data, says changes are wiped on restart, and gives the two logins. It
// renders only when DEMO_MODE is set: an ordinary install shows nothing at all.

const AR = 'عرض تجريبي: البيانات هنا نموذجية لعيادة وهمية، وأي تغيير يمسح نفسه عند إعادة التشغيل. لوحة المنصة /admin/login بكلمة DemoConsole2026 · لوحة العيادة /inbox/login بالرقم التسلسلي BS-100001 وكلمة DemoOwner2026.';
const EN = 'Demo: sample data for a fictional clinic; changes are wiped when the service restarts. Console /admin/login with DemoConsole2026 · clinic /inbox/login with serial BS-100001 and DemoOwner2026.';

function isDemo() {
  const flag = String(process.env.DEMO_MODE || '').trim().toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'yes' || flag === 'on';
}

function text(lang) {
  return lang === 'en' ? EN : AR;
}

// The strip itself. Kept as one block so the three pages that carry it cannot
// drift into three different promises.
function strip(lang) {
  if (!isDemo()) return '';
  const label = lang === 'en' ? 'Demo' : 'عرض تجريبي';
  return `<div class="demo-strip" role="note">
    <span class="demo-strip-tag">${label}</span>
    <span>${text(lang)}</span>
  </div>`;
}

// The line the console login shows where the default-password hint used to sit.
function consoleLine(lang) {
  if (!isDemo()) return '';
  return lang === 'en'
    ? 'Demo console password: <span class="mono">DemoConsole2026</span>, also written in the strip above.'
    : 'عرض تجريبي: كلمة مرور اللوحة <span class="mono">DemoConsole2026</span>، وهي مكتوبة في الشريط فوق.';
}

module.exports = { isDemo, strip, consoleLine, text, AR, EN };
