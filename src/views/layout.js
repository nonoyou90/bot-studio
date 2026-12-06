'use strict';

function e(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const THEME_SCRIPT = `<script>
(function(){try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);
var m=localStorage.getItem('bs-motion');
var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
document.documentElement.setAttribute('data-motion', (m==='off'||reduce)?'off':'on');}catch(e){}})();
</script>`;


const ICON = {
  grid: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  panel: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>',
  chat: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M4 12l16-7-6.2 16-2.3-6.3z"/><path d="M11.5 14.7L20 5"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  bot: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 13h.01M15 13h.01M9 16.5h6"/></svg>',
  book: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H19v3H6.5"/></svg>',
  mail: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3.5 7l8.5 6 8.5-6"/></svg>',
  chart: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 19V5"/><path d="M4 19h16"/><path d="M7.5 15.5l3.5-4 3 2.5 4-6"/></svg>',
  card: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 10h18"/></svg>',
  plug: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>',
  home: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/></svg>',
  users: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 20c0-3 2.5-5.2 5.5-5.2s5.5 2.2 5.5 5.2"/><path d="M16 5.2A3.2 3.2 0 0 1 16 11"/><path d="M17.5 14.6c1.9.7 3.2 2.5 3.2 4.6"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4 4"/></svg>',
  list: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M4 13.5 6.2 5.6A2 2 0 0 1 8.1 4h7.8a2 2 0 0 1 1.9 1.6L20 13.5"/><path d="M4 13.5h4l1 2.5h6l1-2.5h4V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/></svg>',
  bell: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 15.5V11a6 6 0 1 0-12 0v4.5L4.5 18h15z"/><path d="M10 21h4"/></svg>',
  spark: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M18 16l.9 2.2L21 19l-2.1.8L18 22l-.9-2.2L15 19l2.1-.8z"/></svg>',
};


// The theme switch, in the same place on every screen: a two-state segmented
// control (the design system's component), remembered in localStorage and read
// before the first paint by THEME_SCRIPT so there is no flash of the wrong mode.
function viewControls() {
  return `<div class="theme-switch" role="group" aria-label="الوضع">
      <button class="ts-opt ts-light" type="button" data-theme-set="light" aria-pressed="false">
        <span class="ts-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/></svg></span>
        <span>فاتح</span>
      </button>
      <button class="ts-opt ts-dark" type="button" data-theme-set="dark" aria-pressed="false">
        <span class="ts-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5z"/></svg></span>
        <span>داكن</span>
      </button>
    </div>`;
}

function navLink(href, label, active, icon) {
  return `<a class="nav-link${active ? ' is-active' : ''}" href="${e(href)}">
    <span class="nav-ico">${icon || ''}</span><span>${e(label)}</span></a>`;
}

const RAIL = [
  { key: 'dashboard', href: '/dashboard', label: 'لوحة التحكم', icon: 'home' },
  { key: 'inbox', href: '/inbox', label: 'المحادثات', icon: 'inbox' },
  { key: 'agents', href: '/bot', label: 'البوتات', icon: 'bot' },
  { key: 'customers', href: '/customers', label: 'المرضى', icon: 'users' },
  { key: 'connections', href: '/channels', label: 'القنوات', icon: 'plug' },
  { key: 'search', href: '/search', label: 'بحث', icon: 'search' },
  { key: 'assistant', href: '/assistant', label: 'المساعد', icon: 'spark', accent: true },
  { key: 'pages', href: '/pages', label: 'كل الصفحات', icon: 'list' },
];

// The owner's rail carries the platform screens: every clinic, every clinic's
// appointments, the queue of changes waiting on a decision, support, and the
// numbers across all of them. A clinic's staff never see these.
const OWNER_RAIL = [
  { key: 'businesses', href: '/businesses', label: 'المنشآت', icon: 'home' },
  { key: 'bookings', href: '/bookings', label: 'الحجوزات', icon: 'book' },
  { key: 'review', href: '/review', label: 'طلبات المراجعة', icon: 'panel' },
  { key: 'tickets', href: '/tickets', label: 'تذاكر الدعم', icon: 'mail' },
  { key: 'analytics', href: '/analytics', label: 'التحليلات', icon: 'chart' },
];

const ACTIVE_TO_RAIL = {
  businesses: 'businesses', bookings: 'bookings', review: 'review',
  tickets: 'tickets', analytics: 'analytics', settings: 'settings', serials: 'businesses',
  dashboard: 'dashboard', home: 'dashboard',
  inbox: 'inbox', customers: 'customers', assistant: 'assistant',
  waitlist: 'inbox',
  overview: 'overview', hours: 'hours', revenue: 'revenue', support: 'support', clinic: 'overview',
  search: 'search', pages: 'pages',
  bot: 'agents', agents: 'agents', knowledge: 'agents', personas: 'agents', automations: 'agents',
  channels: 'connections', connections: 'connections',
  reports: 'pages', campaigns: 'pages', billing: 'pages', onboarding: 'pages',
  portal: 'pages', admin: 'pages', new: 'pages',
  integrations: 'integrations',
};

function railKey(active) {
  return ACTIVE_TO_RAIL[active] || 'pages';
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'BS';
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

function todayEyebrow() {
  try {
    return new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
      weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh',
    }).format(new Date());
  } catch (err) {
    return '';
  }
}

function tabsBar(tabs) {
  if (!tabs || !tabs.length) return '';
  return `<div class="tabs">${tabs.map((tab) => `<a class="tab${tab.active ? ' is-active' : ''}" href="${e(tab.href || '#')}">${e(tab.label)}${tab.count != null ? `<span class="tab-count">${e(String(tab.count))}</span>` : ''}</a>`).join('')}</div>`;
}

function shell({ title, subtitle, body, active, nav, userName, roleLabel, actions, tabs, eyebrow, plain, live, owner, railItems: railOverride, brandName, brandSub, brandHref, brandMark }) {
  const key = railKey(active);
  const clinic = String(nav || '').match(/clinic=\d+/);
  const q = clinic ? '?' + clinic[0] : '';
  const railItems = railOverride || (owner ? OWNER_RAIL.concat(RAIL) : RAIL);
  const brand = {
    href: brandHref || '/dashboard',
    mark: brandMark || 'BS',
    name: brandName || 'Bot Studio',
    sub: brandSub || 'منصة بوت الواتساب',
  };
  const rail = railItems.map((item) => `<a class="rail-item${item.key === key ? ' is-active' : ''}${item.accent ? ' rail-accent' : ''}" href="${e(item.href + q)}">
      <span class="rail-ico">${ICON[item.icon] || ICON.grid}</span>
      <span class="rail-label">${e(item.label)}</span>
    </a>`).join('');

  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)} · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
${THEME_SCRIPT}
</head>
<body data-user="${e(userName || '')}"${live ? ` data-live-from="${e(live.from)}" data-live-to="${e(live.to)}"` : ''}>
<div class="app${plain ? ' app-plain' : ''}">
  ${plain ? '' : `<aside class="rail side">
    <a class="rail-brand" href="${e(brand.href)}" aria-label="${e(brand.name)}">
      <span class="rail-mark">${e(brand.mark)}</span>
      <span class="rail-brand-text"><strong>${e(brand.name)}</strong><small>${e(brand.sub)}</small></span>
    </a>
    <nav class="rail-nav">${rail}</nav>
    <div class="rail-foot">
      <span class="rail-avatar" title="${e(userName || '')}">${e(initials(userName))}<i class="rail-avatar-dot"></i></span>
      <span class="rail-who"><strong>${e(userName || 'المستخدم')}</strong><small>${e(roleLabel || '')}</small></span>
      <form method="post" action="/inbox/logout"><button class="rail-exit" type="submit" title="خروج" aria-label="خروج">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h9"/></svg>
      </button></form>
    </div>
  </aside>`}
  <main class="main">
    ${tabsBar(tabs)}
    <header class="page-head top">
      <div class="page-head-main">
        <span class="head-icon">${ICON[key === 'agents' ? 'bot' : (railItems.find((r) => r.key === key) || {}).icon] || ICON.grid}</span>
        <div class="page-head-text">
          <div class="eyebrow">${e(eyebrow || todayEyebrow())}</div>
          <h1>${e(title)}</h1>
          ${subtitle ? `<p class="page-sub">${e(subtitle)}</p>` : ''}
        </div>
      </div>
      <div class="page-head-actions">${live ? '<span class="live-stamp" data-live-stamp></span>' : ''}${viewControls()}<button class="bell" type="button" data-bell aria-label="الإشعارات" aria-haspopup="dialog">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/></svg>
        <span class="bell-count" data-bell-count hidden>0</span>
      </button>${actions || ''}</div>
    </header>
    <div class="content">${body}</div>
  </main>
</div>
<div class="sheet" id="notif-sheet" hidden>
  <div class="sheet-veil" data-notif-close></div>
  <aside class="sheet-panel" role="dialog" aria-modal="true" aria-label="الإشعارات">
    <header class="sheet-head">
      <div class="sheet-title"><strong>الإشعارات</strong><span class="muted" data-notif-headline></span></div>
      <button class="sheet-x" type="button" data-notif-close aria-label="إغلاق">×</button>
    </header>
    <div class="sheet-tools">
      <button class="btn btn-sm btn-ghost" type="button" data-notif-readall>تحديد الكل كمقروء</button>
      <a class="btn btn-sm btn-ghost" href="/notifications">الإعدادات</a>
    </div>
    <div class="sheet-body" data-notif-body><p class="muted">افتح الإشعارات لعرضها.</p></div>
  </aside>
</div>
<script src="/assets/app.js"></script>
<script src="/assets/notif.js"></script>
<script src="/assets/motion.js"></script>
${live ? '<script src="/assets/live.js"></script>' : ''}
</body>
</html>`;
}

function authShell({ title, subtitle, body }) {
  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)} · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
${THEME_SCRIPT}
</head>
<body class="auth-body">
  <div class="auth-card">
    <a class="brand brand-center" href="/">
      <span class="brand-mark">BS</span>
      <span class="brand-text"><strong>Bot Studio</strong><small>منصة بوت الواتساب</small></span>
    </a>
    <h1 class="auth-title">${e(title)}</h1>
    ${subtitle ? `<p class="auth-sub">${e(subtitle)}</p>` : ''}
    ${body}
  </div>
  <div class="auth-foot">${viewControls()}</div>
  <script src="/assets/app.js"></script>
  <script src="/assets/motion.js"></script>
</body>
</html>`;
}

function card({ title, desc, body, className, actions }) {
  return `<section class="card${className ? ' ' + className : ''}">
    ${title ? `<div class="card-head"><div><h2>${e(title)}</h2>${desc ? `<p>${e(desc)}</p>` : ''}</div><div>${actions || ''}</div></div>` : ''}
    <div class="card-body">${body}</div>
  </section>`;
}

// key ties the number to the metrics layer so the live refresh can update it
function stat(label, value, hint, key) {
  return `<div class="stat kpi">
    <div class="stat-label">${e(label)}</div>
    <div class="stat-value"${key ? ` data-live="${e(key)}"` : ''}${countAttr(value)}>${e(value)}</div>
    ${hint ? `<div class="stat-hint">${e(hint)}</div>` : ''}
  </div>`;
}

// The one-look band at the top of a page: 3 to 5 numbers, nothing else.
function band(items) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return '';
  return `<div class="band kpis">${list.map((item) => `<div class="stat kpi band-stat">
    <div class="stat-label">${e(item.label)}${item.unit ? `<span class="kpi-unit">${e(item.unit)}</span>` : ''}</div>
    <div class="stat-value"${item.liveKey ? ` data-live="${e(item.liveKey)}"` : ''}${countAttr(item.value)}>${e(item.value)}</div>
    ${item.delta ? `<div class="kpi-meta"><span class="kpi-delta is-${item.tone || 'flat'}">${e(item.delta)}</span>${item.prev != null ? `<span class="kpi-prev">عن السابق ${e(item.prev)}</span>` : ''}</div>` : ''}
  </div>`).join('')}</div>`;
}

// Main column plus a narrower side column, instead of rows stacked down the page.
function cols(main, side) {
  if (!side) return `<div class="cols cols-one"><div class="cols-main">${main}</div></div>`;
  return `<div class="cols"><div class="cols-main">${main}</div><div class="cols-side">${side}</div></div>`;
}

// A secondary block that folds to one line. The open state is remembered per
// user by the browser (see app.js), so it stays the way they left it.
function panel({ title, summary, body, key, open, action }) {
  return `<details class="panel" data-panel="${e(key || title)}"${open ? ' open' : ''}>
    <summary><span class="panel-title">${e(title)}</span>${summary ? `<span class="panel-sum">${e(summary)}</span>` : ''}${action || ''}</summary>
    <div class="panel-body">${body}</div>
  </details>`;
}

// A table that shows the top rows and sends the rest to its own page.
function topTable(headers, rows, emptyText, opts) {
  const options = opts || {};
  const list = (Array.isArray(rows) ? rows : [rows]).filter((row) => row && String(row).trim());
  if (!list.length) return `<div class="empty">${e(emptyText || 'لا يوجد شيء بعد.')}</div>`;
  const limit = options.limit || 3;
  const shown = list.slice(0, limit);
  const more = list.length > limit && options.href
    ? `<div class="more-row"><a class="btn btn-sm btn-ghost" href="${e(options.href)}">${e(options.label || 'عرض الكل')} (${e(String(list.length))})</a></div>`
    : (list.length > limit ? `<div class="more-row muted">و${e(String(list.length - limit))} غيرها في صفحتها</div>` : '');
  return table(headers, shown, emptyText) + more;
}

// A trend line for one metric across the period, drawn from the same series the
// number came from. No script: it is part of the page.
function sparkline(values, opts) {
  const options = opts || {};
  const nums = (values || []).map((v) => (v == null ? null : Number(v)));
  const real = nums.filter((v) => v != null);
  if (real.length < 2) return '<span class="kpi-spark is-empty" aria-hidden="true"></span>';
  const w = options.width || 104;
  const h = options.height || 26;
  const pad = 2;
  const max = Math.max.apply(null, real);
  const min = Math.min.apply(null, real);
  const span = max - min || 1;
  const step = (w - pad * 2) / Math.max(1, nums.length - 1);
  const points = nums.map((value, i) => {
    const v = value == null ? min : value;
    const x = pad + i * step;
    const y = h - pad - ((v - min) / span) * (h - pad * 2);
    return x.toFixed(1) + ',' + y.toFixed(1);
  });
  return '<svg class="kpi-spark" viewBox="0 0 ' + w + ' ' + h + '" width="' + w + '" height="' + h +
    '" aria-hidden="true"><polyline class="chart-line" points="' + points.join(' ') +
    '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>';
}

// One number, its unit, how it moved against the previous period, and its shape
// across the period. Every figure on the reports tab is one of these.
function kpi(spec) {
  const delta = spec.delta || '';
  const dir = delta.indexOf('▲') === 0 ? 'up' : delta.indexOf('▼') === 0 ? 'down' : 'flat';
  const goodWhenDown = spec.goodWhen === 'down';
  const tone = dir === 'flat' ? 'flat' : ((dir === 'up') !== goodWhenDown ? 'good' : 'bad');
  const live = (key, text, cls) => (key
    ? '<span class="' + cls + '" data-live="' + e(key) + '">' + e(text) + '</span>'
    : '<span class="' + cls + '">' + e(text) + '</span>');
  return `<div class="stat kpi">
    <div class="stat-label">${e(spec.label)}${spec.unit ? `<span class="kpi-unit">${e(spec.unit)}</span>` : ''}</div>
    <div class="stat-value"${spec.liveKey ? ` data-live="${e(spec.liveKey)}"` : ''}${countAttr(spec.value)}>${e(spec.value)}</div>
    <div class="kpi-meta">
      ${delta ? live(spec.deltaKey, delta, 'kpi-delta is-' + tone) : '<span class="kpi-delta is-flat">—</span>'}
      ${spec.prev != null ? `<span class="kpi-prev">عن الفترة السابقة ${live(spec.prevKey, spec.prev, 'kpi-prev-value')}</span>` : ''}
    </div>
    ${spec.series ? sparkline(spec.series) : ''}
    ${spec.hint ? `<div class="stat-hint">${e(spec.hint)}</div>` : ''}
  </div>`;
}

// A figure counts up from zero when it is a plain number; anything else (a
// dash, a date, an Arabic word) is printed as it is.
function countAttr(value) {
  const text = String(value == null ? '' : value).replace(/,/g, '');
  return /^\d+(\.\d+)?$/.test(text) ? ` data-count="${text}"` : '';
}

// A loading placeholder in the same shape as the content it stands in for, so a
// slow query shows structure instead of an empty box.
function skeleton(lines) {
  const n = Math.max(1, Number(lines) || 2);
  let out = '<div class="skeleton" aria-hidden="true">';
  for (let i = 0; i < n; i++) out += '<div class="sk-line' + (i === n - 1 ? ' is-short' : '') + '"></div>';
  return out + '</div>';
}

function badge(text, kind) {
  return `<span class="badge badge-${kind || 'muted'}">${e(text)}</span>`;
}

function field(label, inputHtml, hint) {
  return `<label class="field"><span class="field-label">${e(label)}</span>${inputHtml}${hint ? `<span class="field-hint">${e(hint)}</span>` : ''}</label>`;
}

function input(name, value, opts = {}) {
  return `<input class="input" type="${opts.type || 'text'}" name="${e(name)}" value="${e(value == null ? '' : value)}"${opts.placeholder ? ` placeholder="${e(opts.placeholder)}"` : ''}${opts.required ? ' required' : ''}${opts.step ? ` step="${e(opts.step)}"` : ''}${opts.min != null ? ` min="${e(opts.min)}"` : ''}${opts.max != null ? ` max="${e(opts.max)}"` : ''}>`;
}

function textarea(name, value, opts = {}) {
  return `<textarea class="input" name="${e(name)}" rows="${opts.rows || 3}"${opts.placeholder ? ` placeholder="${e(opts.placeholder)}"` : ''}>${e(value || '')}</textarea>`;
}

function select(name, options, value) {
  const opts = options.map((o) => {
    const val = typeof o === 'string' ? o : o.value;
    const label = typeof o === 'string' ? o : o.label;
    return `<option value="${e(val)}"${String(val) === String(value) ? ' selected' : ''}>${e(label)}</option>`;
  }).join('');
  return `<select class="input" name="${e(name)}">${opts}</select>`;
}

function checkbox(name, checked, label) {
  return `<label class="check"><input type="checkbox" name="${e(name)}" value="1"${checked ? ' checked' : ''}><span>${e(label)}</span></label>`;
}

function table(headers, rows, emptyText) {
  const list = Array.isArray(rows) ? rows : (rows ? [rows] : []);
  const clean = list.filter((row) => row && String(row).trim());
  if (!clean.length) return `<div class="empty">${e(emptyText || 'لا يوجد شيء بعد.')}</div>`;
  return `<div class="table-wrap"><table class="table">
    <thead><tr>${headers.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead>
    <tbody data-stagger>${clean.join('')}</tbody>
  </table></div>`;
}

// Stored timestamps are UTC; show them in the clinic's own timezone.
function stamp(value, timezone) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  const iso = text.includes('T') ? text : text.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  if (!ms) return text;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(ms));
    const get = (type) => (parts.find((x) => x.type === type) || {}).value || '';
    const hour = get('hour') === '24' ? '00' : get('hour');
    return get('year') + '-' + get('month') + '-' + get('day') + ' ' + hour + ':' + get('minute');
  } catch (err) {
    return text;
  }
}

function flash(req) {
  const msg = req.query.ok ? String(req.query.ok) : '';
  const err = req.query.err ? String(req.query.err) : '';
  if (!msg && !err) return '';
  return `<div class="toasts" aria-live="polite">
    ${err ? `<div class="toast toast-err">${e(err)}</div>` : ''}
    ${msg ? `<div class="toast toast-ok">${e(msg)}</div>` : ''}
  </div>`;
}

module.exports = { e, shell, authShell, card, stat, kpi, sparkline, band, cols, panel, topTable, badge, field, input, textarea, select, checkbox, table, flash, navLink, viewControls, skeleton, countAttr, ICON, stamp, RAIL, tabsBar };
