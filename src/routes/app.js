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
  // The screen is written once, in the language the person is reading: a
  // sentence and its English twin sit next to each other, so a line can never
  // be translated in one place and forgotten in the other.
  const lang = i18n.langOf(req);
  const L = (ar, en) => (lang === 'en' ? en : ar);

  const body = `<div class="row2 side-340">
    <div class="stackcol">
      <section class="card">
        <div class="card-h"><h3>${e(L('التطبيق على جوالك', 'The app on your phone'))}</h3><span class="sub">${e(L('نفس المنصة، على شاشة الجوال', 'The same platform, on a phone screen'))}</span></div>
        <div class="card-b">
          <p>${e(L('التطبيق هو نفس المنصة مفتوحة من شاشة الجوال: بتفتح على طول من الأيقونة، من غير شريط المتصفح، وبتوصلك تنبيهات المحادثات والحجوزات حتى لو مقفّل.',
            'The app is the same platform opened from a phone screen: it opens straight from the icon, with no browser bar, and conversations and bookings reach you as notifications even when the phone is locked.'))}</p>
          <div class="btn-row"><button class="btn" type="button" data-install-big>${e(L('أضف التطبيق', 'Add the app'))}</button>
            <span class="muted" data-install-note>${e(L('لو الزر ما فتحش نافذة التثبيت، اتبع خطوات المتصفح تحت.', 'If the button does not open the install prompt, follow the browser steps below.'))}</span></div>
        </div>
        <div class="card-f">${e(L('التثبيت مجاني ومش بياخد مكان على المتجر. الأيقونة بتنزل على الشاشة الرئيسية.', 'Installing is free and it takes no place in a store. The icon lands on the home screen.'))}</div>
      </section>
      <section class="card">
        <div class="card-h" id="app-steps"><h3>${e(L('على الآيفون', 'On iPhone'))}</h3><span class="sub">Safari</span></div>
        <div class="card-b">
          <ol class="steps">
            <li>${L('افتح المنصة من <b>Safari</b> (مش من جوه تطبيق تاني).', 'Open the platform in <b>Safari</b> (not inside another app).')}</li>
            <li>${L('اضغط زر المشاركة <b>⬆︎</b> في الشريط السفلي.', 'Tap the share button <b>⬆︎</b> in the bottom bar.')}</li>
            <li>${L('اختار <b>إضافة إلى الشاشة الرئيسية</b>، وبعدها <b>إضافة</b>.', 'Choose <b>Add to Home Screen</b>, then <b>Add</b>.')}</li>
          </ol>
          <p class="muted">${e(L('التنبيهات على الآيفون بتشتغل بعد التثبيت من iOS 16.4 وطالع.', 'Notifications on iPhone work once it is installed, from iOS 16.4 up.'))}</p>
        </div>
      </section>
      <section class="card">
        <div class="card-h"><h3>${e(L('على أندرويد', 'On Android'))}</h3><span class="sub">Chrome</span></div>
        <div class="card-b">
          <ol class="steps">
            <li>${L('افتح المنصة من <b>Chrome</b>.', 'Open the platform in <b>Chrome</b>.')}</li>
            <li>${L('اضغط القائمة <b>⋮</b> فوق على اليمين.', 'Tap the menu <b>⋮</b> at the top.')}</li>
            <li>${L('اختار <b>تثبيت التطبيق</b> أو <b>إضافة إلى الشاشة الرئيسية</b>.', 'Choose <b>Install app</b> or <b>Add to Home Screen</b>.')}</li>
          </ol>
        </div>
      </section>
    </div>
    <div class="sidecards">
      <section class="card">
        <div class="card-h"><h3>${e(L('اللي بيتغير', 'What changes'))}</h3></div>
        <div class="card-b tight">
          <div class="kvl"><span>${e(L('أيقونة على الشاشة', 'Icon on the screen'))}</span><b>${e(L('نعم', 'Yes'))}</b></div>
          <div class="kvl"><span>${e(L('شاشة كاملة', 'Full screen'))}</span><b>${e(L('نعم', 'Yes'))}</b></div>
          <div class="kvl"><span>${e(L('تنبيهات والتطبيق مقفّل', 'Notifications while it is locked'))}</span><b>${e(L('نعم', 'Yes'))}</b></div>
          <div class="kvl"><span>${e(L('يشتغل من غير إنترنت', 'Works offline'))}</span><b>${e(L('صفحة تعريف بس', 'A starter page only'))}</b></div>
          <div class="kvl"><span>${e(L('من المتجر', 'From a store'))}</span><b>${e(L('لا، من المتصفح', 'No, from the browser'))}</b></div>
        </div>
      </section>
    </div>
  </div>`;

  res.send(shell({
    title: L('التطبيق', 'The app'),
    subtitle: L('ثبّت المنصة على شاشة جوالك', 'Install the platform on your phone screen'),
    active: 'app',
    lang,
    nav: scope.isAdmin ? ownerNav('app') : staff.staffNav(scope, 'app'),
    userName: scope.isAdmin ? 'مالك المنصة' : (scope.name || ''),
    railClinic: scope.isAdmin ? null : require('../lib/botpages').railClinic(scope),
    roleLabel: require('../lib/botpages').railRole(scope),
    owner: Boolean(scope.isAdmin),
    body,
  }));
});

module.exports = router;
module.exports.manifest = manifest;
