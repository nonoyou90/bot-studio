'use strict';
// Who may do what inside a clinic, in one table.
//
// Every guarded route asks this file, and every screen asks the same file before
// it draws a button, so the screen and the route behind it cannot disagree. The
// levels are the owner's own three: the owner, reception, and staff.
//
// read   - see the area at all
// edit   - change something inside it (confirm, move, reply, retry a notice)
// cancel - cancel a booking
// manage - change the clinic's own setup: prices, doctor hours, team, channels,
//          the bot itself, and money

const ROLES = ['owner', 'reception', 'staff'];

const AREAS = ['bookings', 'chats', 'patients', 'waitlist', 'bot', 'settings', 'money', 'team'];

const MATRIX = {
  owner: {
    read: '*',
    edit: '*',
    cancel: '*',
    manage: '*',
  },
  reception: {
    // Bookings, patients, conversations and the waitlist, and the bot's daily
    // settings. Not the money, not the clinic's setup.
    read: ['bookings', 'chats', 'patients', 'waitlist', 'bot'],
    edit: ['bookings', 'chats', 'patients', 'waitlist'],
    cancel: ['bookings'],
    manage: [],
  },
  staff: {
    // The bookings and the conversations, and nothing that changes a price or a
    // doctor's hours.
    read: ['bookings', 'chats'],
    edit: ['bookings', 'chats'],
    cancel: [],
    manage: [],
  },
};

function roleOf(scope) {
  if (!scope) return null;
  if (scope.isAdmin) return 'owner';
  const role = String(scope.role || '').trim();
  if (ROLES.includes(role)) return role;
  return scope.isOwner ? 'owner' : 'staff';
}

function allowed(role, action) {
  const table = MATRIX[role] || MATRIX.staff;
  const list = table[action];
  if (!list) return false;
  return list === '*' || list.includes('*');
}

function can(scope, action, area) {
  const role = roleOf(scope);
  if (!role) return false;
  const table = MATRIX[role] || MATRIX.staff;
  const list = table[action];
  if (!list) return false;
  if (list === '*') return true;
  if (area === undefined || area === null) return list.length > 0;
  return list.includes(area);
}

// The same answers in a shape a page can read without asking eight times.
function forScope(scope) {
  const role = roleOf(scope) || 'staff';
  const out = { role, label: LABELS[role] };
  for (const action of ['read', 'edit', 'cancel', 'manage']) {
    out[action] = {};
    for (const area of AREAS) out[action][area] = can(scope, action, area);
  }
  out.can = (action, area) => can(scope, action, area);
  return out;
}

const LABELS = { owner: 'المالك', reception: 'الاستقبال', staff: 'موظف' };

// One guard for every writing route. The rules below are the whole policy: a
// route that matches none of them is a public route (login, webhook, the
// marketing site, the patient portal) and stays open, as it was.
const RULES = [
  // Reading a page the level may not see is also a route question: the money and
  // the clinic's setup are owner-only, so their pages are shut for the others.
  ['GET', /^\/billing(\/|$)/, 'read', 'money'],
  ['GET', /^\/(channels|automations|campaigns|api-keys)(\/|$)/, 'read', 'settings'],
  // The patient record, the knowledge base and the bot's own screens are not
  // for every level: reception may read them, staff may not.
  ['GET', /^\/customers(\/|$)/, 'read', 'patients'],
  // Import rewrites the patient list, so it sits with the clinic's setup.
  ['GET', /^\/import(\/|$)/, 'read', 'settings'],
  ['GET', /^\/(knowledge|personas|assistant|bot)(\/|$)/, 'read', 'bot'],
  ['GET', /^\/waitlist(\/|$)/, 'read', 'waitlist'],
  // The reports are the clinic's numbers, revenue included, so they sit with the
  // money rather than with the bookings list.
  ['GET', /^\/reports(\/|$)/, 'read', 'money'],
  ['GET', /^\/clinic\/(hours|services|team|settings|integrations|history|support)(\/|$)/, 'read', 'settings'],
  ['GET', /^\/clinic\/revenue(\/|$)/, 'read', 'money'],
  ['POST', /^\/bookings\/[^/]+\/cancel$/, 'cancel', 'bookings'],
  ['POST', /^\/bookings\//, 'edit', 'bookings'],
  ['POST', /^\/inbox\/c\/[^/]+\/bookings\/[^/]+\/cancel$/, 'cancel', 'bookings'],
  ['POST', /^\/inbox\/c\//, 'edit', 'chats'],
  ['POST', /^\/waitlist\//, 'edit', 'waitlist'],
  ['POST', /^\/customers\//, 'edit', 'patients'],
  ['POST', /^\/clinic\/bookings/, 'edit', 'bookings'],
  ['POST', /^\/clinic\/(hours|services|team|hold-policy|settings|integrations|support)/, 'manage', 'settings'],
  ['POST', /^\/clinic\//, 'edit', 'bookings'],
  ['POST', /^\/notifications\/(read)$/, 'edit', 'chats'],
  ['POST', /^\/notifications\//, 'manage', 'settings'],
  ['POST', /^\/billing\//, 'manage', 'money'],
  ['POST', /^\/api\//, 'edit', 'chats'],
  ['POST', /^\/tickets\//, 'manage', 'settings'],
  ['POST', /^\/(bot|knowledge|personas|automations|campaigns|channels|settings|businesses|review|assistant|onboarding)\//, 'manage', 'settings'],
];

function policyFor(method, path) {
  const verb = String(method || 'GET').toUpperCase();
  if (verb === 'HEAD') return null;
  for (const [m, re, action, area] of RULES) {
    if (m !== verb) continue;
    if (re.test(path)) return { action, area };
  }
  return null;
}

// The page a denied person sees. It names the action, not the internals.
function deniedPage(action) {
  const what = { read: 'تشوف', edit: 'تعدّل', cancel: 'تلغي', manage: 'تغيّر إعدادات' }[action] || 'تسوي';
  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ما عندك صلاحية · Bot Studio</title><link rel="stylesheet" href="/assets/style.css"></head>
<body class="auth-body"><main class="auth-card">
  <h1 class="auth-title">ما عندك صلاحية</h1>
  <p class="auth-sub">حسابك ما يسمح لك ${what} هذا الشيء. لو تحتاجه في شغلك، كلّم مالك العيادة يغيّر صلاحيتك.</p>
  <p><a class="btn" href="/inbox">رجوع للمحادثات</a></p>
</main></body></html>`;
}

function install(app) {
  app.use((req, res, next) => {
    const policy = policyFor(req.method, req.path);
    if (!policy) return next();
    const staff = require('./staff');
    const scope = staff.effectiveScope(require('../store').getDb(), req);
    if (!scope) return next(); // the route's own requireStaff sends them to login
    if (can(scope, policy.action, policy.area)) return next();
    if (req.path.startsWith('/api/')) {
      return res.status(403).json({ ok: false, error: 'forbidden', action: policy.action, area: policy.area });
    }
    res.status(403).send(deniedPage(policy.action));
  });
}

module.exports = { ROLES, AREAS, MATRIX, LABELS, roleOf, can, forScope, policyFor, deniedPage, install, allowed };
