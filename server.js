'use strict';

// Before anything else can write a line: no patient phone, email or message
// body reaches the log, including from the error paths.
require('./src/lib/safelog').install();
const { loadEnv } = require('./src/lib/env');
loadEnv();
const path = require('path');
const express = require('express');
const session = require('express-session');
const { getDb } = require('./src/store');
const { e } = require('./src/views/layout');
const bot = require('./src/lib/bot');
const ai = require('./src/lib/ai');
const llm = require('./src/lib/llm');
const security = require('./src/lib/security');
const staff = require('./src/lib/staff');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Every response carries the same baseline headers, and every state-changing
// request has to come from a page this app served. Both are here, not in the
// routes, so no route can forget them.
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(security.headers);
app.use(security.requireSameOrigin);

// Keep the raw body: the WhatsApp webhook verifies Meta's signature over it.
app.use(express.json({
  limit: '1mb',
  verify: (req, res, buf) => {
    req.rawBody = buf && buf.length ? buf.toString('utf8') : '';
  },
}));
app.use(express.urlencoded({ extended: true }));
// httpOnly keeps the cookie out of reach of any script; sameSite=lax keeps it
// off cross-site requests; secure turns on by itself when the app is reached
// over HTTPS (a tunnel terminates TLS in front of the process, hence proxy).
// Sessions live in the database, not in this process's memory: a restart used to
// sign the whole clinic out mid-shift, a second instance could not see the first
// one's sessions, and nothing expired them.
const { SqliteStore } = require('./src/lib/sessionStore');
const SESSION_TTL_MS = 1000 * 60 * 60 * 12;
app.use(session({
  secret: process.env.SESSION_SECRET || 'bot-studio-dev-secret',
  store: new SqliteStore(getDb(), { ttlMs: SESSION_TTL_MS }),
  resave: false,
  saveUninitialized: false,
  // A session lasts twelve hours and renews while the clinic keeps working, so a
  // long day at the desk does not throw anyone out mid-shift.
  rolling: true,
  proxy: true,
  cookie: { httpOnly: true, maxAge: SESSION_TTL_MS, sameSite: 'lax', secure: 'auto' },
}));
if (process.env.QUERY_STATS) {
  const { getDb } = require('./src/store');
  app.use((req, res, next) => {
    const db = getDb();
    if (db.__stats) db.__stats.count = 0;
    const started = process.hrtime.bigint();
    const end = res.end.bind(res);
    res.end = function (...args) {
      if (!res.headersSent) {
        res.setHeader('X-Queries', String(db.__stats ? db.__stats.count : -1));
        res.setHeader('X-Ms', (Number(process.hrtime.bigint() - started) / 1e6).toFixed(1));
      }
      return end(...args);
    };
    next();
  });
}
app.use('/assets', express.static(path.join(__dirname, 'public')));
// The service worker has to sit at the root to control the whole app, so it is
// served on its own path rather than under /assets.
app.get('/sw.js', (req, res) => {
  res.set('Service-Worker-Allowed', '/');
  res.set('Cache-Control', 'no-cache');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'public', 'sw.js'));
});
app.get('/favicon.ico', (req, res) => res.status(204).end());
// A one-page field-rep tool, served exactly as it was written: no auth, no
// session, no app state, nothing else on the page. It numbers its own messages
// and keeps the count in localStorage, so it needs an origin that outlives a
// preview frame rather than the Files viewer.
app.get('/composer', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.type('html');
  res.sendFile(path.join(__dirname, 'public', 'composer.html'));
});

/* ---------------- the public site ---------------- */

// Everything a clinic reads before it ever sees the panel. The pages live in
// src/routes/site.js and share the marketing shell in src/views/site.js.
// One guard in front of every writing route: the policy table lives in
// src/lib/permissions.js, not in each route.
require('./src/lib/permissions').install(app);

app.use('/', require('./src/routes/app'));
app.use('/', require('./src/routes/site'));

/* ---------------- chat page: the owner's preview ---------------- */

// Who is previewing. Staff (owner or reception) and the client portal both
// count; an anonymous visitor does not. The preview chat writes real bookings,
// so it is a signed-in tool and never a public page.
function previewScope(req) {
  const scope = staff.sessionScope(req);
  if (scope) return scope;
  const portalId = req.session && req.session.portalBusinessId ? Number(req.session.portalBusinessId) : 0;
  if (portalId) {
    return { isAdmin: false, businessId: portalId, name: 'مالك العيادة', staffName: null, staffId: null, isOwner: true, viaPortal: true };
  }
  return null;
}

// The clinic this preview talks to. A slug is only honoured for the platform
// owner: everyone else gets the clinic their own session is scoped to, so a
// crafted ?b= cannot point the preview at someone else's clinic.
function previewBusiness(db, scope, wanted) {
  if (!scope) return null;
  const w = wanted || {};
  const byId = (id) => db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(id)) || null;
  if (!scope.isAdmin) return byId(scope.businessId);
  if (w.slug) return db.prepare('SELECT * FROM businesses WHERE slug = ?').get(String(w.slug)) || null;
  if (w.id) return byId(w.id);
  return db.prepare('SELECT * FROM businesses ORDER BY id LIMIT 1').get() || null;
}

app.get('/chat', (req, res) => {
  const db = getDb();
  const scope = previewScope(req);
  if (!scope) return res.redirect('/inbox/login');
  const biz = previewBusiness(db, scope, { slug: req.query.b, id: req.query.clinic });

  if (!biz) {
    if (!scope.isAdmin) return res.redirect('/inbox');
    const clinics = db.prepare('SELECT * FROM businesses ORDER BY id').all();
    const items = clinics.map((c) => `<a class="picker-item" href="/chat?b=${encodeURIComponent(c.slug)}">
      <span class="chat-avatar">${e(c.name.slice(0, 1))}</span>
      <span><strong>${e(c.name)}</strong><small>${e(c.city || '')} · ${c.bot_enabled ? 'البوت يعمل' : 'البوت متوقف'}</small></span>
      <span class="arrow">‹</span>
    </a>`).join('');
    return res.send(`<!doctype html>
<html lang="ar" dir="rtl" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>اختر عيادة · Bot Studio</title><link rel="stylesheet" href="/assets/style.css">
<script>try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>
</head><body class="chat-body" style="display:block">
<div class="picker">
  <h1>جرّب محادثة الواتساب</h1>
  <p>معاينة بوت أي عيادة، بنفس محادثة الواتساب. الحجز اللي تسويه هنا ينزل في العيادة نفسها.</p>
  <div class="picker-list">${items || '<div class="empty">ما فيه عيادات بعد. أضف عيادة من لوحة المالك.</div>'}</div>
  <p style="margin-top:20px"><a href="/">← رجوع للرئيسية</a></p>
</div>
</body></html>`);
  }

  // The clinic's own welcome message opens the thread, the same words its
  // WhatsApp bot sends. It is drawn from config, not written to the database,
  // so a visitor who never types leaves no session behind.
  const greeting = String(biz.greeting || `وعليكم السلام ورحمة الله، حياك الله في ${biz.name}. أنا ${biz.bot_name}، كيف أقدر أساعدك؟`).trim();

  res.send(`<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(biz.name)} · محادثة</title>
<link rel="stylesheet" href="/assets/style.css">
<script>try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>
</head>
<body class="chat-body">
<div class="chat-shell" id="chat" data-slug="${e(biz.slug)}" data-session="${e(req.query.s || '')}">
  <header class="chat-head">
    <span class="chat-avatar">${e(biz.name.slice(0, 1))}</span>
    <div class="chat-head-info">
      <strong>${e(biz.name)}</strong>
      <span>${e(biz.bot_name)} · متصل الآن</span>
      <span class="chat-badge">${e(llm.getConfig().configured ? 'AI · ' + llm.getConfig().provider : 'ردود جاهزة')}</span>
    </div>
    ${scope.isAdmin ? '<a href="/chat">تغيير</a>' : ''}
  </header>
  <div class="chat-log has-av" id="log"><div class="msg msg-bot"><span class="msg-who">${e(biz.bot_name)}</span>${e(greeting)}</div></div>
  <div class="chips" id="chips">
    <button class="chip" type="button">كم سعر التنظيف؟</button>
    <button class="chip" type="button">أوقات الدوام؟</button>
    <button class="chip" type="button">أبغى موعد</button>
    <button class="chip" type="button">أتكلم مع موظف</button>
  </div>
  <form class="chat-input" id="form">
    <input id="text" type="text" autocomplete="off" placeholder="اكتب رسالتك هنا…">
    <button class="chat-send" type="submit" aria-label="إرسال"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M4 12l16-7-6.2 16-2.3-6.3z"/><path d="M11.5 14.7L20 5"/></svg></button>
  </form>
  <div class="chat-note">تجربة محلية — البوت يقرأ من بيانات العيادة في قاعدة البيانات</div>
</div>
<script src="/assets/js/avatar.js"></script>
<script src="/assets/chat.js"></script>
</body>
</html>`);
});

/* ---------------- chat api ---------------- */

// The preview API carries the same guard as the page: signed-in staff only, and
// the clinic comes from the session, not from the request body.
app.get('/api/clinics', (req, res) => {
  const db = getDb();
  const scope = previewScope(req);
  if (!scope) return res.status(401).json({ error: 'not_signed_in' });
  const rows = scope.isAdmin
    ? db.prepare('SELECT id, name, slug, city, bot_enabled FROM businesses ORDER BY id').all()
    : db.prepare('SELECT id, name, slug, city, bot_enabled FROM businesses WHERE id = ?').all(scope.businessId);
  res.json(rows);
});

app.post('/api/sessions', (req, res) => {
  const db = getDb();
  const scope = previewScope(req);
  if (!scope) return res.status(401).json({ error: 'not_signed_in' });
  const biz = previewBusiness(db, scope, { slug: req.body.slug });
  if (!biz) return res.status(404).json({ error: 'clinic_not_found' });
  const id = bot.createSession(db, biz.id);
  res.json({ sessionId: id, business: { id: biz.id, name: biz.name, city: biz.city, botName: biz.bot_name, botEnabled: !!biz.bot_enabled } });
});

app.get('/api/sessions/:id', (req, res) => {
  const db = getDb();
  const scope = previewScope(req);
  if (!scope) return res.status(401).json({ error: 'not_signed_in' });
  const s = staff.sessionInScope(db, scope, req.params.id);
  if (!s) return res.status(404).json({ error: 'session_not_found' });
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(s.business_id);
  res.json({
    sessionId: s.id,
    business: { id: biz.id, name: biz.name, city: biz.city, botName: biz.bot_name, botEnabled: !!biz.bot_enabled },
    messages: bot.messagesOf(db, s.id),
    engine: llm.getConfig().configured ? llm.getConfig().provider : 'rules',
  });
});

app.post('/api/sessions/:id/messages', async (req, res) => {
  const db = getDb();
  const scope = previewScope(req);
  if (!scope) return res.status(401).json({ error: 'not_signed_in' });
  if (!staff.sessionInScope(db, scope, req.params.id)) return res.status(404).json({ error: 'session_not_found' });
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'empty_message' });
  try {
    const result = await ai.handleMessageWithAI(db, req.params.id, text);
    if (!result.ok && result.error === 'session_not_found') return res.status(404).json({ error: result.error });
    res.json({
      replies: result.replies || result.messages || [],
      engine: result.engine || 'rules',
      fallback: !!result.fallback,
    });
  } catch (err) {
    console.error('[chat] failed:', err);
    res.status(500).json({ error: 'chat_failed' });
  }
});

/* ---------------- admin & portal ---------------- */

app.use('/api/v1', require('./src/routes/publicapi'));
app.use('/api', require('./src/routes/api'));
app.use('/admin', require('./src/routes/admin'));
app.use('/dashboard', require('./src/routes/dashboard'));
app.use('/onboarding', require('./src/routes/onboarding'));
app.use('/inbox', require('./src/routes/inbox'));
app.use('/businesses', require('./src/routes/businesses'));
app.use('/review', require('./src/routes/review'));
app.use('/tickets', require('./src/routes/tickets'));
app.use('/leads', require('./src/routes/leads'));
app.use('/analytics', require('./src/routes/analytics'));
app.use('/serials', require('./src/routes/serials'));
app.use('/activate', require('./src/routes/activate'));
app.use('/signup', require('./src/routes/signup'));
app.use('/settings', require('./src/routes/settings'));
app.use('/api-keys', require('./src/routes/apikeys'));
app.use('/clinic', require('./src/routes/clinic'));
app.use('/reset', require('./src/routes/reset'));
app.use('/bookings', require('./src/routes/bookings'));
app.use('/customers', require('./src/routes/customers'));
app.use('/bot', require('./src/routes/bot'));
app.use('/knowledge', require('./src/routes/knowledge'));
app.use('/personas', require('./src/routes/personas'));
app.use('/channels', require('./src/routes/channels'));
app.use('/automations', require('./src/routes/automations'));
app.use('/import', require('./src/routes/import'));
app.use('/billing', require('./src/routes/billing'));
app.use('/campaigns', require('./src/routes/campaigns'));
app.use('/reports', require('./src/routes/reports'));
app.use('/assistant', require('./src/routes/assistant'));
app.use('/search', require('./src/routes/search'));
app.use('/pages', require('./src/routes/pages'));
app.use('/waitlist', require('./src/routes/waitlist'));
app.use('/notifications', require('./src/routes/notifications'));
app.use('/webhook/whatsapp', require('./src/routes/webhook'));
app.use('/portal', require('./src/routes/portal'));
// The clinic's own website: a public chat page and the one-line embed script.
const widget = require('./src/routes/widget');
app.use('/w', widget.router);
app.get('/widget.js', (req, res) => res.type('application/javascript')
  .set('Cache-Control', 'public, max-age=300').send(widget.embedScript()));
// The patient's own appointment page: no login, one signed link per booking.
app.use('/a', require('./src/routes/manage'));
app.use('/demo', require('./src/routes/demo'));

app.use((req, res) => res.status(404).send('الصفحة غير موجودة'));

if (require.main === module) {
  const db = getDb();
  const count = db.prepare('SELECT COUNT(*) c FROM businesses').get().c;
  // 0.0.0.0 so the phone on the same wifi (and a tunnel) can reach it, and the
  // port comes from the environment so a tunnel or a host can pick one.
  app.listen(PORT, '0.0.0.0', () => {
    const nets = require('os').networkInterfaces();
    const lan = Object.keys(nets)
      .filter((name) => !/^lo/i.test(name))
      .map((name) => nets[name].find((net) => net.family === 'IPv4' && !net.internal))
      .filter(Boolean)
      .map((net) => net.address)[0];
    console.log('');
    console.log('  Bot Studio is running: http://localhost:' + PORT);
    if (lan) console.log('  Same wifi:             http://' + lan + ':' + PORT);
    console.log('  Owner panel:   http://localhost:' + PORT + '/admin');
    const weak = security.weakSettings();
    if (weak.length) {
      console.log('');
      console.log('  Before this is reachable from the internet:');
      for (const line of weak) console.log('   - ' + line);
    }
    console.log('  Client portal: http://localhost:' + PORT + '/portal');
    console.log('  Owner preview: http://localhost:' + PORT + '/chat  (signed-in staff only)');
    console.log('  Bot editor:    http://localhost:' + PORT + '/bot');
    if (!count) console.log('\n  Note: no clinics in the database yet. Run "npm run seed" (or the launcher) to add the demo clinic.\n');
    console.log('');
  });
  // Give Meta our own callback URL on boot when the operator saved a public one.
  // A tunnel restart changes the hostname, and this is what stops the manual
  // dashboard edit from being the only way to fix it. Delayed so the port is up
  // and the tunnel in front of it can answer Meta's verification GET.
  setTimeout(async () => {
    try {
      const hooks = require('./src/lib/meta-hooks');
      const rows = hooks.bootCandidates(getDb());
      for (const row of rows) {
        const out = await hooks.override(row, row.public_base, {});
        hooks.record(getDb(), row.business_id, 'hook_override', out);
        console.log('[webhook] register ' + (out.ok ? 'ok' : 'failed code=' + out.code) + ' url=' + out.callback);
      }
    } catch (err) {
      console.log('[webhook] register failed: ' + err.message);
    }
  }, 2500);

  // Queued mail. The run at boot is the catch-up: a reminder that came due while
  // this process was down goes out on the first sweep after it starts.
  const mailQueue = require('./src/lib/mail/queue');
  const mailSweep = mailQueue.start(getDb());
  mailSweep.first.then((out) => {
    if (out && (out.sent || out.failed || out.skipped)) {
      console.log('[mail] queue: ' + out.sent + ' sent, ' + out.failed + ' failed, ' + out.skipped + ' waiting for a sender');
    }
  }).catch((err) => console.error('[mail] queue failed:', err.message));

  // Post-chat automations: one sweep a minute, each trigger fires once.
  const automations = require('./src/lib/automations');
  setInterval(async () => {
    try {
      const campaigns = require('./src/lib/campaigns');
      const due = campaigns.runDue(getDb());
      if (due.sent || due.failed) console.log('[campaigns] scheduled: ' + due.sent + ' sent');
      // Holds nobody confirmed: warn the desk while there is still time, tell the
      // patient before anything is let go, and release only where the clinic's
      // own policy says so. A hold we could not announce stays where it is.
      const bookingLib = require('./src/lib/booking');
      const shops = getDb().prepare('SELECT id FROM businesses').all();
      for (const shop of shops) {
        const out = await bookingLib.holdSweep(getDb(), shop.id);
        if (out.warned.length) console.log('[holds] warned the desk about ' + out.warned.length + ' hold(s)');
        if (out.kept.length) console.log('[holds] kept ' + out.kept.length + ' hold(s) we could not announce');
        if (out.released.length) console.log('[holds] released ' + out.released.length + ' unconfirmed hold(s)');
      }
      // The one message a clinic gets when it opens: three numbers, once a day,
      // and nothing at all when the night was quiet.
      const nightly = require('./src/lib/nightly');
      const digests = await nightly.runDue(getDb());
      for (const digest of digests) {
        if (digest.status === 'sent') console.log('[nightly] summary sent for clinic ' + digest.businessId);
      }
      // A copy of the whole database, once a night, checked and kept. A failure
      // is recorded where the platform owner sees it, never swallowed.
      const backup = require('./src/lib/backup');
      if (backup.due(getDb())) {
        const out = backup.run(getDb(), { trigger: 'nightly' });
        if (out.ok) console.log('[backup] wrote ' + out.file + ' (' + out.bytes + ' bytes)');
        else console.error('[backup] FAILED: ' + out.error);
      }
      // Raw webhook payloads are kept to diagnose a delivery problem, not
      // forever: one sweep a day drops what is older than the retention window,
      // and reports how many rows went, never what was in them.
      const retention = require('./src/lib/retention');
      if (retention.due()) {
        const out = retention.sweep(getDb());
        if (out.removed) console.log('[retention] removed ' + out.removed + ' raw webhook payload(s) older than ' + out.keepDays + ' days');
      }
      const sent = await automations.run(getDb());
      const ok = sent.filter((row) => row.status === 'sent');
      if (ok.length) console.log('[automations] sent ' + ok.length + ' message(s)');
    } catch (err) {
      console.error('[automations] failed:', err.message);
    }
  }, 60 * 1000);
  // Smart waitlist: an offer that ran out moves to the next patient in line.
  setInterval(async () => {
    try {
      const waitlist = require('./src/lib/waitlist');
      const result = waitlist.expireDue(getDb());
      if (result.offers.length) await waitlist.deliver(getDb(), result.offers);
      if (result.expired.length) console.log('[waitlist] ' + result.expired.length + ' offer(s) expired, ' + result.offers.length + ' new offer(s)');
    } catch (err) {
      console.error('[waitlist] failed:', err.message);
    }
  }, 60 * 1000);
  // Follow up once with a customer who went quiet (قاعدة الصمت).
  setInterval(() => {
    try {
      const sent = ai.silenceSweep(getDb());
      if (sent.length) console.log('[silence] follow-up sent for ' + sent.length + ' conversation(s)');
    } catch (err) {
      console.error('[silence] failed:', err.message);
    }
  }, 60 * 1000);
}

module.exports = app;
