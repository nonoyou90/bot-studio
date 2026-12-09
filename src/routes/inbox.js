'use strict';
// /inbox — the clinic's daily conversations: what needs a human, what is done,
// and every thread in between. Staff reply here as themselves; the answer lands
// in the patient's own chat thread.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, authShell, card, badge, field, input, select, table, flash, navLink, ICON, band, cols, panel, topTable, stamp } = require('../views/layout');
const crm = require('../lib/crm');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const booking = require('../lib/booking');
const waitlist = require('../lib/waitlist');
const notifications = require('../lib/notifications');
const security = require('../lib/security');
const { inboundLine } = require('../views/inbound');
const avatar = require('../lib/avatar');
const i18n = require('../lib/i18n');
const mfa = require('../lib/mfa');
// What an action says when it comes back follows the language the person is
// reading, so a saved reply never answers in the other language.
const say = (req, text) => i18n.t(i18n.langOf(req), text);

const router = express.Router();

function loginPage(req) {
  return authShell({
    demo: true,
    title: 'دخول فريق العيادة',
    subtitle: 'المحادثات والمرضى — كل عيادة تشوف بياناتها بس',
    body: `${flash(req)}
    <form class="auth-form" method="post" action="/inbox/login">
      ${field('الرقم التسلسلي للعيادة', input('serial', req.query.serial || '', { placeholder: 'BS-100001', required: true }))}
      ${field('كلمة السر', input('password', '', { type: 'password', placeholder: '••••••••', autocomplete: 'current-password' }), 'لو لسه ما عندك كلمة سر، سيب الخانة فاضية واكتب رقم جوال العيادة تحت.')}
      ${field('رقم جوال العيادة أو الاستقبال (للدخول الأول)', input('phone', '', { placeholder: '0112345678' }))}
      <button class="btn" type="submit">دخول</button>
    </form>
    <p class="muted" style="margin-top:14px">أول مرة؟ <a href="/inbox/set-password">حدّد كلمة السر</a> بالرقم التسلسلي ورقم الجوال.</p>
    <p class="muted">مالك المنصة يدخل من <a href="/admin/login">لوحة المالك</a> ويشوف كل العيادات.</p>`,
    aside: {
      headline: 'استقبال عيادتك على الواتساب، بدون رسالة تضيع.',
      lead: 'المحادثات والحجوزات في مكان واحد، وفريقك يشوف اللي يحتاج تدخله بس.',
      version: 'دخول العيادة',
      quote: {
        text: 'كل عيادة بتشوف بياناتها بس، والدخول بقى بكلمة سر مع الرقم التسلسلي.',
      },
    },
  });
}

router.get('/login', (req, res) => res.send(loginPage(req)));

// A serial plus a phone number is guessable at volume, so the login is limited.
const loginLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 20 });

// The first password: the clinic proves the serial and its own number once, and
// the number stops being a key from that moment on.
function setPasswordPage(req) {
  return authShell({
    title: 'حدّد كلمة السر',
    subtitle: 'مرة واحدة: الرقم التسلسلي ورقم جوال العيادة، وبعدها الدخول بكلمة السر',
    body: `${flash(req)}
    <form class="auth-form" method="post" action="/inbox/set-password">
      ${field('الرقم التسلسلي للعيادة', input('serial', req.query.serial || '', { placeholder: 'BS-100001', required: true }))}
      ${field('رقم جوال العيادة أو الاستقبال', input('phone', '', { placeholder: '0112345678', required: true }))}
      ${field('كلمة السر الجديدة', input('password', '', { type: 'password', placeholder: '٨ حروف على الأقل', autocomplete: 'new-password', required: true }))}
      ${field('تأكيد كلمة السر', input('password2', '', { type: 'password', autocomplete: 'new-password', required: true }))}
      <button class="btn" type="submit">احفظ وادخل</button>
    </form>
    <p class="muted" style="margin-top:14px">رقم الجوال بيفضل للتواصل مع العيادة، وما بقاش مفتاح دخول بعد كده.</p>`,

    aside: {
      headline: 'كلمة سر واحدة تحمي بيانات مرضاك.',
      lead: 'رقم العيادة معروف من الإعلانات، فما ينفعش يكون هو المفتاح لوحده.',
      version: 'دخول العيادة',
    },
  });
}

router.get('/set-password', (req, res) => res.send(setPasswordPage(req)));

const setPasswordLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 10 });

router.post('/set-password', setPasswordLimit, (req, res) => {
  const db = getDb();
  const serial = String(req.body.serial || '').trim().toUpperCase();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const again = String(req.body.password2 || '');
  const back = '/inbox/set-password?serial=' + encodeURIComponent(serial);
  const fail = (message) => res.redirect(back + '&err=' + encodeURIComponent(message));

  const proven = staff.loginStaff(db, serial, phone);
  if (!proven.ok) {
    return fail(proven.error === 'password_required'
      ? 'هذه العيادة عندها كلمة سر بالفعل. ادخل بيها، أو صفّرها مع مالك المنصة.'
      : proven.error);
  }
  const weak = require('../lib/password').weak(password, { phone, serial });
  if (weak) return fail(weak);
  if (password !== again) return fail('كلمة السر والتأكيد ما اتطابقوش.');

  let staffId = proven.staffId;
  if (!staffId) {
    // The clinic signed in with its own number and has no contact row for it, so
    // the first password belongs to the owner contact this creates.
    staffId = db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, 'owner')")
      .run(proven.business.id, proven.staffName, phone).lastInsertRowid;
  }
  staff.setPassword(db, proven.business.id, staffId, password);
  // The clinic's own record of the change: who set a password, and when. The
  // password itself is never written anywhere.
  db.prepare('INSERT INTO channel_events (business_id, kind, detail) VALUES (?, ?, ?)')
    .run(proven.business.id, 'password_set', 'set the clinic password · ' + proven.staffName);

  req.session.staffBusinessId = proven.business.id;
  req.session.staffName = proven.staffName;
  req.session.staffId = staffId;
  req.session.staffOwner = Boolean(proven.isOwner);
  req.session.staffRole = proven.role;
  res.redirect('/inbox?ok=' + encodeURIComponent(say(req, 'تم. الدخول بعد كده بكلمة السر مع الرقم التسلسلي.')));
});

// One door for "this person is now signed in", so the password path and the code
// path cannot drift apart.
function completeLogin(req, db, result) {
  req.session.staffBusinessId = result.business.id;
  req.session.staffName = result.staffName;
  req.session.staffId = result.staffId == null ? null : result.staffId;
  req.session.staffOwner = Boolean(result.isOwner);
  req.session.staffRole = result.role;
  req.session.staffEpoch = Number((db.prepare('SELECT session_epoch FROM staff_contacts WHERE id = ?').get(result.staffId) || {}).session_epoch || 0);
  delete req.session.mfaPending;
}

router.post('/login', loginLimit, (req, res) => {
  const db = getDb();
  const given = String(req.body.password || '');
  if (given) {
    const result = staff.loginWithPassword(db, req.body.serial, given);
    if (!result.ok) {
      if (result.error === 'no_password') {
        return res.redirect('/inbox/set-password?serial=' + encodeURIComponent(req.body.serial || ''));
      }
      return res.redirect('/inbox/login?err=' + encodeURIComponent(result.error) + '&serial=' + encodeURIComponent(req.body.serial || ''));
    }
    // The password was right. If this account carries a second step, the password
    // only gets you to the question, never into the console.
    if (result.staffId && mfa.status(db, result.staffId).enrolled) {
      req.session.mfaPending = {
        businessId: result.business.id,
        staffId: result.staffId,
        staffName: result.staffName,
        isOwner: Boolean(result.isOwner),
        role: result.role,
      };
      return res.redirect('/inbox/mfa');
    }
    completeLogin(req, db, result);
    return res.redirect('/inbox');
  }
  const result = staff.loginStaff(db, req.body.serial, req.body.phone);
  if (!result.ok) {
    const message = result.error === 'password_required'
      ? 'العيادة بقت بتدخل بكلمة سر. اكتب الرقم التسلسلي وكلمة السر، أو حدّدها من «حدّد كلمة السر».'
      : result.error;
    return res.redirect('/inbox/login?err=' + encodeURIComponent(message) + '&serial=' + encodeURIComponent(req.body.serial || ''));
  }
  completeLogin(req, db, result);
  res.redirect('/inbox');
});

// The second step. One field for the code, and under it one quiet line for the
// person whose phone is gone: a bad day should not also be a hunt.
function mfaPage(req) {
  const recovery = String(req.query.recovery || '') === '1';
  return authShell({
    demo: true,
    title: 'خطوة ثانية',
    subtitle: 'كود من تطبيق المصادقة على جوالك',
    body: `${flash(req)}
    <form class="auth-form" method="post" action="/inbox/mfa">
      ${field('الكود المكوّن من ٦ أرقام', input('code', '', { placeholder: '123456', autocomplete: 'one-time-code', inputmode: 'numeric', required: true, autofocus: true }))}
      ${recovery ? field('كود استرجاع', input('recovery', '', { placeholder: 'ABCDE-12345' }), 'كل كود استرجاع ينفع مرة وحدة بس، وبعدها ينشال.') : ''}
      <button class="btn" type="submit">دخول</button>
    </form>
    ${recovery
      ? `<p class="muted" style="margin-top:14px"><a href="/inbox/mfa">رجوع للكود العادي</a></p>`
      : `<p class="muted" style="margin-top:14px">الجوال مو معاك أو التطبيق ما يفتح؟ <a href="/inbox/mfa?recovery=1">استخدم كود استرجاع</a>.</p>`}`,
    aside: {
      headline: 'خطوة ثانية، وبعدها تدخل.',
      lead: 'كلمة السر صح. باقي كود من تطبيق المصادقة على جوالك.',
      version: 'دخول العيادة',
      quote: {
        text: 'لو الجوال ضاع، كود الاسترجاع اللي حفظته يوم التفعيل هو طريقك.',
      },
    },
  });
}

router.get('/mfa', (req, res) => {
  if (!req.session || !req.session.mfaPending) return res.redirect('/inbox/login');
  res.send(mfaPage(req));
});

const codeLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 10 });
router.post('/mfa', codeLimit, (req, res) => {
  const db = getDb();
  const pending = req.session && req.session.mfaPending;
  if (!pending) return res.redirect('/inbox/login');
  const given = String(req.body.code || '').trim() || String(req.body.recovery || '').trim();
  if (!given) return res.redirect('/inbox/mfa?err=' + encodeURIComponent(say(req, 'اكتب الكود أول.')));
  const check = mfa.verify(db, pending.staffId, given);
  if (!check.ok) {
    return res.redirect('/inbox/mfa?err=' + encodeURIComponent(say(req, 'الكود ما طابق. جرّب الكود اللي يظهر الحين في التطبيق.')));
  }
  const row = db.prepare('SELECT id, business_id FROM staff_contacts WHERE id = ?').get(pending.staffId);
  const business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row ? row.business_id : pending.businessId);
  if (!business) return res.redirect('/inbox/login');
  completeLogin(req, db, {
    business, staffName: pending.staffName, staffId: pending.staffId,
    isOwner: pending.isOwner, role: pending.role,
  });
  const note = check.kind === 'recovery'
    ? say(req, 'دخلت بكود استرجاع. بقى لك ' + check.recoveryLeft + ' كود. ولّد أكواد جديدة من إعدادات العيادة.')
    : '';
  return res.redirect('/inbox' + (note ? '?ok=' + encodeURIComponent(note) : ''));
});

// Ends every other session of this person, on every device. Their own session
// ends too: a sign-out that leaves one door open is not a sign-out.
router.post('/logout-everywhere', (req, res) => {
  const db = getDb();
  const scope = staff.sessionScope(req);
  if (!scope) return res.redirect('/inbox/login');
  if (scope.staffId) {
    db.prepare('UPDATE staff_contacts SET session_epoch = session_epoch + 1 WHERE id = ?').run(scope.staffId);
  } else if (scope.businessId) {
    db.prepare('UPDATE staff_contacts SET session_epoch = session_epoch + 1 WHERE business_id = ?').run(scope.businessId);
  }
  if (scope.businessId) {
    db.prepare('INSERT INTO channel_events (business_id, kind, detail) VALUES (?, ?, ?)')
      .run(scope.businessId, 'sessions_closed', 'signed out of every device · ' + (scope.name || ''));
  }
  req.session.destroy(() => {});
  res.redirect('/inbox/login?ok=' + encodeURIComponent(say(req, 'قفلنا كل الجلسات. ادخل تاني بكلمة السر.')));
});

router.post('/logout', (req, res) => {
  delete req.session.staffBusinessId;
  delete req.session.staffName;
  delete req.session.staffId;
  delete req.session.staffOwner;
  delete req.session.staffRole;
  res.redirect('/inbox/login');
});

router.use(staff.requireStaff);

/* ---------------- the list ---------------- */

function tabLink(scope, key, label, count, active, query) {
  const params = new URLSearchParams();
  params.set('tab', key);
  if (query.q) params.set('q', query.q);
  if (query.doctorId) params.set('doctor', query.doctorId);
  if (query.serviceId) params.set('service', query.serviceId);
  if (query.clinic) params.set('clinic', query.clinic);
  return `<a class="inbox-tab${active === key ? ' is-active' : ''}" href="/inbox?${params.toString()}">
    <span>${e(label)}</span><span class="count">${count}</span></a>`;
}

function channelBadge(channel) {
  const map = { chat: ['تجربة الموقع', 'badge-muted'], whatsapp: ['واتساب', 'badge-ok'] };
  const item = map[channel] || ['محادثة', 'badge-muted'];
  return badge(item[0], item[1] === 'badge-ok' ? 'ok' : 'muted');
}

router.get('/', (req, res) => {
  const lang = i18n.langOf(req);
  const L = (text) => i18n.t(lang, text);
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  // The list opens where the work is: the waiting queue when someone is waiting,
  // and the whole list when nobody is. Opening on an empty tab hides a full
  // inbox behind a click.
  const asked = ['needs', 'done', 'all'].includes(String(req.query.tab)) ? String(req.query.tab) : null;
  const waiting = (scope.businessId
    ? db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE status = ? AND business_id = ?').get('needs', scope.businessId)
    : db.prepare('SELECT COUNT(*) c FROM chat_sessions WHERE status = ?').get('needs')).c;
  const tab = asked || (waiting ? 'needs' : 'all');
  const q = String(req.query.q || '').trim();
  const doctorId = req.query.doctor ? Number(req.query.doctor) : null;
  const serviceId = req.query.service ? Number(req.query.service) : null;
  const channel = ['whatsapp', 'chat'].includes(String(req.query.channel)) ? String(req.query.channel) : '';

  const { rows, counts } = crm.listConversations(db, {
    businessId: scope.businessId, tab, q, doctorId, serviceId, channel,
  });

  const doctors = scope.businessId
    ? db.prepare('SELECT id, name FROM doctors WHERE business_id = ? ORDER BY name').all(scope.businessId)
    : [];
  const services = scope.businessId
    ? db.prepare('SELECT id, name FROM services WHERE business_id = ? ORDER BY sort, id').all(scope.businessId)
    : [];

  // One row per conversation: who, what they last said, when, and the one state
  // that matters. Everything else lives in the thread.
  const shown = String(req.query.all) === '1' ? rows : rows.slice(0, 9);
  const rowList = shown.map((row) => {
    const who = row.customer_name || row.customer_phone || L('زائر');
    // The preview is one clean line: the first line of the last message that is
    // not a link, a phone number, or the clinic's own signature, so a booking
    // confirmation does not turn the list into machine output.
    const clinicName = String(row.clinic_name || '');
    const lines = String(row.last_body || '').split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !/https?:\/\/|tel:|wa\.me|واتساب:|اتصال:/.test(line))
      .filter((line) => !clinicName || line.indexOf(clinicName) === -1);
    const last = (lines[0] || '').replace(/\s+/g, ' ').slice(0, 90);
    // A session with no text still has to say what it is, or the row reads as a
    // failed render instead of a conversation nobody has started yet.
    const preview = last || L(row.last_at ? 'محادثة بدون نص' : 'ما وصلت رسالة بعد');
    // The row is the patient: their line needs no label. Only our own last
    // message says who spoke, so the list never reads as if they said it.
    const speaker = row.last_role === 'staff' ? '<span class="conv-who">' + e(L('الاستقبال')) + '</span>'
      : row.last_role === 'bot' || row.last_role === 'assistant' ? '<span class="conv-who">' + e(L('البوت')) + '</span>' : '';
    const av = avatar.html(avatar.actor('user', { name: who, phone: row.customer_phone || '' }));
    // The tab already says they need you, so the row does not repeat it: only a
    // state the tab does not carry gets a chip.
    const state = row.open_handoff_id
      ? '<span class="conv-state is-handoff">' + e(L('تحويل')) + '</span>'
      : row.needs && tab !== 'needs' ? '<span class="conv-state is-needs">يحتاج تدخلك</span>' : '';
    const waiting = row.last_role === 'user' && tab !== 'needs';
    const clinic = scope.isAdmin ? `<span class="conv-clinic">${e(row.clinic_name)}</span>` : '';
    return `<a class="conv${waiting ? ' is-waiting' : ''}" href="/inbox/c/${e(row.session_id)}">
      ${av}
      <span class="conv-main">
        <span class="conv-top"><span class="conv-name">${e(who)}</span><span class="conv-time">${e(staff.agoLabel(row.last_at, lang) || staff.agoLabel(row.created_at, lang))}</span></span>
        <span class="conv-prev">${clinic}${speaker}${e(preview)}</span>
      </span>
      ${state}
    </a>`;
  }).join('');

  const filters = `<form class="inbox-filters" method="get" action="/inbox">
    <input type="hidden" name="tab" value="${e(tab)}">
    ${scope.isAdmin && scope.clinics.length ? `<label class="field" style="min-width:190px"><span class="field-label">${e(L('العيادة'))}</span>
      <select class="input" name="clinic" onchange="this.form.submit()">
        <option value="">${e(L('كل العيادات'))}</option>
        ${scope.clinics.map((c) => `<option value="${c.id}"${scope.businessId === c.id ? ' selected' : ''}>${e(c.name)}</option>`).join('')}
      </select></label>` : ''}
    <label class="field" style="min-width:240px"><span class="field-label">${e(L('بحث بالاسم أو الجوال'))}</span>
      <input class="input" name="q" value="${e(q)}" placeholder="${e(L('اسم المريض أو 05xxxxxxxx'))}"></label>
    ${doctors.length ? `<label class="field"><span class="field-label">${e(L('الدكتور'))}</span>
      <select class="input" name="doctor" onchange="this.form.submit()">
        <option value="">${e(L('الكل'))}</option>
        ${doctors.map((d) => `<option value="${d.id}"${doctorId === d.id ? ' selected' : ''}>${e(d.name)}</option>`).join('')}
      </select></label>` : ''}
    ${services.length ? `<label class="field"><span class="field-label">${e(L('الخدمة'))}</span>
      <select class="input" name="service" onchange="this.form.submit()">
        <option value="">${e(L('الكل'))}</option>
        ${services.map((s2) => `<option value="${s2.id}"${serviceId === s2.id ? ' selected' : ''}>${e(s2.name)}</option>`).join('')}
      </select></label>` : ''}
    <label class="field"><span class="field-label">${e(L('القناة'))}</span>
      <select class="input" name="channel" onchange="this.form.submit()">
        <option value="">${e(L('كل القنوات'))}</option>
        <option value="whatsapp"${channel === 'whatsapp' ? ' selected' : ''}>واتساب</option>
        <option value="chat"${channel === 'chat' ? ' selected' : ''}>محادثة الموقع</option>
      </select></label>
    <button class="btn btn-sm" type="submit">${e(L('تطبيق'))}</button>
    ${q || doctorId || serviceId || channel ? '<a class="btn btn-sm btn-ghost" href="/inbox?tab=' + e(tab) + '">' + e(L('مسح')) + '</a>' : ''}
  </form>`;

  const tabHref = (key) => {
    const params = new URLSearchParams();
    params.set('tab', key);
    if (q) params.set('q', q);
    if (doctorId) params.set('doctor', doctorId);
    if (serviceId) params.set('service', serviceId);
    if (channel) params.set('channel', channel);
    if (scope.isAdmin && req.query.clinic) params.set('clinic', req.query.clinic);
    return '/inbox?' + params.toString();
  };
  const showAll = String(req.query.all) === '1';
  const openHandoffs = rows.filter((row) => row.open_handoff_id).length;
  const headers = [L('المريض'), L('آخر رسالة')].concat(scope.isAdmin ? ['العيادة'] : []).concat(['القناة', 'الحالة', '']);
  const filterBits = [];
  if (q) filterBits.push(L('بحث') + ': ' + q);
  if (channel) filterBits.push(channel === 'whatsapp' ? L('واتساب') : L('محادثة الموقع'));
  if (doctorId) filterBits.push(L('دكتور محدد'));
  if (serviceId) filterBits.push(L('خدمة محددة'));
  const filterSummary = filterBits.length ? filterBits.join(' · ') : L('ما فيه فلتر — تعرض الكل');
  const showAllHref = '/inbox?' + new URLSearchParams(Object.assign({ tab, all: '1' },
    q ? { q } : {}, channel ? { channel } : {}, doctorId ? { doctor: String(doctorId) } : {},
    serviceId ? { service: String(serviceId) } : {}, scope.isAdmin && req.query.clinic ? { clinic: String(req.query.clinic) } : {})).toString();

  const tabItems = [
    { key: 'needs', label: L('يحتاج تدخلك'), count: counts.needs },
    { key: 'done', label: L('تم'), count: counts.done },
    { key: 'all', label: L('الكل'), count: counts.all },
  ].map((item) => ({ label: item.label, count: item.count, active: item.key === tab, href: tabHref(item.key) }));

  res.send(shell({
    lang,
    title: L('المحادثات'),
    subtitle: scope.business ? scope.business.name : (scope.isAdmin ? L('كل العيادات') : ''),
    active: 'inbox',
    nav: staff.staffNav(scope, 'inbox'),
    userName: scope.name,
    railClinic: scope.business && scope.business.name ? { name: scope.business.name } : null,
    actions: `<form method="post" action="/inbox/logout-everywhere"><button class="btn btn-sm btn-ghost" type="submit">${e(L('اخرج من كل الأجهزة'))}</button></form>`,
    tabs: tabItems,
    body: `${flash(req)}
    ${inboundLine(db, scope.businessId, scope.business ? scope.business.timezone : null, lang)}
    ${filterBits.length || String(req.query.filters) === '1'
      ? panel({
        key: 'filters',
        title: L('فلترة'),
        summary: filterSummary,
        body: filters,
      })
      : `<div class="conv-filterline"><a href="/inbox?tab=${e(tab)}&filters=1">${e(L('فلترة وبحث'))}</a></div>`}
    ${card({
      title: L('المحادثات'),
      desc: '',
      className: 'fill',
      body: `<div class="conv-list">${rowList || `<div class="empty"><b>${e(L('ما فيه محادثات في هذا التاب'))}</b><p>${e(L('جرّب تاب ثاني، أو امسح الفلاتر فوق.'))}</p></div>`}</div>`
        + (!showAll && rows.length > 9 ? `<a class="conv-more" href="${showAllHref}">${e(L('عرض كل المحادثات'))} (${rows.length})</a>` : ''),
    })}`,
  }));
});

/* ---------------- one conversation ---------------- */

// The avatar opens a run and comes back when the sender changes; the rule
// lives in src/lib/avatar.js. The bubble keeps its own speaker label, so the
// avatar is the face only and never repeats the name.
function bubbleFor(message, avatarHtml, lang) {
  const role = message.role === 'user' ? 'user' : message.role === 'staff' ? 'staff' : message.role === 'system' ? 'system' : 'bot';
  if (role === 'system') return `<div class="msg-system sysline">${e(message.body)}</div>`;
  const who = role === 'user' ? i18n.t(lang, 'المريض') : role === 'staff' ? i18n.t(lang, 'الاستقبال') : i18n.t(lang, 'البوت');
  const cls = role === 'user' ? 'msg-user' : role === 'staff' ? 'msg-staff' : 'msg-bot';
  return `<div class="msg ${cls}">${avatarHtml || ''}<span class="msg-who">${e(who)}</span>${e(message.body)}<span class="msg-time">${e(staff.agoLabel(message.created_at, lang))}${deliveryNote(message, lang)}</span></div>`;
}

// What actually happened to a message that had to leave the platform. The web
// chat says nothing, because nothing was ever supposed to go anywhere.
const DELIVERY = {
  pending: { label: 'قيد الإرسال', tone: 'gold' },
  sent: { label: 'انرسلت', tone: 'ok' },
  delivered: { label: 'وصلت', tone: 'ok' },
  read: { label: 'انقرأت', tone: 'ok' },
  failed: { label: 'ما انرسلت', tone: 'danger' },
};

function deliveryNote(message, lang) {
  if (message.channel !== 'whatsapp') return '';
  const info = DELIVERY[message.status];
  if (!info) return '';
  const why = message.status === 'failed' && message.error_code ? (lang === 'en' ? ' · error ' : ' · خطأ ') + message.error_code : '';
  const title = message.error_text ? ` title="${e(message.error_text)}"` : '';
  return `<span class="msg-state is-${info.tone}"${title}>${e(i18n.t(lang, info.label))}${e(why)}</span>`;
}

router.get('/c/:id', (req, res) => {
  const threadLang = i18n.langOf(req);
  const T = (text) => i18n.t(threadLang, text);
  // The clinic's own words — a service, a doctor, a patient — read as typed.
  const D = (text) => (threadLang === 'en' ? i18n.isolateArabic(String(text == null ? '' : text)) : String(text == null ? '' : text));
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const data = crm.getConversation(db, req.params.id, scope.businessId);
  // A thread folded into the patient's own conversation points there instead of
  // showing a second, emptier copy of the same patient.
  if (data && data.session.status === 'merged') {
    let into = '';
    try { into = String(JSON.parse(data.session.state || '{}').mergedInto || ''); } catch (err) { into = ''; }
    if (into) return res.redirect('/inbox/c/' + into);
  }
  if (!data) {
    return res.status(404).send(shell({
    lang: i18n.langOf(req),
      title: 'المحادثة غير موجودة',
      subtitle: 'أو إنها لعيادة ثانية',
      active: 'inbox',
      nav: staff.staffNav(scope, 'inbox'),
      userName: scope.name,
    railClinic: scope.business && scope.business.name ? { name: scope.business.name } : null,
      body: `<div class="notice notice-warn"><strong>ما نقدر نفتح هذي المحادثة.</strong>
        <p>إما إنها محذوفة، أو إنها لعيادة ثانية — كل عيادة تشوف محادثاتها بس.</p></div>
        <p><a class="btn" href="/inbox">رجوع للمحادثات</a></p>`,
    }));
  }

  const openHandoff = data.handoffs.find((h) => h.status === 'open') || null;
  const latestHandoff = data.handoffs[0] || null;
  const handoffCard = latestHandoff ? `<section class="handoff-card handoff-bar">
      <div class="handoff-head">
        <strong>ملخص التحويل</strong>
        ${openHandoff ? badge('مفتوح', 'warn') : badge('مقفول', 'muted')}
        <span class="muted">${e(staff.agoLabel(latestHandoff.created_at))}${latestHandoff.handled_by ? ' · آخره ' + e(latestHandoff.handled_by) : ''}</span>
      </div>
      ${latestHandoff.reason ? `<p class="handoff-reason"><strong>${e(T('سبب التحويل:'))}</strong> ${e(D(latestHandoff.reason))}</p>` : ''}
      <form method="post" action="/inbox/c/${e(data.session.id)}/handoff" class="form-grid handoff-form">
        ${field(T('الخدمة المطلوبة'), input('service_name', latestHandoff.service_name || '', { placeholder: T('تنظيف الأسنان') }))}
        ${field(T('الأوقات اللي اقترحها البوت'), input('suggested_times', latestHandoff.suggested_times || '', { placeholder: T('9:00 ص · 10:30 ص') }))}
        ${field(T('اللي اختاره المريض'), input('patient_choice', latestHandoff.patient_choice || '', { placeholder: T('الأحد — 10:30 ص') }))}
        ${field(T('اللي باقي نتابعه'), input('followup', latestHandoff.followup || '', { placeholder: T('يبي تأكيد على الواتساب قبل الموعد') }))}
        <div class="btn-row"><button class="btn btn-sm" type="submit">${e(T('حفظ الملخص'))}</button></div>
      </form>
      ${latestHandoff.question ? `<p class="handoff-quote">«${e(latestHandoff.question)}»</p>` : ''}
      ${data.contacts.length ? `<p class="muted">${data.contacts.map((c) => `${e(D(c.name))}: <a href="https://wa.me/${crm.digits(c.phone)}" target="_blank" rel="noopener">${e(T('واتساب'))}</a> · <a href="tel:${crm.digits(c.phone)}">${e(T('اتصال'))}</a>`).join(' · ')}</p>` : ''}
    </section>` : '';

  // Who is behind each bubble. A patient is keyed by phone, a staff member by
  // name plus their picture when one is on file, and the bot never gets a person.
  const staffRows = new Map();
  db.prepare('SELECT id, name, photo FROM staff_contacts WHERE business_id = ?').all(data.session.business_id)
    .forEach((row) => { if (row && row.name) staffRows.set(row.name, row); });
  const patientGender = data.customer ? data.customer.gender : null;
  const threadAvatars = avatar.threadAvatars(data.messages, (message) => {
    if (message.role === 'staff') {
      const name = message.author || scope.staffName || scope.name || '';
      const row = staffRows.get(name) || null;
      // The staff id decides the face, so one receptionist keeps one face even
      // if she is typed differently in the label.
      return { name, staffId: row ? row.id : name, photo: row ? row.photo : '' };
    }
    if (message.role === 'user') {
      return { name: data.session.customer_name || '', phone: data.session.customer_phone || '', gender: patientGender };
    }
    return {};
  });
  // "1 message" and "2 messages", so the English subtitle never reads like a machine.
  const msgWord = threadLang === 'en' ? (data.messages.length === 1 ? 'message' : 'messages') : i18n.arNoun(data.messages.length, 'message');
  const threadHtml = data.messages.map((message, i) => bubbleFor(message, threadAvatars[i], threadLang)).join('')
    || `<p class="muted">${e(T('ما فيه رسائل.'))}</p>`;

  const patientPhone = data.session.customer_phone || '';
  const upcoming = patientPhone ? booking.upcomingForPhone(db, data.session.business_id, patientPhone) : [];
  const bookingsCard = upcoming.length ? card({
    title: T('مواعيد المريض القادمة'),
    desc: T('لو ألغيت موعد، الموعد يروح تلقائيًا لقائمة الانتظار قبل ما يضيع.'),
    body: table([T('الخدمة'), T('الدكتور'), T('الموعد'), T('المزامنة'), ''], upcoming.slice(0, 5).map((row) => `<tr>
      <td>${e(D(row.service_name))}</td>
      <td>${e(D(row.doctor_name))}</td>
      <td class="mono">${e(row.start_at)}</td>
      <td>${row.calendar_state === 'synced' ? `<span class="chip ok" title="${e(T('التقويم محدّث'))}">${e(T('تقويم'))}</span>` : row.calendar_state === 'failed' ? `<span class="chip err" title="${e(String(row.calendar_error || '').slice(0, 160))}">${e(T('تقويم'))}</span>` : row.calendar_state === 'pending' ? `<span class="chip warn">${e(T('تقويم'))} …</span>` : ''}
        ${row.email_state === 'sent' ? `<span class="chip ok" title="${e(T('وصلت رسالة البريد'))}">${e(T('بريد'))}</span>` : row.email_state === 'failed' ? `<span class="chip err" title="${e(String(row.email_error || '').slice(0, 160))}">${e(T('بريد'))}</span>` : ''}</td>
      <td><form method="post" action="/inbox/c/${e(data.session.id)}/bookings/${row.id}/cancel"><button class="btn btn-sm btn-danger" type="submit">${e(T('إلغاء'))}</button></form></td>
    </tr>`)),
  }) : '';

  // Who owns this conversation, and whether it is muted: both decide whether a
  // notification is even created, so they sit on the conversation itself.
  const viewer = staff.viewerOf(scope);
  const convRow = db.prepare('SELECT assigned_staff_id FROM chat_sessions WHERE id = ?').get(data.session.id) || {};
  const assignee = convRow.assigned_staff_id ? notifications.staffRow(db, data.session.business_id, convRow.assigned_staff_id) : null;
  const muted = notifications.isMuted(db, data.session.business_id, data.session.id, viewer.staffId, new Date());
  const convTz = notifications.timezoneOf(db, data.session.business_id);
  const muteUntilLabel = muted.until_at
    ? (() => {
      const shown = stamp(muted.until_at, convTz);
      return shown.slice(0, 10) === notifications.local(new Date(), convTz).day ? shown.slice(11, 16) : shown.slice(0, 10) + ' ' + shown.slice(11, 16);
    })()
    : '';
  const convHref = '/inbox/c/' + data.session.id;
  const muteForm = (until, label) => `<form method="post" action="/notifications/mute">
      <input type="hidden" name="session_id" value="${e(String(data.session.id))}">
      <input type="hidden" name="back" value="${e(convHref)}">
      <input type="hidden" name="until" value="${until}">
      <button class="btn btn-sm btn-ghost" type="submit">${e(label)}</button>
    </form>`;
  const convFlags = `<div class="conv-flags">
    ${assignee ? `<span class="notif-flag is-soft">${e(T('مسندة إلى'))} ${e(assignee.name)}</span>` : ''}
    <form method="post" action="/notifications/assign">
      <input type="hidden" name="session_id" value="${e(String(data.session.id))}">
      <input type="hidden" name="back" value="${e(convHref)}">
      <button class="btn btn-sm btn-ghost" type="submit">${e(T('تعيين لي'))}</button>
    </form>
    ${muted.muted ? `<span class="notif-flag is-alert">${e(T('مكتومة'))}${muteUntilLabel ? ' ' + e(T('حتى')) + ' ' + e(muteUntilLabel) : ''}</span>` : ''}
    ${muted.muted ? muteForm('off', T('إلغاء الكتم')) : muteForm('hour', T('كتم ساعة'))}
    ${muteForm('tomorrow', T('كتم لبكرة'))}
  </div>`;

  const actions = `<div class="btn-row">
    ${data.customer ? `<a class="btn btn-sm btn-ghost" href="/customers/${data.customer.id}">${e(T('ملف المريض'))}</a>` : ''}
    ${patientPhone ? `<form method="post" action="/inbox/c/${e(data.session.id)}/waitlist"><button class="btn btn-sm btn-ghost" type="submit">${e(T('أضف لقائمة الانتظار'))}</button></form>` : ''}
    ${patientPhone ? `<a class="btn btn-sm btn-ghost" href="https://wa.me/${crm.digits(patientPhone)}" target="_blank" rel="noopener">${e(i18n.t(i18n.langOf(req), 'واتساب المريض'))}</a>` : ''}
    <a class="btn btn-sm btn-ghost" href="/inbox">${e(i18n.t(i18n.langOf(req), 'رجوع'))}</a>
  </div>`;

  res.send(shell({
    lang: threadLang,
    title: data.session.customer_name || patientPhone || T('محادثة'),
    subtitle: `${data.session.clinic_name} · ${data.needs ? T('يحتاج تدخلك') : data.failedCount ? data.failedCount + ' ' + T('رد ما انرسل') : T('تم')} · ${data.messages.length} ${msgWord}`,
    active: 'inbox',
    nav: staff.staffNav(scope, 'inbox'),
    userName: scope.name,
    railClinic: scope.business && scope.business.name ? { name: scope.business.name } : null,
    actions,
    body: `${flash(req)}
    ${convFlags}
    ${cols(
      `${card({
        title: T('المحادثة'),
        desc: '',
        body: `${data.failedCount ? `<div class="notice notice-warn"><strong>${data.failedCount} رد ما انرسل على واتساب.</strong>
          <p>الرسالة محفوظة في المحادثة، لكن Meta ما قبلها. السبب ورمزه تحت كل رسالة، من رد Meta نفسه.</p></div>` : ''}
          <div class="thread has-av">${threadHtml}</div>`,
      })}`,
      `${card({
      title: T('ردّك على المريض'),
      desc: T('الرد ينزل في نفس محادثة المريض على الموقع، ويتقفل طلب التحويل.'),
      body: `<form method="post" action="/inbox/c/${e(data.session.id)}/reply">
        <textarea class="input" name="text" rows="3" placeholder="${e(T('اكتب ردك للمريض...'))}" required></textarea>
        <div class="btn-row" style="margin-top:12px">
          <button class="btn" type="submit">${e(T('أرسل الرد'))}</button>
        </div>
      </form>
      <div class="btn-row" style="margin-top:10px">
        <form method="post" action="/inbox/c/${e(data.session.id)}/done"><button class="btn btn-sm btn-ghost" type="submit">${e(T('تم (بدون رد)'))}</button></form>
        <form method="post" action="/inbox/c/${e(data.session.id)}/bot"><button class="btn btn-sm btn-ghost" type="submit">${e(T('إعادة للبوت'))}</button></form>
      </div>`,
    })}
    ${bookingsCard}
    ${latestHandoff ? panel({
      key: 'handoff',
      title: T('ملخص التحويل'),
      summary: openHandoff ? T('مفتوح') + ' · ' + staff.agoLabel(latestHandoff.created_at, threadLang) : T('مقفول') + ' · ' + staff.agoLabel(latestHandoff.created_at, threadLang),
      body: handoffCard,
    }) : ''}`
    )}`,
  }));
});

router.post('/c/:id/reply', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const session = staff.sessionInScope(db, scope, req.params.id);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  // A thread that is not this clinic's answers exactly like one that does not
  // exist: back to the inbox, with no detail about why.
  if (!session) return res.redirect('/inbox');
  const result = crm.addStaffReply(db, req.params.id, scope.businessId, req.body.text, scope.staffName || scope.name);
  if (!result) return res.redirect(back + '?err=' + encodeURIComponent(say(req, 'ما قدرنا نرسل الرد. اكتب نص أول.')));

  // On WhatsApp the reply has to leave through the Graph API, not just the thread.
  if (session && session.channel === 'whatsapp') {
    const whatsapp = require('../lib/whatsapp');
    const channels = require('../lib/channels');
    // A free-form reply outside the 24-hour window is refused by WhatsApp itself.
    // The reply stays saved in the thread; it is not sent, and the person who
    // wrote it is told why in a sentence they can act on.
    const win = require('../lib/waWindow').state(db, session.business_id, session.customer_phone);
    if (!win.open) {
      return res.redirect(back + '?err=' + encodeURIComponent(say(req,
        'انحفظ الرد في المحادثة، بس ما انرسل: فاتت ٢٤ ساعة على آخر رسالة من المريض، وواتساب ما يسمح برسالة حرة بعدها. الحل: قالب معتمد، أو انتظار رسالة منه.')));
    }
    const out = await whatsapp.sendToCustomer(db, session.business_id, session.customer_phone, req.body.text);
    whatsapp.applyOutcome(db, result.messageId, out);
    if (out.ok) {
      channels.logEvent(db, session.business_id, 'whatsapp', 'رد موظف انرسل لـ' + session.customer_phone + ' · ' + (out.messageId || ''));
      return res.redirect(back + '?ok=' + encodeURIComponent(say(req, 'وصل ردك على واتساب.')));
    }
    // The banner carries Meta's own answer: HTTP status, error code, subcode and
    // text. "القناة مو مربوطة" is only said when the token or number id is missing.
    const why = whatsapp.describeFailure(out);
    channels.logEvent(db, session.business_id, 'whatsapp', 'رد موظف ما انرسل: ' + why);
    return res.redirect(back + '?err=' + encodeURIComponent(say(req, 'انحفظ الرد في المحادثة، بس ما انرسل على واتساب. السبب: ') + why));
  }
  res.redirect(back + '?ok=' + encodeURIComponent(say(req, 'وصل ردك للمريض.')));
});

router.post('/c/:id/done', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const result = crm.markDone(db, req.params.id, scope.businessId);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!result) return res.redirect('/inbox?err=' + encodeURIComponent(say(req, 'ما قدرنا نحدّث المحادثة.')));
  res.redirect(back + '?ok=' + encodeURIComponent(say(req, 'تم تعليم المحادثة كمنتهية.')));
});

router.post('/c/:id/bot', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const result = crm.backToBot(db, req.params.id, scope.businessId);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!result) return res.redirect('/inbox?err=' + encodeURIComponent(say(req, 'ما قدرنا نرجّع المحادثة للبوت.')));
  res.redirect(back + '?ok=' + encodeURIComponent(say(req, 'رجعت المحادثة للبوت.')));
});

// Staff edit the handoff summary before they close it.
router.post('/c/:id/handoff', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const session = staff.sessionInScope(db, scope, req.params.id);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!session) return res.redirect('/inbox');
  const handoff = db.prepare('SELECT * FROM handoffs WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(session.id);
  if (!handoff) return res.redirect(back + '?err=' + encodeURIComponent(say(req, 'ما فيه تحويل في هذي المحادثة')));

  const clean = (value, size) => String(value || '').trim().slice(0, size) || null;
  db.prepare(
    `UPDATE handoffs SET service_name = ?, suggested_times = ?, patient_choice = ?, followup = ?,
        handled_by = ?, handled_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
  ).run(
    clean(req.body.service_name, 120), clean(req.body.suggested_times, 200),
    clean(req.body.patient_choice, 120), clean(req.body.followup, 300),
    scope.staffName || scope.name || 'الاستقبال', handoff.id
  );
  res.redirect(back + '?ok=' + encodeURIComponent(say(req, 'انحفظ ملخص التحويل')));
});

// One click from the conversation: put this patient on the waitlist.
router.post('/c/:id/waitlist', (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const session = staff.sessionInScope(db, scope, req.params.id);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!session) return res.redirect('/inbox');
  if (!session.customer_phone) return res.redirect(back + '?err=' + encodeURIComponent(say(req, 'ما فيه رقم جوال لهذا المريض')));

  const added = waitlist.addEntry(db, session.business_id, {
    name: session.customer_name || session.customer_phone,
    phone: session.customer_phone,
    source: 'chat',
  });
  if (!added.ok) return res.redirect(back + '?err=' + encodeURIComponent(say(req, 'ما قدرنا نضيفه للقائمة')));
  res.redirect(back + '?ok=' + encodeURIComponent(say(req, 'انضاف لقائمة الانتظار. أول موعد يفضى بنعرضه عليه.')));
});

// Staff cancel a booking from the thread: the slot goes to the waitlist.
router.post('/c/:id/bookings/:bid/cancel', async (req, res) => {
  const db = getDb();
  const scope = staff.effectiveScope(db, req);
  const session = staff.sessionInScope(db, scope, req.params.id);
  const back = `/inbox/c/${encodeURIComponent(req.params.id)}`;
  if (!session) return res.redirect('/inbox');

  const result = booking.cancelBooking(db, req.params.bid, session.business_id, { actorStaffId: staff.viewerOf(scope).staffId });
  if (!result.ok) return res.redirect(back + '?err=' + encodeURIComponent(say(req, 'ما قدرنا نلغي هذا الموعد')));
  const offers = (result.recovery && result.recovery.offers) || [];
  if (offers.length) await waitlist.deliver(db, offers);
  const note = offers.length
    ? say(req, 'انلغى الموعد، وانعرض على {n} من قائمة الانتظار').replace('{n}', String(offers.length))
    : 'انلغى الموعد';
  res.redirect(back + '?ok=' + encodeURIComponent(note));
});

module.exports = router;
