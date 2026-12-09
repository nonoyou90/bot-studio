'use strict';
// /signup — a clinic opens its own account from the website.
//
// This is the self-service door: no serial, no card, no waiting for a call. It
// writes the same account /activate writes (see src/lib/signup.js), mints the
// clinic a serial that is also its login code, signs it in, and shows the code
// once on /signup/done. The trial length is the one the product already
// defines; nothing here invents a price or a term.

const express = require('express');
const i18n = require('../lib/i18n');
const { getDb } = require('../store');
const { e } = require('../views/layout');
const { siteShell } = require('../views/site');
const security = require('../lib/security');
const plans = require('../lib/plans');
const signup = require('../lib/signup');

const router = express.Router();
const TRIAL_DAYS = plans.TRIAL_DAYS || 14;

// Western digits, like every other number the product prints.
function arDigits(value) {
  return String(value == null ? '' : value);
}

const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function dateLabel(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!m) return '';
  return Number(m[3]) + ' ' + (MONTHS[Number(m[2]) - 1] || '') + ' ' + m[1];
}

const FAIL_TEXT = {
  name: 'اكتب اسم العيادة.',
  password: '',
  phone: 'رقم واتساب العيادة ناقص. اكتبه مع مفتاح الدولة.',
  phone_taken: 'الرقم هذا مسجل لعيادة موجودة. سجّل الدخول من صفحة الدخول، أو استخدم رقم ثاني.',
  email: 'البريد الإلكتروني غير صالح.',
};

function page(opts) {
  const v = opts.values || {};
  return siteShell({
    title: 'افتح حساب عيادتك',
    active: '',
    path: '/signup',
    description: 'افتح حساب عيادتك على بوت ستوديو: تجربة ' + TRIAL_DAYS + ' يوم بدون بطاقة، وتدخل برقم دخول العيادة ورقم الواتساب.',
    body: `
<section class="mk-page-head">
  <span class="pill">تجربة ${e(arDigits(TRIAL_DAYS))} ${e(i18n.arNoun(TRIAL_DAYS, 'day'))} · بدون بطاقة</span>
  <h1>افتح حساب عيادتك</h1>
  <p class="mk-lead">تسجّل من هنا وتدخل على طول: نجهّز لعيادتك صفحة حجز، وبوت واتساب، ودوام أسبوع كامل. تعبّي الخدمات والأسعار بعدين من داخل اللوحة.</p>
</section>

<section class="mk-section mk-form-wrap">
  ${opts.error ? `<div class="mk-form-err">${e(opts.error)}</div>` : ''}
  <form class="mk-form" method="post" action="/signup">
    <label class="mk-field">
      <span>اسم العيادة</span>
      <input class="input" name="name" required maxlength="120" value="${e(v.name || '')}" placeholder="عيادة الابتسامة لطب الأسنان">
    </label>
    <label class="mk-field">
      <span>اسم المسؤول</span>
      <input class="input" name="owner" maxlength="80" value="${e(v.owner || '')}" placeholder="د. ريم العتيبي">
    </label>
    <label class="mk-field">
      <span>المدينة</span>
      <select class="input" name="city">${signup.CITIES.map((city) => `<option value="${e(city)}"${v.city === city ? ' selected' : ''}>${e(city)}</option>`).join('')}</select>
    </label>
    <label class="mk-field">
      <span>التخصص</span>
      <select class="input" name="vertical">${signup.VERTICALS.map((item) => `<option value="${e(item.value)}"${v.vertical === item.value ? ' selected' : ''}>${e(item.label)}</option>`).join('')}</select>
    </label>
    <label class="mk-field">
      <span>رقم واتساب العيادة</span>
      <input class="input mono" name="phone" required maxlength="20" inputmode="tel" dir="ltr" value="${e(v.phone || '')}" placeholder="+966 55 612 3480">
    </label>
    <label class="mk-field">
      <span>كلمة السر</span>
      <input class="input" name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="8 حروف على الأقل">
    </label>
    <label class="mk-field">
      <span>تأكيد كلمة السر</span>
      <input class="input" name="password2" type="password" required minlength="8" autocomplete="new-password">
    </label>
    <label class="mk-field">
      <span>البريد الإلكتروني</span>
      <input class="input mono" name="email" type="email" required dir="ltr" maxlength="120" value="${e(v.email || '')}" placeholder="rima@smile-clinic.sa">
    </label>
    <div class="mk-form-foot">
      <button class="btn" type="submit">افتح الحساب</button>
      <span class="mk-note">التجربة ${e(arDigits(TRIAL_DAYS))} ${e(i18n.arNoun(TRIAL_DAYS, 'day'))}، بدون بطاقة وبدون دفع من الموقع. رقم الواتساب يكون رقم العيادة الفعلي، والدخول بعد كده برقم العيادة وكلمة السر.</span>
    </div>
  </form>
  <p class="mk-note" style="margin-top:14px">عندك كود تفعيل من فريقنا؟ <a href="/activate">فعّل حسابك بالكود</a>.</p>
</section>
`,
  });
}

router.get('/', (req, res) => res.send(page({ values: {} })));

const signupLimit = security.limiter({ windowMs: 60 * 60 * 1000, max: 10 });

router.post('/', signupLimit, (req, res) => {
  const body = req.body || {};
  const db = getDb();
  if (!String(body.password || '')) {
    return res.status(400).send(page({ error: 'حدّد كلمة سر للحساب: 8 حروف على الأقل.', values: body }));
  }
  if (String(body.password || '') !== String(body.password2 || '')) {
    return res.status(400).send(page({ error: 'كلمة السر والتأكيد ما اتطابقوش.', values: body }));
  }
  let out;
  try {
    out = signup.provision(db, {
      name: body.name,
      owner: body.owner,
      phone: body.phone,
      email: body.email,
      city: body.city,
      vertical: body.vertical,
      password: body.password,
      source: 'signup',
    });
  } catch (err) {
    return res.status(400).send(page({ error: (err.code === 'password' ? err.message : FAIL_TEXT[err.code]) || 'تعذّر فتح الحساب: ' + err.message, values: body }));
  }

  req.session.staffBusinessId = out.businessId;
  req.session.staffName = out.name;
  req.session.staffId = out.staffId;
  req.session.staffOwner = true;
  req.session.staffRole = 'owner';
  res.redirect('/signup/done');
});

// The code is shown once, here, because it is how the clinic signs in later.
router.get('/done', (req, res) => {
  if (!req.session || !req.session.staffBusinessId) return res.redirect('/signup');
  const db = getDb();
  const biz = db.prepare('SELECT name, serial, whatsapp FROM businesses WHERE id = ?').get(req.session.staffBusinessId);
  if (!biz) return res.redirect('/signup');
  const sub = db.prepare('SELECT trial_ends_at FROM subscriptions WHERE business_id = ?').get(req.session.staffBusinessId);
  res.send(siteShell({
    title: 'حسابك جاهز',
    active: '',
    path: '/signup/done',
    body: `
<section class="mk-page-head">
  <span class="pill">تم</span>
  <h1>حساب ${e(biz.name)} جاهز</h1>
  <p class="mk-lead">احفظ رقم الدخول هذا. تدخل به مع كلمة السر اللي حددتها من <a href="/inbox/login">صفحة الدخول</a> في أي وقت.</p>
</section>
<section class="mk-section mk-form-wrap">
  <div class="hint-box" style="text-align:center">
    <div style="font-size:12.5px;color:var(--muted);margin-bottom:6px">رقم دخول العيادة</div>
    <div class="mono" dir="ltr" style="font-size:28px;font-weight:700;letter-spacing:1px">${e(biz.serial)}</div>
  </div>
  <p class="mk-note" style="margin-top:14px">${sub && sub.trial_ends_at
    ? 'تجربتك مفتوحة إلى ' + e(dateLabel(sub.trial_ends_at)) + '، وبدون بطاقة. بعدها تقرر الخطة مع فريقنا.'
    : 'التجربة مفتوحة وبدون بطاقة.'}</p>
  <p class="mk-note">الخطوة اللي بعدها: اربط رقم واتساب العيادة، وعبّي الخدمات والأسعار ودوام الدكاترة.</p>
  <div class="mk-actions" style="margin-top:16px">
    <a class="btn" href="/dashboard">افتح لوحة العيادة</a>
    <a class="btn btn-ghost" href="/channels">اربط واتساب</a>
  </div>
</section>
`,
  }));
});

module.exports = router;
