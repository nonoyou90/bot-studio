// Measures every screen at the five widths a screen has to hold: 390 phone,
// 768 tablet portrait, 1024 tablet landscape, 1280 laptop, 1440 large.
// A screen is not finished until it has been run through this and the report is
// empty. Screenshots for the two tablet widths land in the output folder.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
let puppeteer;
try { puppeteer = require('puppeteer-core'); } catch (err) {
  console.error('puppeteer-core is not installed. Run: npm i -D puppeteer-core');
  process.exit(1);
}
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.SIZE_PORT || 3451);
const BASE = 'http://localhost:' + PORT;
const OUT = process.env.SIZE_OUT || path.join(ROOT, 'sizes');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIDTHS = [
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '768', width: 768, height: 1024, mobile: true },
  { name: '1024', width: 1024, height: 768, mobile: false },
  { name: '1280', width: 1280, height: 900, mobile: false },
  { name: '1440', width: 1440, height: 900, mobile: false },
];
const ROUTES = ['/dashboard', '/inbox', '/bookings', '/bot', '/pages', '/clinic/hours', '/clinic/settings', '/reports', '/customers', '/knowledge', '/notifications'];
const SHOT = new Set(['/dashboard', '/inbox', '/bookings', '/bot', '/pages', '/clinic/hours']);

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = spawn('node', ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: process.env.SIZE_DB || path.join(ROOT, 'data', 'botstudio.db'), ADMIN_PASSWORD: 'admin123' }), stdio: 'ignore' });
  await sleep(2600);
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--lang=ar'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(BASE + '/inbox/login', { waitUntil: 'networkidle0' });
  await page.type('input[name=serial]', 'BS-100001');
  await page.type('input[name=phone]', '0112345678');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => null), page.click('button[type=submit]')]);

  const problems = [];
  for (const vp of WIDTHS) {
    await page.setViewport({ width: vp.width, height: vp.height, isMobile: vp.mobile, hasTouch: vp.mobile, deviceScaleFactor: 1 });
    for (const route of ROUTES) {
      await page.goto(BASE + route, { waitUntil: 'networkidle0' });
      await sleep(220);
      const m = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const out = { pageOver: document.documentElement.scrollWidth - vw, wide: [], small: [], zoom: [], hidden: [], nativeLeak: [] };
        document.querySelectorAll('body *').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return;
          if (getComputedStyle(el).position === 'fixed') return;
          if (r.right > vw + 2 && el.children.length === 0) out.wide.push((el.className || el.tagName) + ' +' + Math.round(r.right - vw));
        });
        document.querySelectorAll('a,button,input,select,[role=button]').forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return;
          if (r.height < 32 || r.width < 32) out.small.push((el.textContent || el.name || el.tagName).trim().slice(0, 18) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
        });
        document.querySelectorAll('input,select,textarea').forEach((el) => {
          const fs2 = parseFloat(getComputedStyle(el).fontSize);
          if (fs2 && fs2 < 16) out.zoom.push((el.name || el.tagName) + ' ' + fs2);
        });
        // a table wider than its box with no scroll container is unreachable
        document.querySelectorAll('table').forEach((t) => {
          const box = t.parentElement;
          const scrollable = box && (getComputedStyle(box).overflowX === 'auto' || getComputedStyle(box).overflowX === 'scroll');
          if (t.scrollWidth > t.clientWidth + 2 && !scrollable) out.hidden.push('table ' + t.scrollWidth + '>' + t.clientWidth);
        });
        document.querySelectorAll('input[type=file], input[type=date], input[type=time], input[type=datetime-local]').forEach((el) => {
          if (el.closest('.file-pick, .date-pick, .time-pick, .togwrap, [data-custom]')) return;
          out.nativeLeak.push(el.type + (el.name ? ' ' + el.name : ''));
        });
        return out;
      });
      const tag = vp.name + ' ' + route;
      if (m.pageOver > 0) problems.push(tag + ' · الصفحة تتحرك أفقي ' + m.pageOver);
      if (m.wide.length) problems.push(tag + ' · عناصر برّا الشاشة: ' + m.wide.slice(0, 3).join(', '));
      if (m.small.length) problems.push(tag + ' · أهداف صغيرة: ' + m.small.slice(0, 4).join(', '));
      if (m.zoom.length) problems.push(tag + ' · حقول تصغّر الشاشة: ' + m.zoom.slice(0, 3).join(', '));
      if (m.hidden.length) problems.push(tag + ' · جدول مقطوع: ' + m.hidden.slice(0, 2).join(', '));
      if (m.nativeLeak.length) problems.push(tag + ' · أداة متصفح بإنجليزي: ' + m.nativeLeak.slice(0, 3).join(', '));
      if ((vp.name === '768' || vp.name === '1024') && SHOT.has(route)) {
        await page.screenshot({ path: OUT + '/' + vp.name + '-' + route.replace(/\//g, '_') + '.png' });
      }
    }
  }
  fs.writeFileSync(OUT + '/report.txt', problems.join('\n'));
  console.log(problems.length ? problems.join('\n') : 'CLEAN');
  await browser.close();
  server.kill();
})().catch((e) => { console.error(e.stack); process.exit(1); });
