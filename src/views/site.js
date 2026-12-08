'use strict';
// The public site's shell: header, footer, and the few blocks the marketing
// pages share. It is deliberately not the app shell in layout.js: a visitor has
// no session, no rail and no logout, so none of that chrome is rendered here.
//
// The only content rule that matters for this file: every string is a claim, so
// nothing goes in that the product does not do today.

const { e } = require('./layout');
const { BRAND } = require('../lib/brand');

const NAV = [
  { href: '/', label: 'الرئيسية', key: 'home' },
  { href: '/what', label: 'ما يفعله البوت', key: 'what' },
  { href: '/how', label: 'كيف يعمل', key: 'how' },
  { href: '/pricing', label: 'الأسعار', key: 'pricing' },
  { href: '/faq', label: 'الأسئلة', key: 'faq' },
  { href: '/about', label: 'من نحن', key: 'about' },
];

function contactLine() {
  const bits = [];
  if (BRAND.contact.whatsapp) {
    const digits = String(BRAND.contact.whatsapp).replace(/\D/g, '');
    bits.push(`<a href="https://wa.me/${e(digits)}">واتساب</a>`);
  }
  if (BRAND.contact.email) {
    bits.push(`<a href="mailto:${e(BRAND.contact.email)}">${e(BRAND.contact.email)}</a>`);
  }
  return bits.join(' · ');
}

// One real screenshot of the product, with the caption that says what it shows.
function shot(src, alt, caption) {
  return `<figure class="mk-shot">
      <img src="/assets/site/${e(src)}" alt="${e(alt)}" loading="lazy" width="1440" height="900">
      ${caption ? `<figcaption>${e(caption)}</figcaption>` : ''}
    </figure>`;
}

function siteShell(opts) {
  const o = opts || {};
  const active = o.active || '';
  const nav = NAV.map((item) =>
    `<a class="mk-navlink${item.key === active ? ' is-active' : ''}" href="${e(item.href)}">${e(item.label)}</a>`
  ).join('');
  const contact = contactLine();
  const canonical = BRAND.base + (o.path || '/');
  const description = o.description || `${BRAND.tagline}: يحجز المواعيد، ويعرف أسعار عيادتك من بياناتها.`;

  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(o.title ? o.title + ' · ' + BRAND.name : BRAND.name)}</title>
<meta name="description" content="${e(description)}">
<link rel="canonical" href="${e(canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="${e(o.title || BRAND.name)}">
<meta property="og:description" content="${e(description)}">
<meta property="og:url" content="${e(canonical)}">
<meta property="og:locale" content="ar_SA">
<meta property="og:image" content="${e(BRAND.base + '/assets/site/dashboard.png')}">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="/assets/style.css">
<script>try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}</script>
</head>
<body class="mk">
<header class="mk-head">
  <div class="mk-head-in">
    <a class="mk-brand" href="/" aria-label="${e(BRAND.name)}">
      <span class="rail-mark">${e(BRAND.mark)}</span>
      <span class="mk-brand-text"><strong>${e(BRAND.name)}</strong><small>${e(BRAND.sub)}</small></span>
      ${BRAND.placeholder ? '<span class="mk-ph" title="الاسم ما زال مؤقتًا">اسم مبدئي</span>' : ''}
    </a>
    <nav class="mk-nav">${nav}</nav>
    <div class="mk-head-cta">
      <a class="mk-login" href="/inbox/login">دخول</a>
      <a class="btn btn-sm btn-ghost" href="/demo">جرّب المحادثة</a>
      <a class="btn btn-sm" href="/signup">افتح حساب عيادتك</a>
    </div>
  </div>
</header>
<main class="mk-main">
${o.body || ''}
</main>
<footer class="mk-foot">
  <div class="mk-foot-in">
    <div class="mk-foot-brand">
      <span class="rail-mark">${e(BRAND.mark)}</span>
      <div><strong>${e(BRAND.name)}</strong><small>${e(BRAND.tagline)}</small></div>
    </div>
    <nav class="mk-foot-links">
      <a href="/what">ما يفعله البوت</a>
      <a href="/pricing">الأسعار</a>
      <a href="/faq">الأسئلة</a>
      <a href="/privacy">الخصوصية</a>
      <a href="/terms">الشروط</a>
      <a href="/inbox/login">دخول فريق العيادة</a>
    </nav>
    <div class="mk-foot-side">
      <a class="btn btn-sm" href="/signup">افتح حساب عيادتك</a>
      ${contact ? `<div class="mk-foot-contact">${contact}</div>` : ''}
      ${BRAND.contact.entity ? `<div class="mk-foot-entity">${e(BRAND.contact.entity)}</div>` : ''}
    </div>
  </div>
</footer>
</body>
</html>`;
}

// The closing band every page ends on: one sentence, one button.
function ctaBand(title, line) {
  return `<section class="mk-cta">
    <div class="mk-cta-in">
      <div>
        <h2>${e(title || 'جاهز تجرب بوت على عيادتك؟')}</h2>
        <p>${e(line || 'افتح حساب عيادتك في دقيقة: تجربة 14 يوم، بدون بطاقة.')}</p>
      </div>
      <div class="mk-cta-actions">
        <a class="btn" href="/signup">افتح حساب عيادتك</a>
        <a class="btn btn-ghost" href="/demo">جرّب المحادثة أول</a>
      </div>
    </div>
  </section>`;
}

module.exports = { siteShell, shot, ctaBand, NAV };
