'use strict';
// /activate — the clinic's side of the serial. It is public on purpose: the
// clinic has no account yet. One valid, unused serial plus the clinic's own
// WhatsApp number creates the account, and the clinic is signed in to it.
//
// What the redemption writes: the business (named, serialed, timezone, phone),
// its subscription on the serial's plan, its owner contact, its closed WhatsApp
// channel, and a full week of opening hours. The serial row is marked redeemed
// with the same transaction, so it can never create a second account.

const express = require('express');
const { getDb } = require('../store');
const { e, authShell, field, input, select, flash } = require('../views/layout');
const security = require('../lib/security');
const signup = require('../lib/signup');

const router = express.Router();

const CITIES = signup.CITIES;
const VERTICALS = signup.VERTICALS;

function page(body, title, subtitle) {
  return authShell({ title, subtitle, body });
}

router.get('/', (req, res) => {
  const db = getDb();
  const serial = String(req.query.serial || '').trim().toUpperCase();
  const row = serial ? db.prepare('SELECT * FROM serials WHERE serial = ?').get(serial) : null;
  const usable = row && row.status === 'unused';

  res.send(page(`${flash(req)}
    <form class="auth-form" method="post" action="/activate">
      <label class="field"><span class="field-label">كود التفعيل</span>
        <input class="input input-code" name="serial" value="${e(serial)}" placeholder="BS-123456" required autocomplete="off" dir="ltr"></label>
      ${serial && !usable ? `<div class="banner ${row ? 'warn' : 'err'}" style="margin-bottom:10px"><span>!</span><div>${row ? 'هذا السيريال مستخدم أو ملغى. تواصل مع فريق بوت ستوديو.' : 'ما فيه سيريال بهذا الرقم.'}</div></div>` : ''}
      <label class="field"><span class="field-label">اسم العيادة</span>
        <input class="input" name="name" value="${e(req.query.name || '')}" placeholder="عيادة سمايل لطب الأسنان" required></label>
      <label class="field"><span class="field-label">رقم واتساب العيادة</span>
        <input class="input input-ltr" name="phone" placeholder="+966 55 612 3480" required inputmode="tel" dir="ltr">
        <span class="field-hint">هذا الرقم هو مفتاح دخول العيادة بعد التفعيل، فيجب أن يكون رقمها الفعلي.</span></label>
      <label class="field"><span class="field-label">كلمة السر</span>
        <input class="input" name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="٨ حروف على الأقل">
        <span class="field-hint">بها تدخل مع الرقم التسلسلي. ما تكونش رقم الجوال ولا رقم العيادة.</span></label>
      <label class="field"><span class="field-label">تأكيد كلمة السر</span>
        <input class="input" name="password2" type="password" required minlength="8" autocomplete="new-password"></label>
      <label class="field"><span class="field-label">البريد الإلكتروني</span>
        <input class="input input-ltr" name="email" type="email" placeholder="rima@smile-clinic.sa" required dir="ltr"></label>
      <div class="form-grid">
        <label class="field"><span class="field-label">المدينة</span>
          <select class="input" name="city">${CITIES.map((city) => `<option value="${e(city)}">${e(city)}</option>`).join('')}</select></label>
        <label class="field"><span class="field-label">التخصص</span>
          <select class="input" name="vertical">${VERTICALS.map((v) => `<option value="${e(v.value)}">${e(v.label)}</option>`).join('')}</select></label>
      </div>
      <button class="btn btn-primary" type="submit" style="width:100%;margin-top:6px">تفعيل الحساب</button>
      <div class="hint-box" style="margin-top:12px">الكود يُستخدم مرة واحدة ويرتبط برقم واتساب العيادة. بعد التفعيل تدخل بالرقم التسلسلي وكلمة السر.</div>
    </form>`, 'فعّل حساب عيادتك', 'أدخل كود التفعيل الذي أرسله لك فريق بوت ستوديو، ثم رقم واتساب العيادة.'));
});

const redeemLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 20 });

// One place maps the account errors to what the clinic reads on the form.
const FAIL_TEXT = {
  missing: 'ما فيه سيريال بهذا الرقم. تحقق من الكود.',
  used: 'هذا السيريال مستخدم بالفعل. تواصل معنا لاستعادة الوصول.',
  revoked: 'هذا السيريال ملغى. تواصل معنا.',
  name: 'اسم العيادة مطلوب.',
  phone: 'رقم واتساب العيادة غير صالح.',
  phone_taken: 'هذا الرقم مسجل لعيادة موجودة بالفعل. تواصل معنا لو الرقم يخصك.',
  email: 'البريد الإلكتروني غير صالح.',
};

router.post('/', redeemLimit, (req, res) => {
  const db = getDb();
  const serial = String(req.body.serial || '').trim().toUpperCase();
  const fail = (message) => res.redirect('/activate?serial=' + encodeURIComponent(serial) + '&err=' + encodeURIComponent(message));

  if (!String(req.body.password || '')) return fail('حدّد كلمة سر للحساب.');
  if (String(req.body.password) !== String(req.body.password2 || '')) return fail('كلمة السر والتأكيد ما اتطابقوش.');

  let out;
  try {
    out = signup.provision(db, {
      serial,
      name: req.body.name,
      phone: req.body.phone,
      email: req.body.email,
      city: req.body.city,
      vertical: req.body.vertical,
      password: req.body.password,
      source: 'activate',
    });
  } catch (err) {
    if (err.code === 'password') return fail(err.message);
    if (FAIL_TEXT[err.code]) return fail(FAIL_TEXT[err.code]);
    return fail('تعذّر إنشاء الحساب: ' + err.message);
  }

  req.session.staffBusinessId = out.businessId;
  req.session.staffName = out.name;
  req.session.staffId = out.staffId;
  req.session.staffOwner = true;
  res.redirect('/dashboard?ok=' + encodeURIComponent('تم تفعيل حساب ' + out.name + '. الخطوة التالية: اربط واتساب وراجع الساعات والخدمات.'));
});

module.exports = router;
