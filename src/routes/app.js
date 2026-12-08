'use strict';
// The app on the phone. Not a store download: the same product, installed to
// the home screen, opening full screen with its own icon, and able to show a
// notification while it is closed (that is what the service worker is for).
//
// This file owns the manifest the browser reads, and the one screen that
// explains the install to the person doing it.

const express = require('express');
const { e, shell, card } = require('../views/layout');
const { BRAND } = require('../lib/brand');
const staff = require('../lib/staff');
const { getDb } = require('../store');
const { ownerNav } = require('../lib/ownerNav');
const i18n = require('../lib/i18n');

const router = express.Router();

const THEME = '#0E7C86';
const BACKGROUND = '#F4F7F7';

function manifest() {
  return {
    name: BRAND.name + ' · ' + BRAND.sub,
    short_name: BRAND.name,
    description: BRAND.tagline,
    lang: 'ar',
    dir: 'rtl',
    start_url: '/inbox',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: BACKGROUND,
    theme_color: THEME,
    icons: [
      { src: '/assets/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/assets/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/assets/icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'المحادثات', short_name: 'المحادثات', url: '/inbox' },
      { name: 'الحجوزات', short_name: 'الحجوزات', url: '/bookings' },
      { name: 'مواعيد اليوم', short_name: 'اليوم', url: '/bookings/day' },
    ],
  };
}

// The interface language follows the person, not the clinic: one cookie, and the
// next page opens in the language they asked for.
router.post('/lang', (req, res) => {
  const want = String((req.body && req.body.lang) || 'ar');
  const lang = i18n.LANGS.indexOf(want) !== -1 ? want : 'ar';
  res.cookie(i18n.COOKIE, lang, { maxAge: 1000 * 60 * 60 * 24 * 365, sameSite: 'lax' });
  const back = String(req.get('referer') || '/');
  let target = '/';
  try {
    const url = new URL(back, 'http://local');
    target = url.pathname + url.search;
  } catch (err) { target = '/'; }
  res.redirect(target.startsWith('/') ? target : '/');
});

router.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json').send(JSON.stringify(manifest()));
});

router.get('/app', (req, res) => {
  const scope = staff.effectiveScope(getDb(), req);
  if (!scope) return res.redirect('/inbox/login');

  const body = `<div class="row2 side-340">
    <div class="stackcol">
      <section class="card">
        <div class="card-h"><h3>التطبيق على جوالك</h3><span class="sub">نفس المنصة، على شاشة الجوال</span></div>
        <div class="card-b">
          <p>التطبيق هو نفس المنصة مفتوحة من شاشة الجوال: بتفتح على طول من الأيقونة، من غير شريط المتصفح، وبتوصلك تنبيهات المحادثات والحجوزات حتى لو مقفّل.</p>
          <div class="btn-row"><button class="btn" type="button" data-install-big>أضف التطبيق</button>
            <span class="muted" data-install-note>لو الزر ما فتحش نافذة التثبيت، اتبع خطوات المتصفح تحت.</span></div>
        </div>
        <div class="card-f">التثبيت مجاني ومش بياخد مكان على المتجر. الأيقونة بتنزل على الشاشة الرئيسية.</div>
      </section>
      <section class="card">
        <div class="card-h" id="app-steps"><h3>على الآيفون</h3><span class="sub">Safari</span></div>
        <div class="card-b">
          <ol class="steps">
            <li>افتح المنصة من <b>Safari</b> (مش من جوه تطبيق تاني).</li>
            <li>اضغط زر المشاركة <b>⬆︎</b> في الشريط السفلي.</li>
            <li>اختار <b>إضافة إلى الشاشة الرئيسية</b>، وبعدها <b>إضافة</b>.</li>
          </ol>
          <p class="muted">التنبيهات على الآيفون بتشتغل بعد التثبيت من iOS 16.4 وطالع.</p>
        </div>
      </section>
      <section class="card">
        <div class="card-h"><h3>على أندرويد</h3><span class="sub">Chrome</span></div>
        <div class="card-b">
          <ol class="steps">
            <li>افتح المنصة من <b>Chrome</b>.</li>
            <li>اضغط القائمة <b>⋮</b> فوق على اليمين.</li>
            <li>اختار <b>تثبيت التطبيق</b> أو <b>إضافة إلى الشاشة الرئيسية</b>.</li>
          </ol>
        </div>
      </section>
    </div>
    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>اللي بيتغير</h3></div>
        <div class="card-b tight">
          <div class="kvl"><span>أيقونة على الشاشة</span><b>نعم</b></div>
          <div class="kvl"><span>شاشة كاملة</span><b>نعم</b></div>
          <div class="kvl"><span>تنبيهات والتطبيق مقفّل</span><b>نعم</b></div>
          <div class="kvl"><span>يشتغل من غير إنترنت</span><b>صفحة تعريف بس</b></div>
          <div class="kvl"><span>من المتجر</span><b>لا، من المتصفح</b></div>
        </div>
      </section>
    </div>
  </div>`;

  res.send(shell({
    title: 'التطبيق',
    subtitle: 'ثبّت المنصة على شاشة جوالك',
    active: 'app',
    lang: i18n.langOf(req),
    nav: scope.isAdmin ? ownerNav('app') : staff.staffNav(scope, 'app'),
    userName: scope.isAdmin ? 'مالك المنصة' : (scope.name || ''),
    railClinic: scope.isAdmin ? null : require('../lib/botpages').railClinic(scope),
    roleLabel: scope.isAdmin ? 'مدير المنصة' : 'فريق العيادة',
    owner: Boolean(scope.isAdmin),
    body,
  }));
});

module.exports = router;
module.exports.manifest = manifest;
