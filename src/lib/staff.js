'use strict';
// Who is looking at the inbox: the platform owner (sees every clinic) or a
// staff member (sees only their own clinic). One place decides the scope so
// no page can leak another clinic's conversations.

const { navLink, ICON } = require('../views/layout');
const { digits } = require('./crm');
const permissions = require('./permissions');
const branchesLib = require('./branches');

function sessionScope(req) {
  const session = (req && req.session) || {};
  if (session.admin) return { isAdmin: true, businessId: null, name: 'مالك المنصة', staffName: null, staffId: null, isOwner: true, role: 'owner' };
  if (session.staffBusinessId) {
    return {
      isAdmin: false,
      businessId: session.staffBusinessId,
      name: session.staffName || 'فريق الاستقبال',
      staffName: session.staffName || 'فريق الاستقبال',
      // Who exactly is looking: notifications are addressed to a person, not
      // to the clinic, so the session has to know which staff row it is.
      staffId: session.staffId == null ? null : Number(session.staffId),
      isOwner: Boolean(session.staffOwner),
      // The real level: owner, reception, or staff. A session from before this
      // existed falls back to what it knew: the owner, or a staff member.
      role: permissions.ROLES.includes(String(session.staffRole || ''))
        ? String(session.staffRole)
        : (session.staffOwner ? 'owner' : 'staff'),
    };
  }
  return null;
}

// What the notification rules need to know about the person reading.
function viewerOf(scope) {
  if (!scope) return null;
  return { staffId: scope.staffId == null ? null : Number(scope.staffId), isAdmin: Boolean(scope.isAdmin), isOwner: Boolean(scope.isOwner) };
}

// What a clinic can still reach when its subscription is over: its own data,
// and the page that tells it how to come back. Everything else gets the clear
// screen below instead of a broken app.
const OPEN_WHEN_STOPPED = [/\/export\.csv$/, /^\/billing/, /^\/inbox\/logout$/, /^\/inbox\/login$/];

function subscriptionStop(req) {
  const scope = sessionScope(req);
  if (!scope || scope.isAdmin || !scope.businessId) return null;
  const path = String(req.originalUrl || '').split('?')[0];
  if (OPEN_WHEN_STOPPED.some((re) => re.test(path))) return null;
  const plans = require('./plans');
  const { getDb } = require('../store');
  const state = plans.state(getDb(), scope.businessId);
  return state.status === 'expired' || state.status === 'suspended' ? state : null;
}

function stoppedPage(state, req) {
  const { shell, card } = require('../views/layout');
  const scope = sessionScope(req);
  const suspended = state.status === 'suspended';
  return shell({
    title: suspended ? 'الاشتراك موقوف' : 'انتهى الاشتراك',
    subtitle: '',
    active: 'billing',
    nav: staffNav(scope, 'billing'),
    userName: scope ? scope.staffName : '',
    body: card({
      title: suspended ? 'الاشتراك موقوف' : 'انتهت فترة الاشتراك',
      desc: suspended
        ? 'الردود والرسائل موقوفة على العيادة. البيانات كلها محفوظة، وما ضاع منها شي.'
        : 'انتهت فترة التجربة أو الاشتراك، فوقفت الردود والرسائل. البيانات كلها محفوظة، وما ضاع منها شي.',
      body: `<ul>
          <li>تقدر تنزّل كل بيانات العيادة من <a href="/import">صفحة الاستيراد والتصدير</a> في أي وقت.</li>
          <li>المواعيد والمرضى والخدمات محفوظة زي ما هي، وترجع زي ما كانت أول ما يتجدد الاشتراك.</li>
          <li>للتجديد أو السؤال عن الأسعار: تواصل معنا على واتساب المنصة.</li>
        </ul>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <a class="btn btn-sm" href="/import/export.csv">نزّل بيانات العيادة</a>
          <a class="btn btn-sm btn-ghost" href="/billing">صفحة الاشتراك</a>
        </div>`,
    }),
  });
}

function requireStaff(req, res, next) {
  const scope = sessionScope(req);
  if (!scope) return res.redirect('/inbox/login');
  // A clinic told to move off the serial-and-phone door gets nothing until it
  // sets a password. The screen that sets it sits before this gate.
  if (scope.businessId) {
    const db = require('../store').getDb();
    // "Sign out everywhere": a session carries the epoch it was opened with, and
    // a mismatch means this session was ended from another device.
    if (scope.staffId) {
      const person = db.prepare('SELECT session_epoch FROM staff_contacts WHERE id = ?').get(scope.staffId);
      if (person && Number(person.session_epoch || 0) !== Number(req.session.staffEpoch || 0)) {
        req.session.destroy(() => {});
        return res.redirect('/inbox/login?err=' + encodeURIComponent('الجلسة دي اتقفلت. ادخل تاني بكلمة السر.'));
      }
    }
    const row = db.prepare('SELECT password_required FROM businesses WHERE id = ?').get(scope.businessId);
    if (row && row.password_required && !clinicHasPassword(db, scope.businessId)) {
      return res.redirect('/inbox/set-password?serial=' + encodeURIComponent((db.prepare('SELECT serial FROM businesses WHERE id = ?').get(scope.businessId) || {}).serial || ''));
    }
  }
  const stop = subscriptionStop(req);
  if (stop) return res.send(stoppedPage(stop, req));
  next();
}

// The owner may narrow the view to one clinic; staff cannot move at all.
function effectiveScope(db, req) {
  const scope = sessionScope(req);
  if (!scope) return null;
  const requested = req.query && req.query.clinic ? Number(req.query.clinic) : null;
  const branches = scope.businessId ? branchesLib.list(db, scope.businessId) : [];
  const ownBranch = requested && branches.some((b) => b.id === requested) ? requested : null;
  const businessId = scope.isAdmin && requested ? requested : (ownBranch || scope.businessId);
  const business = businessId
    ? db.prepare('SELECT id, name, slug, serial FROM businesses WHERE id = ?').get(businessId) || null
    : null;
  return Object.assign({}, scope, {
    role: permissions.roleOf(scope),
    can: (action, area) => permissions.can(scope, action, area),
    businessId,
    business,
    clinics: scope.isAdmin ? db.prepare('SELECT id, name, slug FROM businesses ORDER BY id').all() : [],
    branches,
  });
}

function staffNav(scope, active) {
  // The owner can be looking at one clinic; keep that clinic across pages.
  const cq = scope && scope.isAdmin && scope.businessId ? '?clinic=' + scope.businessId : '';
  const items = [
    { href: '/inbox', label: 'المحادثات', key: 'inbox', icon: ICON.chat, area: 'chats' },
    { href: '/notifications' + cq, label: 'الإشعارات', key: 'notifications', icon: ICON.bell, area: 'chats' },
    { href: '/waitlist' + cq, label: 'قائمة الانتظار', key: 'waitlist', icon: ICON.bolt, area: 'waitlist' },
    { href: '/customers', label: 'المرضى', key: 'customers', icon: ICON.grid, area: 'patients' },
    { href: '/bot' + cq, label: 'محرر البوت', key: 'bot', icon: ICON.bot, area: 'bot' },
    { href: '/knowledge' + cq, label: 'قواعد المعرفة', key: 'knowledge', icon: ICON.book, area: 'bot' },
    { href: '/personas' + cq, label: 'الشخصيات', key: 'personas', icon: ICON.spark, area: 'bot' },
    { href: '/channels' + cq, label: 'القنوات', key: 'channels', icon: ICON.plug, area: 'settings' },
    { href: '/automations' + cq, label: 'الأتمتة', key: 'automations', icon: ICON.bolt, area: 'settings' },
    { href: '/campaigns' + cq, label: 'الحملات', key: 'campaigns', icon: ICON.mail, area: 'settings' },
    { href: '/billing' + cq, label: 'الاشتراك', key: 'billing', icon: ICON.card, area: 'money' },
    { href: '/reports' + cq, label: 'التقارير', key: 'reports', icon: ICON.chart, area: 'bookings' },
    { href: '/assistant' + cq, label: 'المساعد', key: 'assistant', icon: ICON.spark, area: 'bot' },
    { href: '/app', label: 'التطبيق', key: 'app', icon: ICON.app, area: 'settings' },
    { href: '/api-keys', label: 'المفتاح البرمجي', key: 'apikeys', icon: ICON.plug, area: 'settings' },
  ];
  // A level only sees the doors it may walk through, so nobody opens a page to
  // be told no.
  const may = (area) => (scope && typeof scope.can === 'function' ? scope.can('read', area) : true);
  const links = items.filter((item) => may(item.area))
    .map((item) => navLink(item.href, item.label, active === item.key, item.icon));
  if (scope && scope.isAdmin) links.push(navLink('/admin', 'لوحة المالك', false, ICON.panel));
  if (scope && scope.business) links.push(navLink('/chat?b=' + encodeURIComponent(scope.business.slug), 'تجربة البوت', false, ICON.chat));
  return links.join('');
}

// A clinic that has a password signs in with it. The phone number is printed on
// every advert, so it identifies a person to call, not a person allowed in.
function clinicHasPassword(db, businessId) {
  return Boolean(db.prepare('SELECT 1 x FROM staff_contacts WHERE business_id = ? AND LENGTH(password_hash) > 0').get(businessId));
}

function loginWithPassword(db, serial, password) {
  const value = String(serial || '').trim().toUpperCase();
  if (!value) return { ok: false, error: 'اكتب الرقم التسلسلي.' };
  const biz = db.prepare('SELECT * FROM businesses WHERE UPPER(serial) = ?').get(value);
  if (!biz) return { ok: false, error: 'ما فيه عيادة بهذا الرقم التسلسلي.' };
  const given = String(password || '');
  if (!given) return { ok: false, error: 'اكتب كلمة السر.' };
  const rows = db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? AND password_hash IS NOT NULL').all(biz.id);
  if (!rows.length) return { ok: false, error: 'no_password' };
  const hit = rows.find((row) => require('./password').matches(row.password_hash, given));
  if (!hit) return { ok: false, error: 'كلمة السر غلط. جرّب تاني، أو صفّرها مع مالك المنصة.' };
  const declared = String(hit.role || '').trim();
  const owner = declared === 'owner';
  return {
    ok: true,
    business: biz,
    staffName: hit.name,
    staffId: hit.id,
    isOwner: owner,
    role: owner ? 'owner' : (permissions.ROLES.includes(declared) ? declared : 'staff'),
  };
}

// Setting or changing one person's password. The caller decides who is allowed
// to do it; this only writes the hash.
function setPassword(db, businessId, staffId, password) {
  const info = db.prepare("UPDATE staff_contacts SET password_hash = ?, password_set_at = datetime('now') WHERE id = ? AND business_id = ?")
    .run(require('./password').hash(password), staffId, businessId);
  return info.changes > 0;
}

function loginStaff(db, serial, phone) {
  const value = String(serial || '').trim().toUpperCase();
  if (!value) return { ok: false, error: 'اكتب الرقم التسلسلي.' };
  const biz = db.prepare('SELECT * FROM businesses WHERE UPPER(serial) = ?').get(value);
  if (!biz) return { ok: false, error: 'ما فيه عيادة بهذا الرقم التسلسلي.' };

  // Once a password exists the number stops being a key, even for the clinic's
  // own number. Otherwise the weak door would stay open beside the strong one.
  if (clinicHasPassword(db, biz.id)) return { ok: false, error: 'password_required' };

  const wanted = digits(phone);
  if (wanted.length < 7) return { ok: false, error: 'اكتب رقم الجوال.' };
  const allowed = [biz.phone, biz.whatsapp]
    .concat(db.prepare('SELECT phone FROM staff_contacts WHERE business_id = ?').all(biz.id).map((s) => s.phone));
  const match = allowed.some((value2) => {
    const have = digits(value2);
    return have && (have === wanted || have.slice(-9) === wanted.slice(-9));
  });
  if (!match) return { ok: false, error: 'الرقم هذا مو مسجل للعيادة. استخدم رقم العيادة أو رقم الاستقبال.' };

  // The phone identifies a person when it matches a staff contact; otherwise the
  // clinic's own number still gets in, as the clinic's shared login.
  const contact = db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? ORDER BY id').all(biz.id).find((row) => {
    const have = digits(row.phone);
    return have && (have === wanted || have.slice(-9) === wanted.slice(-9));
  });
  // The clinic's own number is the clinic's login, so whoever signs in with it is
  // the owner even when no staff row carries that number.
  const clinicNumber = [biz.phone, biz.whatsapp].some((value) => {
    const have = digits(value);
    return have && (have === wanted || have.slice(-9) === wanted.slice(-9));
  });
  const owner = clinicNumber || (contact ? String(contact.role || '') === 'owner' : false);
  // The clinic's own number, and any contact marked owner, is the owner. A
  // contact with a real level keeps it; anything else is the lowest level, staff.
  const declared = contact ? String(contact.role || '').trim() : '';
  const role = owner ? 'owner' : (permissions.ROLES.includes(declared) ? declared : 'staff');
  return {
    ok: true,
    business: biz,
    staffName: contact ? contact.name : 'فريق ' + biz.name,
    staffId: contact ? contact.id : null,
    isOwner: Boolean(owner),
    role,
  };
}

// One conversation, read only if it belongs to the clinic in scope. Every route
// that takes a conversation id in its URL goes through this, so a crafted id
// cannot reach another clinic's thread.
function sessionInScope(db, scope, sessionId) {
  if (!scope) return null;
  const id = String(sessionId || '').trim();
  if (!id) return null;
  const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
  if (!row) return null;
  if (scope.businessId && row.business_id !== scope.businessId) return null;
  return row;
}

function agoLabel(value, lang) {
  const text = String(value || '').trim();
  if (!text) return '';
  const stamp = Date.parse(text.replace(' ', 'T') + (text.includes('Z') ? '' : 'Z'));
  if (!stamp) return '';
  const minutes = Math.round((Date.now() - stamp) / 60000);
  const en = lang === 'en';
  if (minutes < 1) return en ? 'now' : 'الآن';
  if (minutes < 60) return en ? minutes + 'm ago' : `قبل ${minutes} دقيقة`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return en ? hours + 'h ago' : `قبل ${hours} ساعة`;
  const days = Math.round(hours / 24);
  return en ? days + 'd ago' : `قبل ${days} يوم`;
}

module.exports = { sessionScope, viewerOf, requireStaff, effectiveScope, sessionInScope, staffNav, loginStaff, loginWithPassword, setPassword, clinicHasPassword, agoLabel };
