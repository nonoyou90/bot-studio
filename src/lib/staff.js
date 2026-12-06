'use strict';
// Who is looking at the inbox: the platform owner (sees every clinic) or a
// staff member (sees only their own clinic). One place decides the scope so
// no page can leak another clinic's conversations.

const { navLink, ICON } = require('../views/layout');
const { digits } = require('./crm');

function sessionScope(req) {
  const session = (req && req.session) || {};
  if (session.admin) return { isAdmin: true, businessId: null, name: 'مالك المنصة', staffName: null, staffId: null, isOwner: true };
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
    };
  }
  return null;
}

// What the notification rules need to know about the person reading.
function viewerOf(scope) {
  if (!scope) return null;
  return { staffId: scope.staffId == null ? null : Number(scope.staffId), isAdmin: Boolean(scope.isAdmin), isOwner: Boolean(scope.isOwner) };
}

function requireStaff(req, res, next) {
  if (sessionScope(req)) return next();
  res.redirect('/inbox/login');
}

// The owner may narrow the view to one clinic; staff cannot move at all.
function effectiveScope(db, req) {
  const scope = sessionScope(req);
  if (!scope) return null;
  const requested = req.query && req.query.clinic ? Number(req.query.clinic) : null;
  const businessId = scope.isAdmin && requested ? requested : scope.businessId;
  const business = businessId
    ? db.prepare('SELECT id, name, slug, serial FROM businesses WHERE id = ?').get(businessId) || null
    : null;
  return Object.assign({}, scope, {
    businessId,
    business,
    clinics: scope.isAdmin ? db.prepare('SELECT id, name, slug FROM businesses ORDER BY id').all() : [],
  });
}

function staffNav(scope, active) {
  // The owner can be looking at one clinic; keep that clinic across pages.
  const cq = scope && scope.isAdmin && scope.businessId ? '?clinic=' + scope.businessId : '';
  const items = [
    navLink('/inbox', 'المحادثات', active === 'inbox', ICON.chat),
    navLink('/notifications' + cq, 'الإشعارات', active === 'notifications', ICON.bell),
    navLink('/waitlist' + cq, 'قائمة الانتظار', active === 'waitlist', ICON.bolt),
    navLink('/customers', 'المرضى', active === 'customers', ICON.grid),
    navLink('/bot' + cq, 'محرر البوت', active === 'bot', ICON.bot),
    navLink('/knowledge' + cq, 'قواعد المعرفة', active === 'knowledge', ICON.book),
    navLink('/personas' + cq, 'الشخصيات', active === 'personas', ICON.spark),
    navLink('/channels' + cq, 'القنوات', active === 'channels', ICON.plug),
    navLink('/automations' + cq, 'الأتمتة', active === 'automations', ICON.bolt),
    navLink('/campaigns' + cq, 'الحملات', active === 'campaigns', ICON.mail),
    navLink('/billing' + cq, 'الاشتراك', active === 'billing', ICON.card),
    navLink('/reports' + cq, 'التقارير', active === 'reports', ICON.chart),
    navLink('/assistant' + cq, 'المساعد', active === 'assistant', ICON.spark),
  ];
  if (scope && scope.isAdmin) items.push(navLink('/admin', 'لوحة المالك', false, ICON.panel));
  if (scope && scope.business) items.push(navLink('/chat?b=' + encodeURIComponent(scope.business.slug), 'تجربة البوت', false, ICON.chat));
  return items.join('');
}

function loginStaff(db, serial, phone) {
  const value = String(serial || '').trim().toUpperCase();
  if (!value) return { ok: false, error: 'اكتب الرقم التسلسلي.' };
  const biz = db.prepare('SELECT * FROM businesses WHERE UPPER(serial) = ?').get(value);
  if (!biz) return { ok: false, error: 'ما فيه عيادة بهذا الرقم التسلسلي.' };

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
  const owner = contact ? String(contact.role || '') === 'owner' || digits(contact.phone) === digits(biz.whatsapp) || digits(contact.phone) === digits(biz.phone) : false;
  return {
    ok: true,
    business: biz,
    staffName: contact ? contact.name : 'فريق ' + biz.name,
    staffId: contact ? contact.id : null,
    isOwner: Boolean(owner),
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

function agoLabel(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const stamp = Date.parse(text.replace(' ', 'T') + (text.includes('Z') ? '' : 'Z'));
  if (!stamp) return '';
  const minutes = Math.round((Date.now() - stamp) / 60000);
  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `قبل ${minutes} دقيقة`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `قبل ${hours} ساعة`;
  const days = Math.round(hours / 24);
  return `قبل ${days} يوم`;
}

module.exports = { sessionScope, viewerOf, requireStaff, effectiveScope, sessionInScope, staffNav, loginStaff, agoLabel };
