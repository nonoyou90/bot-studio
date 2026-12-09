'use strict';
// Arabic screen walk. Opens every clinic screen in Arabic at 390, 1280 and
// 1440, and fails when a screen errors, overflows sideways, prints Arabic-Indic
// digits, prints the bare percent sign, or leaks a stack trace. With --dump it
// writes every Arabic string on every screen to a flat file, one line each:
//   screen | where on the screen | the string
// Run: node scripts/walk-ar.js            (check, exit 1 on a finding)
//      node scripts/walk-ar.js --dump f   (check and write the flat file)
// Needs Chrome and puppeteer-core: CHROME, PUPPETEER_CORE env, or a local install.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3600);
const BASE = 'http://localhost:' + PORT;
const DB = process.env.WALK_DB || path.join(require('os').tmpdir(), 'walk-ar-' + process.pid + '.db');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const DUMP = (() => { const i = process.argv.indexOf('--dump'); return i > -1 ? process.argv[i + 1] : null; })();
const SHOTS = (() => { const i = process.argv.indexOf('--shots'); return i > -1 ? process.argv[i + 1] : null; })();

function puppeteer() {
  const tries = [process.env.PUPPETEER_CORE, path.join(ROOT, 'node_modules', 'puppeteer-core'),
    '/tmp/bs/v11/bot-studio/node_modules/puppeteer-core'].filter(Boolean);
  for (const t of tries) { try { return require(t); } catch (e) { /* next */ } }
  return null;
}

const DEFAULT_PAGES = ['/inbox', '/dashboard', '/bookings', '/customers', '/campaigns', '/waitlist',
  '/bot', '/bot?tab=model', '/notifications', '/reports', '/import', '/settings', '/clinic',
  '/billing', '/analytics', '/channels', '/knowledge', '/personas', '/automations', '/pages',
  '/assistant', '/portal', '/dashboard?days=14'];
const PAGES = process.env.WALK_PAGES ? process.env.WALK_PAGES.split(',').map((x) => x.trim()).filter(Boolean) : DEFAULT_PAGES;

const ARABIC_INDIC = /[\u0660-\u0669]/;
const PERCENT = /\u066A/;
const TRACE = /ReferenceError|TypeError|Cannot read|is not defined|at \/|\/node_modules\//;

function seed() {
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch (e) { /* fresh */ } }
  process.env.DB_PATH = DB;
  const { open } = require(path.join(ROOT, 'src/db'));
  const signup = require(path.join(ROOT, 'src/lib/signup'));
  const crm = require(path.join(ROOT, 'src/lib/crm'));
  const consent = require(path.join(ROOT, 'src/lib/consent'));
  const db = open(DB);
  const out = signup.provision(db, {
    name: 'عيادة النخبة لطب الأسنان', owner: 'د. ريم العتيبي',
    phone: '+966 55 612 3480', email: 'r@e.sa', city: 'الرياض',
    password: 'Rima-2026-clinic', source: 'signup',
  });
  const biz = out.businessId;
  db.prepare("INSERT OR REPLACE INTO subscriptions (business_id, plan_key, status) VALUES (?, 'growth', 'active')").run(biz);
  const s1 = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تنظيف وتلميع', 350, 30)").run(biz).lastInsertRowid;
  const s2 = db.prepare("INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, 'تبييض الأسنان', 900, 60)").run(biz).lastInsertRowid;
  const d1 = db.prepare("INSERT INTO doctors (business_id, name, active) VALUES (?, 'د. ريم العتيبي', 1)").run(biz).lastInsertRowid;
  for (const wd of [0, 1, 2, 3, 4]) {
    db.prepare("INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, '09:00', '17:00')").run(d1, wd);
    db.prepare("INSERT OR REPLACE INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, 1, '09:00', '17:00')").run(biz, wd);
  }
  const people = [['سعد الحربي', '+966 55 111 2233'], ['منى العتيبي', '+966 55 222 3344'], ['خالد الدوسري', '+966 55 333 4455']];
  let i = 0;
  for (let back = 0; back < 20; back += 2) {
    for (const hour of [10, 12, 16]) {
      const p = people[i % people.length];
      const d = new Date(Date.UTC(2026, 11, 8)); d.setUTCDate(d.getUTCDate() - back);
      const date = d.toISOString().slice(0, 10);
      db.prepare("INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source) VALUES (?,?,?,?,?,?,?,'confirmed','whatsapp')")
        .run(biz, d1, i % 2 ? s1 : s2, p[0], p[1], date + ' ' + String(hour).padStart(2, '0') + ':00:00', date + ' ' + String(hour).padStart(2, '0') + ':30:00');
      i++;
    }
  }
  for (const p of people) crm.ensureCustomer(db, biz, { name: p[0], phone: p[1] });
  consent.grant(db, { businessId: biz, phone: '+966 55 111 2233', scope: 'both', source: 'inbound', channel: 'whatsapp', messageId: 'wamid.HBgMNTU1MTExMjIzMxUCABIULUFBQUFBQUFBQUFBQUFBQUFBQUEA' });
  consent.withdraw(db, { businessId: biz, phone: '+966 55 222 3344', source: 'stop', channel: 'whatsapp' });
  db.close();
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function strings() {
  const ar = /[\u0600-\u06FF]/;
  const rows = [];
  const seen = new Set();
  const section = (el) => {
    let n = el;
    while (n && n !== document.body) {
      const h = n.querySelector && n.querySelector(':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > legend,:scope > caption,:scope > .card-h,:scope > * > .card-h');
      if (h && h.innerText) { const t = h.innerText.replace(/\s+/g, ' ').trim(); if (t) return t.slice(0, 60); }
      n = n.parentElement;
    }
    return '';
  };
  const kind = (el) => {
    const t = el.tagName.toLowerCase();
    if (t === 'button' || (t === 'input' && /submit|button/.test(el.type))) return 'زر';
    if (t === 'label') return 'حقل';
    if (t === 'th') return 'رأس جدول';
    if (t === 'td') return 'خلية';
    if (t === 'option') return 'خيار';
    if (t === 'a') return 'رابط';
    if (/^h[1-4]$/.test(t)) return 'عنوان';
    if (el.classList.contains('muted') || el.classList.contains('tiny') || el.classList.contains('sub') || el.classList.contains('hint')) return 'شرح';
    return 'نص';
  };
  const add = (where, text) => {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    if (s.length < 2 || !ar.test(s)) return;
    const key = where + '|' + s;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(where + ' | ' + s);
  };
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = w.nextNode())) {
    const el = node.parentElement;
    if (!el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    const where = [kind(el), section(el)].filter(Boolean).join(' · ');
    add(where, node.nodeValue);
  }
  document.querySelectorAll('[placeholder],[aria-label],[title],input[type=submit],option').forEach((el) => {
    const where = [kind(el), section(el)].filter(Boolean).join(' · ');
    add(where + ' (سمة)', el.getAttribute('placeholder') || el.getAttribute('aria-label') || el.getAttribute('title') || el.value || el.textContent);
  });
  return rows;
}

(async () => {
  const pup = puppeteer();
  if (!pup) { console.error('walk-ar: puppeteer-core not found (set PUPPETEER_CORE)'); process.exit(2); }
  const clinic = seed();
  const server = spawn('node', ['server.js'], {
    cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: DB }), stdio: 'ignore',
  });
  await sleep(2600);
  const browser = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--window-size=1500,1400'] });
  const findings = [];
  const dump = [];
  try {
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 1000, deviceScaleFactor: 1 });
    await p.goto(BASE + '/inbox/login', { waitUntil: 'networkidle0' });
    await p.type('input[name=serial]', clinic.serial);
    await p.type('input[name=password]', 'Rima-2026-clinic');
    await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle0' }), p.click('button[type=submit]')]);
    for (const url of PAGES) {
      await p.setViewport({ width: 390, height: 900, deviceScaleFactor: 1 });
      const res = await p.goto(BASE + url, { waitUntil: 'networkidle0' }).catch(() => null);
      const status = res ? res.status() : 0;
      if (status !== 200) findings.push(url + ' · HTTP ' + status);
      for (const w of [390, 1280, 1440]) {
        await p.setViewport({ width: w, height: 900, deviceScaleFactor: 1 });
        await sleep(180);
        const m = await p.evaluate((width) => {
          const sw = document.documentElement.scrollWidth; const iw = window.innerWidth;
          const wide = [];
          if (sw > iw + 1) {
            document.querySelectorAll('body *').forEach((el) => {
              const r = el.getBoundingClientRect();
              if (r.width && r.right > iw + 2) wide.push((el.tagName + '.' + String(el.className)).slice(0, 50));
            });
          }
          return { sw, iw, wide: wide.slice(0, 3), text: width === 1280 ? document.body.innerText : '' };
        }, w);
        if (m.sw > m.iw + 1) findings.push(url + ' · overflow at ' + w + ' (' + m.sw + ' > ' + m.iw + ') ' + m.wide.join(' | '));
        if (w !== 1280) continue;
        if (SHOTS) await p.screenshot({ path: path.join(SHOTS, url.replace(/[^a-z0-9]+/gi, '_') + '.png'), fullPage: false });
        const lines = String(m.text || '').split('\n').map((s) => s.trim()).filter(Boolean);
        for (const line of lines) {
          if (ARABIC_INDIC.test(line)) findings.push(url + ' · Arabic-Indic digits · ' + line.slice(0, 90));
          if (PERCENT.test(line)) findings.push(url + ' · bare percent sign · ' + line.slice(0, 90));
          if (TRACE.test(line)) findings.push(url + ' · stack trace on screen · ' + line.slice(0, 90));
        }
        if (DUMP) {
          const rows = await p.evaluate(strings);
          for (const r of rows) dump.push(url + ' | ' + r);
        }
      }
      console.log('walked ' + url);
    }
  } finally {
    await browser.close();
    server.kill('SIGKILL');
    for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch (e) { /* gone */ } }
  }
  if (DUMP) {
    const seen = new Set();
    const unique = dump.filter((l) => { const s = l.split(' | ').slice(1).join(' | '); if (seen.has(s)) return false; seen.add(s); return true; });
    fs.writeFileSync(DUMP, unique.join('\n') + '\n');
    console.log('wrote ' + unique.length + ' strings to ' + DUMP);
  }
  if (findings.length) {
    for (const f of findings) console.log('FINDING ' + f);
    console.log(findings.length + ' finding(s)');
    process.exit(1);
  }
  console.log('walk-ar: ' + PAGES.length + ' screens clean at 390, 1280 and 1440');
})().catch((e) => { console.error(e); process.exit(1); });
