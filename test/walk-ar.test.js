'use strict';
// الشاشات العربية: تمر عليها كلها أوتوماتيك وترفض أي فيض أفقي، أو رقم هندي،
// أو علامة ٪ عريانة، أو أثر خطأ على الشاشة. الاختبار بيتخطى نفسه لو مافيه
// كروم على الجهاز (زي CI)، والكلام الكامل هنا: scripts/walk-ar.js.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function chrome() {
  for (const p of [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function puppeteerCore() {
  const tries = [process.env.PUPPETEER_CORE, path.join(ROOT, 'node_modules', 'puppeteer-core'),
    '/tmp/bs/v11/bot-studio/node_modules/puppeteer-core'].filter(Boolean);
  for (const p of tries) { try { require.resolve(p); return p; } catch (e) { /* next */ } }
  return null;
}

test('الشاشات العربية: بلا فيض أفقي، بلا أرقام هندية، بلا أثر خطأ', { timeout: 115000 }, (t) => {
  const browser = chrome();
  const pup = puppeteerCore();
  if (!browser || !pup) return t.skip('no Chrome or puppeteer-core on this machine');
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'walk-ar.js')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 110000,
    env: Object.assign({}, process.env, {
      CHROME: browser,
      PUPPETEER_CORE: pup,
      PORT: process.env.WALK_PORT || '3611',
      WALK_PAGES: '/dashboard,/reports,/customers,/channels,/import,/billing',
    }),
  });
  assert.equal(run.status, 0, 'walk-ar: ' + (run.stdout || '') + (run.stderr || ''));
});
