'use strict';
// /settings — the platform's own switches, in one place: what this install is
// called, which base URL it hands the WhatsApp provider, how the plans are
// priced, where the serials stand, and the security state of the box.
//
// The security block names every weak setting without printing any value, so
// the owner can see what to change and nobody reading the screen learns a
// secret.

const express = require('express');
const fs = require('fs');
const path = require('path');
const { getDb } = require('../store');
const { e, shell, flash, card } = require('../views/layout');
const { ownerNav } = require('../lib/ownerNav');
const staff = require('../lib/staff');
const plans = require('../lib/plans');
const security = require('../lib/security');
const llm = require('../lib/llm');
const i18n = require('../lib/i18n');

const router = express.Router();

function requireOwner(req, res, next) {
  const scope = staff.effectiveScope(getDb(), req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.isAdmin) return res.redirect('/dashboard');
  next();
}
router.use(requireOwner);

function dbSize() {
  try {
    const file = process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'botstudio.db');
    const stat = fs.statSync(file);
    return (stat.size / (1024 * 1024)).toFixed(1) + ' م.ب';
  } catch (err) {
    return '—';
  }
}

router.get('/', (req, res) => {
  const db = getDb();
  const weak = security.weakSettings();
  const serials = db.prepare('SELECT status, COUNT(*) c FROM serials GROUP BY status').all()
    .reduce((acc, row) => Object.assign(acc, { [row.status]: row.c }), {});
  const clinics = db.prepare('SELECT COUNT(*) c FROM businesses').get().c;
  const publicBase = process.env.PUBLIC_BASE
    || (db.prepare("SELECT public_base FROM channels WHERE public_base IS NOT NULL ORDER BY id DESC LIMIT 1").get() || {}).public_base
    || '';
  const engine = llm.getConfig();

  // The boot log keeps these in English for the console; the screen says them in
  // Arabic, because this page is read by the clinic, not by a developer.
  const weakAr = (line) => {
    if (line.indexOf('SESSION_SECRET') === 0) return 'مفتاح الجلسة على القيمة الافتراضية للتطوير: حط قيمة عشوائية طويلة في SESSION_SECRET قبل الاستخدام الحقيقي.';
    if (line.indexOf('ADMIN_PASSWORD') === 0) return 'كلمة مرور المالك على القيمة الافتراضية: غيّر ADMIN_PASSWORD قبل الاستخدام الحقيقي.';
    if (line.indexOf('CHANNEL_KEY') === 0) return 'مفتاح القنوات غير مضبوط (CHANNEL_KEY): رموز القنوات تتشفّر بمفتاح مشتق من مفتاح الجلسة، فاضبط CHANNEL_KEY.';
    if (line.indexOf('PUBLIC_BASE') === 0) return 'العنوان العام غير مضبوط (PUBLIC_BASE): رابط الويبهوك يُقرأ من كل طلب بدل عنوان ثابت.';
    return line;
  };
  // PUBLIC_BASE already has its own banner below with the button that fixes it;
  // repeating it in the summary would be the same sentence twice on one screen.
  const weakSum = weak.filter((line) => line.indexOf('PUBLIC_BASE') !== 0);
  const weakBlock = weak.length
    ? `<div class="banner warn"><div><b>${e(String(weakSum.length))} إعداد افتراضي:</b> ${e(weakSum.map(weakAr).join('، '))}. غيّرها قبل الاستخدام الحقيقي، والقيم نفسها لا تُطبع هنا ولا في سجل التشغيل.</div></div>`
    : '<div class="banner ok"><div>كل الإعدادات الحساسة مضبوطة.</div></div>';

  const body = `<div class="row2 side-340" style="flex:1;min-height:0">
    <div class="stackcol">
      <section class="card">
        <div class="card-h"><h3>المنصة</h3><span class="sub">ما تعرضه هذه النسخة</span></div>
        <div class="card-b tight">
          <div class="kvl"><span>الاسم</span><b>Bot Studio</b></div>
          <div class="kvl"><span>العنوان العام (PUBLIC_BASE)</span><b class="code">${e(publicBase || 'غير مضبوط')}</b></div>
          <div class="kvl"><span>المنشآت</span><b>${e(String(clinics))}</b></div>
          <div class="kvl"><span>قاعدة البيانات</span><b>${e(dbSize())}</b></div>
          <div class="kvl"><span>محرك الردود</span><b>${e(llm.statusLabel ? llm.statusLabel() : (engine.configured ? 'مضبوط' : 'غير مضبوط'))}</b></div>
        </div>
      </section>

      <section class="card">
        <div class="card-h"><h3>الخطط والأسعار</h3><span class="sub">تُقرأ من كود الخطط، لا من هذه الشاشة</span></div>
        <div class="fill-body">
          <table class="tbl"><thead><tr><th>الخطة</th><th>السعر (ريال)</th><th>المحادثات</th><th>القنوات</th><th>الفريق</th><th>قواعد المعرفة</th></tr></thead>
            <tbody>${plans.PLANS.map((plan) => `<tr>
              <td><b>${e(plan.name)}</b><br><small class="muted">${e(plan.tagline || '')}</small></td>
              <td class="svc-price">${e(String(plan.price))}</td>
              <td class="num">${e(String(plan.limits.conversations))}</td>
              <td class="num">${e(String(plan.limits.channels))}</td>
              <td class="num">${e(String(plan.limits.staff))}</td>
              <td class="num">${e(String(plan.limits.knowledge))}</td>
            </tr>`).join('')}</tbody>
          </table>
        </div>
      </section>

      <section class="card fill">
        <div class="card-h"><h3>السيريالات</h3><span class="sub">مفاتيح تفعيل المنشآت</span>
          <div class="r"><a class="btn btn-sm btn-ghost" href="/serials">إدارة السيريالات</a></div></div>
        <div class="card-b tight">
          <div class="kvl"><span>جاهزة للتسليم</span><b>${e(String(serials.unused || 0))}</b></div>
          <div class="kvl"><span>مفعّلة</span><b>${e(String(serials.redeemed || 0))}</b></div>
          <div class="kvl"><span>ملغاة</span><b>${e(String(serials.revoked || 0))}</b></div>
          <div class="banner info" style="margin-top:10px"><div>العميل يفعّل حسابه من <span class="code">/activate</span>. كل سيريال يعمل مرة واحدة ويرتبط برقم واتساب العيادة.</div></div>
        </div>
      </section>
    </div>

    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>الأمان</h3></div>
        <div class="card-b">
          ${weakBlock}
          <div class="kvl" style="margin-top:8px"><span>كلمة مرور المالك</span><a class="btn btn-sm btn-ghost" href="/reset">تغييرها</a></div>
          <div class="kvl"><span>الجلسة</span><b>httpOnly · sameSite</b></div>
          <div class="kvl"><span>حد المحاولات</span><b>10 / 15 دقيقة</b></div>
          <div class="kvl"><span>رؤوس الحماية</span><b>مفعّلة</b></div>
        </div>
      </section>
      <section class="card fill">
        <div class="card-h"><h3>ما يحتاج انتباهك</h3></div>
        <div class="card-b tight">
          ${publicBase ? '' : '<div class="banner warn" style="margin-bottom:8px"><div>العنوان العام غير مضبوط، فرابط الويبهوك يتغيّر مع كل تشغيل. اضبط <span class="code">PUBLIC_BASE</span>.</div></div>'}
          ${engine && engine.configured ? '' : '<div class="banner warn" style="margin-bottom:8px"><div>محرك الردود غير مضبوط: البوت يرد بالقوالب المحفوظة فقط.</div></div>'}
          ${(serials.unused || 0) ? '' : '<div class="banner info"><div>لا سيريالات جاهزة للتسليم. ولّد دفعة قبل أن توقّع عميلًا جديدًا.</div></div>'}
        </div>
      </section>
    </div>
  </div>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'الإعدادات',
    subtitle: 'إعدادات المنصة والسيريالات وحالة الأمان',
    active: 'settings',
    nav: ownerNav('settings'),
    userName: 'مالك المنصة',
    roleLabel: 'مدير المنصة',
    owner: true,
    body: flash(req) + body,
  }));
});

module.exports = router;
