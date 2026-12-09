'use strict';

function e(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const i18n = require('../lib/i18n');

const THEME_SCRIPT = `<script>
(function(){try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);
var m=localStorage.getItem('bs-motion');
var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
document.documentElement.setAttribute('data-motion', (m==='off'||reduce)?'off':'on');
var r=localStorage.getItem('bs-rail');if(r==='collapsed')document.documentElement.setAttribute('data-rail','collapsed');}catch(e){}})();
</script>`;


const ICON = {
  app: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="6.5" y="2.5" width="11" height="19" rx="2.6"/><path d="M10.6 18.4h2.8"/></svg>',
  grid: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  panel: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>',
  chat: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M4 12l16-7-6.2 16-2.3-6.3z"/><path d="M11.5 14.7L20 5"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  bot: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3.5V7"/><path d="M9 11.6h.01M15 11.6h.01"/><path d="M9.5 15.4h5"/></svg>',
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
  clock: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.2"/><path d="M12 7.5V12l3 2"/></svg>',
  hourglass: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h10M7 21h10"/><path d="M8 3v3.2c0 1.2.6 2.2 1.6 3L12 11l2.4-1.8c1-.8 1.6-1.8 1.6-3V3"/><path d="M8 21v-3.2c0-1.2.6-2.2 1.6-3L12 13l2.4 1.8c1 .8 1.6 1.8 1.6 3V21"/></svg>',
  megaphone: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4a1.5 1.5 0 0 0 1.5 1.5H8l7 4V6.5l-7 4H5.5A1.5 1.5 0 0 0 4 10z"/><path d="M18 9.5a3 3 0 0 1 0 5"/><path d="M8 15.5V19"/></svg>',
  building: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V6.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2V21"/><path d="M15 10h3a2 2 0 0 1 2 2v9"/><path d="M3 21h18"/><path d="M7.5 8.5h4M7.5 12h4M7.5 15.5h4"/></svg>',
  stethoscope: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v5a3.5 3.5 0 0 0 7 0V3"/><path d="M9.5 11.5v3a4.5 4.5 0 0 0 9 0v-2"/><circle cx="18.5" cy="10.5" r="2"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 9.5h18"/><circle cx="17" cy="14.5" r="1.2"/></svg>',
  gear: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 3.2v2.2M12 18.6v2.2M4.9 7.4l1.9 1.1M17.2 15.5l1.9 1.1M4.9 16.6l1.9-1.1M17.2 8.5l1.9-1.1"/></svg>',
  history: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.6-5.9"/><path d="M4 4.5V9h4.5"/><path d="M12 8v4.3l3 1.8"/></svg>',
  link: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5L11 7.5"/><path d="M14 10.5a3.5 3.5 0 0 0-5 0L6.5 13a3.5 3.5 0 0 0 5 5L13 16.5"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
  swap: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>',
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

// The rail reads in three groups: what the clinic runs every day, the bot
// itself, and the doors at the bottom. A group is a label and a gap, nothing
// more; the screens did not move.
const RAIL = [
  { key: 'dashboard', href: '/dashboard', label: 'لوحة التحكم', short: 'الرئيسية', icon: 'home', group: 'ops' },
  { key: 'inbox', href: '/inbox', label: 'المحادثات', short: 'المحادثات', icon: 'inbox', group: 'ops' },
  { key: 'customers', href: '/customers', label: 'المرضى', short: 'المرضى', icon: 'users', group: 'ops' },
  { key: 'search', href: '/search', label: 'بحث', short: 'بحث', icon: 'search', group: 'ops' },
  { key: 'agents', href: '/bot', label: 'البوتات', short: 'البوت', icon: 'bot', group: 'bot' },
  { key: 'connections', href: '/channels', label: 'القنوات', short: 'القنوات', icon: 'plug', group: 'bot' },
  { key: 'assistant', href: '/assistant', label: 'المساعد', short: 'المساعد', icon: 'spark', accent: true, group: 'bot' },
  { key: 'pages', href: '/pages', label: 'المزيد', short: 'المزيد', icon: 'list', group: 'settings' },
];
const RAIL_GROUPS = [
  { key: 'platform', label: 'المنصة' },
  { key: 'ops', label: 'التشغيل' },
  { key: 'bot', label: 'البوت' },
  { key: 'settings', label: 'الإعدادات' },
];

// The owner's rail carries the console's own screens: its overview, every clinic, every clinic's
// appointments, the queue of changes waiting on a decision, support, and the
// numbers across all of them. A clinic's staff never see these.
const OWNER_RAIL = [
  { key: 'admin', href: '/admin', label: 'نظرة عامة', short: 'نظرة عامة', icon: 'grid', group: 'platform' },
  { key: 'businesses', href: '/businesses', label: 'المنشآت', short: 'المنشآت', icon: 'home', group: 'platform' },
  { key: 'bookings', href: '/bookings', label: 'الحجوزات', short: 'الحجوزات', icon: 'book', group: 'platform' },
  { key: 'review', href: '/review', label: 'طلبات المراجعة', short: 'المراجعة', icon: 'panel', group: 'platform' },
  { key: 'tickets', href: '/tickets', label: 'تذاكر الدعم', short: 'الدعم', icon: 'mail', group: 'platform' },
  { key: 'analytics', href: '/analytics', label: 'التحليلات', short: 'التحليلات', icon: 'chart', group: 'platform' },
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
  portal: 'pages', admin: 'admin', new: 'admin', plans: 'admin', backup: 'admin',
  integrations: 'integrations',
};

function railKey(active) {
  return ACTIVE_TO_RAIL[active] || 'pages';
}

function initials(name) {
  // A name that already carries bidi isolates would hand its first character to
  // the initials, and an invisible isolate draws nothing at all.
  const parts = String(name || '').replace(/[\u2066-\u2069]/g, '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'BS';
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}

function todayEyebrow() {
  try {
    return new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', {
      weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Riyadh',
    }).format(new Date());
  } catch (err) {
    return '';
  }
}

// The phone has one bar on every screen, and it is the same five items
// everywhere: the clinic's owner opens this on his phone far more than on a
// laptop, and two different bars read as two products stapled together. What
// is not in the five lives behind المزيد, which lists every screen.
const PHONE_NAV = [
  { section: 'home', href: '/dashboard', label: 'الرئيسية', icon: 'home' },
  { section: 'chats', href: '/inbox', label: 'المحادثات', icon: 'inbox' },
  { section: 'bookings', href: '/bookings', label: 'الحجوزات', icon: 'book' },
  { section: 'bot', href: '/bot', label: 'البوت', icon: 'bot' },
  { section: 'more', href: '/pages', label: 'المزيد', icon: 'list' },
];

// Which of the five a screen belongs to. Anything not named here is «المزيد»,
// which is where every other screen is reachable from.
const PHONE_SECTION = {
  dashboard: 'home', home: 'home',
  inbox: 'chats',
  bookings: 'bookings',
  bot: 'bot', agents: 'bot', knowledge: 'bot', personas: 'bot', automations: 'bot',
};

function phoneSection(active) {
  return PHONE_SECTION[railKey(active)] || 'more';
}

function tabsBar(tabs) {
  if (!tabs || !tabs.length) return '';
  return `<div class="tabs">${tabs.map((tab) => `<a class="tab${tab.active ? ' is-active' : ''}" href="${e(tab.href || '#')}">${e(tab.label)}${tab.count != null ? `<span class="tab-count">${e(String(tab.count))}</span>` : ''}</a>`).join('')}</div>`;
}

function shell({ title, subtitle, subtitleHtml, body, active, nav, userName, roleLabel, actions, tabs, eyebrow, plain, live, owner, lang, railItems: railOverride, railClinic, brandName, brandSub, brandHref, brandMark }) {
  const language = i18n.LANGS.indexOf(lang) !== -1 ? lang : 'ar';
  const dir = i18n.dirOf(language);
  if (language === 'en') {
    // The frame speaks English: the doors, the page heading and the person's
    // role. What the clinic wrote itself - names, services, patients - stays as
    // it was written.
    // The clinic's own names are isolated first, so the swap below leaves them
    // alone and the browser keeps their words in the right order.
    title = i18n.isolateArabic(title);
    subtitle = i18n.isolateArabic(subtitle);
    userName = i18n.isolateArabic(userName);
    nav = i18n.html(language, nav);
    title = i18n.html(language, title);
    subtitle = i18n.html(language, subtitle);
    // The role is interface text, not something the clinic wrote: translate it
    // first, then isolate whatever is still Arabic (a role someone typed).
    roleLabel = i18n.isolateArabic(i18n.t(language, roleLabel));
    // «مالك المنصة» is the name the product gives the console owner, so it is
    // translated when the dictionary knows it; a person's own name is not in the
    // dictionary and stays exactly as written.
    userName = i18n.t(language, userName);
    tabs = (tabs || []).map((tab) => Object.assign({}, tab, { label: i18n.html(language, tab.label) }));
  }
  const key = railKey(active);
  const clinic = String(nav || '').match(/clinic=\d+/);
  const q = clinic ? '?' + clinic[0] : '';
  const railItems = railOverride || (owner ? OWNER_RAIL.concat(RAIL) : RAIL);
  const brand = {
    href: brandHref || '/dashboard',
    mark: brandMark || 'BS',
    name: brandName || 'Bot Studio',
    sub: brandSub || (language === 'en' ? 'The WhatsApp bot platform' : 'منصة بوت الواتساب'),
  };
  const labelOf = (item) => i18n.t(language, item.label) || item.label;
  const railLink = (item) => `<a class="rail-item${item.key === key ? ' is-active' : ''}${item.accent ? ' rail-accent' : ''}" href="${e(item.href + q)}" title="${e(labelOf(item))}">
      <span class="rail-ico">${ICON[item.icon] || ICON.grid}</span>
      <span class="rail-label">${e(labelOf(item))}</span>
    </a>`;
  const rail = RAIL_GROUPS.map((group) => {
    const items = railItems.filter((item) => (item.group || 'ops') === group.key);
    if (!items.length) return '';
    return `<div class="rail-group"><span class="rail-group-label">${e(i18n.t(language, group.label))}</span>${items.map(railLink).join('')}</div>`;
  }).join('');
  // The foot of the rail belongs to the clinic, not to a nameless user chip: its
  // own name, and how much of the plan it has used, so the answer is one glance
  // away on every screen.
  const clinicCard = (() => {
    const info = railClinic || {};
    const name = info.name || userName || '';
    // On the console there is no clinic: the person row below already says who
    // this is, so a card built from the same name is the same card twice.
    if (!name || name === userName) return '';
    const usage = info.usage && info.usage.limit ? info.usage : null;
    const pct = usage ? Math.max(2, Math.min(100, Math.round((usage.used / usage.limit) * 100))) : 0;
    return `<div class="rail-clinic">
      <span class="rail-clinic-mark">${e(initials(name).slice(0, 1))}</span>
      <span class="rail-clinic-text"><strong>${e(i18n.isolateArabic(name))}</strong><small>${e(i18n.html(language, info.meta || ''))}</small></span>
    </div>${usage ? `<div class="rail-usage">
      <div class="rail-usage-line"><span>${e(i18n.t(language, 'رسائل الشهر'))}</span><b>${e(String(usage.used))} / ${e(String(usage.limit))}</b></div>
      <div class="rail-usage-bar"><i style="inline-size:${pct}%"></i></div>
    </div>` : ''}`;
  })();

  return `<!doctype html>
<html lang="${language}" dir="${dir}" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#0E7C86">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Bot Studio">
<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png">
<title>${e(title)} · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
${THEME_SCRIPT}
</head>
<body data-user="${e(userName || '')}"${live ? ` data-live-from="${e(live.from)}" data-live-to="${e(live.to)}"` : ''}>
<div class="app${plain ? ' app-plain' : ''}">
  ${plain ? '' : `<aside class="rail side">
    <div class="rail-head">
      <a class="rail-brand" href="${e(brand.href)}" aria-label="${e(brand.name)}">
        <span class="rail-mark">${e(brand.mark)}</span>
        <span class="rail-brand-text"><strong>${e(brand.name)}</strong><small>${e(brand.sub)}</small></span>
      </a>
      <button class="rail-collapse" type="button" data-rail-toggle aria-label="${e(i18n.t(language, 'طيّ القائمة'))}" aria-pressed="false" title="${e(i18n.t(language, 'طيّ القائمة'))}">
        ${ICON.panel}
      </button>
    </div>
    <nav class="rail-nav" aria-label="${e(i18n.t(language, 'التنقل'))}">${i18n.html(language, rail)}</nav>
    <div class="rail-foot">
      ${clinicCard}
      <div class="rail-user">
        <span class="rail-avatar" title="${e(userName || '')}">${e(initials(userName).slice(0, 1))}<i class="rail-avatar-dot"></i></span>
        <span class="rail-who"><strong>${e(userName || i18n.t(language, 'المستخدم'))}</strong><small>${e(i18n.t(language, roleLabel || ''))}</small></span>
        <form method="post" action="/inbox/logout"><button class="rail-exit" type="submit" title="${e(i18n.t(language, 'خروج'))}" aria-label="${e(i18n.t(language, 'خروج'))}">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h9"/></svg>
        </button></form>
      </div>
    </div>
  </aside>`}
  ${plain ? '' : `<nav class="phone-nav" aria-label="${e(i18n.t(language, 'التنقل'))}">${i18n.html(language, PHONE_NAV.map((item) => `<a class="phone-item${item.section === phoneSection(active) ? ' is-active' : ''}" href="${e(item.href)}">
    <span class="phone-ico">${ICON[item.icon] || ICON.grid}</span>
    <span class="phone-label">${e(item.label)}</span>
  </a>`).join(''))}</nav>`}
  <main class="main">
    ${tabsBar(tabs)}
    <header class="page-head top">
      <div class="page-head-main">
        <span class="head-icon">${ICON[key === 'agents' ? 'bot' : (railItems.find((r) => r.key === key) || {}).icon] || ICON.grid}</span>
        <div class="page-head-text">
          <div class="eyebrow">${e(eyebrow || (language === 'en' ? i18n.dateEn(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date()), true) : todayEyebrow()))}</div>
          <h1>${e(title)}</h1>
          ${subtitle || subtitleHtml ? `<p class="page-sub">${subtitleHtml || e(subtitle)}</p>` : ''}
        </div>
      </div>
      <div class="page-head-actions">${live ? '<span class="live-stamp" data-live-stamp></span>' : ''}${plain ? '' : `<button class="hdr-search" type="button" data-palette-open aria-label="${e(i18n.t(language, 'بحث في المنصة'))}">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4 4"/></svg>
        <span class="hdr-search-text">${e(i18n.t(language, 'بحث'))}</span>
        <kbd class="hdr-kbd">⌘K</kbd>
      </button>`}${langSwitch(language)}${i18n.html(language, viewControls())}<button class="bell install-door" type="button" data-install hidden aria-label="أضف التطبيق على جوالك">
        ${ICON.app}<span class="install-door-text">${e(i18n.t(language, 'أضف للتطبيق'))}</span>
      </button><button class="bell" type="button" data-bell aria-label="الإشعارات" aria-haspopup="dialog">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/></svg>
        <span class="bell-count" data-bell-count hidden>0</span>
      </button>${actions || ''}</div>
    </header>
    <div class="content">${body}</div>
  </main>
</div>
<div class="sheet" id="notif-sheet" hidden>
  <div class="sheet-veil" data-notif-close></div>
  <aside class="sheet-panel" role="dialog" aria-modal="true" aria-label="${e(i18n.t(language, 'الإشعارات'))}">
    <header class="sheet-head">
      <div class="sheet-title"><strong>${e(i18n.t(language, 'الإشعارات'))}</strong><span class="muted" data-notif-headline></span></div>
      <button class="sheet-x" type="button" data-notif-close aria-label="${e(i18n.t(language, 'إغلاق'))}">×</button>
    </header>
    <div class="sheet-tools">
      <button class="btn btn-sm btn-ghost" type="button" data-notif-readall>${e(i18n.t(language, 'تحديد الكل كمقروء'))}</button>
      <a class="btn btn-sm btn-ghost" href="/notifications/inbox">${e(i18n.t(language, 'كل الإشعارات'))}</a>
      <a class="btn btn-sm btn-ghost" href="/notifications">${e(i18n.t(language, 'الإعدادات'))}</a>
    </div>
    <div class="sheet-body" data-notif-body><p class="muted">${e(i18n.t(language, 'افتح الإشعارات لعرضها.'))}</p></div>
  </aside>
</div>
${plain ? '' : `<div class="palette" id="palette" hidden>
  <div class="palette-veil" data-palette-close></div>
  <div class="palette-box" role="dialog" aria-modal="true" aria-label="${e(i18n.t(language, 'بحث في المنصة'))}">
    <div class="palette-field">
      <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.4"/><path d="M16 16l4 4"/></svg>
      <input class="palette-input" type="text" data-palette-input autocomplete="off" placeholder="${e(i18n.t(language, 'اكتب اسم الشاشة'))}" aria-label="${e(i18n.t(language, 'بحث في المنصة'))}">
      <button class="palette-x" type="button" data-palette-close aria-label="${e(i18n.t(language, 'إغلاق'))}">Esc</button>
    </div>
    <div class="palette-list" data-palette-list>
      ${railItems.map((item) => `<a class="palette-item" href="${e(item.href + q)}" data-palette-item data-label="${e(labelOf(item))}"${item.key === key ? ' data-active="1"' : ''}>
        <span class="palette-ico">${ICON[item.icon] || ICON.grid}</span>
        <span class="palette-text">${e(labelOf(item))}</span>
        <span class="palette-hint">${e(i18n.t(language, (RAIL_GROUPS.find((g) => g.key === (item.group || 'ops')) || {}).label || ''))}</span>
      </a>`).join('')}
      <p class="palette-empty" data-palette-empty hidden>${e(i18n.t(language, 'ما فيه نتيجة بهذا الاسم.'))}</p>
    </div>
  </div>
</div>`}
<script src="/assets/app.js"></script>
<script src="/assets/chart.js"></script>
<script src="/assets/notif.js"></script>
<script src="/assets/install.js"></script>
<script src="/assets/motion.js"></script>
${live ? '<script src="/assets/live.js"></script>' : ''}
</body>
</html>`;
}

// The sign-in screens are one shape: the form on the reading side, and the
// product's own numbers on a deep teal panel beside it. A route that has real
// numbers to show passes them as `aside`; a route that does not still gets the
// headline and the quote, never invented figures.

// One control, two languages: the interface follows the person, the data does
// not. It posts the page it came from so the switch lands where they were.
function langSwitch(lang) {
  const other = lang === 'en' ? 'ar' : 'en';
  const label = lang === 'en' ? 'ع' : 'EN';
  return `<form class="lang-switch" method="post" action="/lang">
      <input type="hidden" name="lang" value="${other}">
      <button type="submit" aria-label="${lang === 'en' ? 'العربية' : 'English'}">${label}</button>
    </form>`;
}

function authShell({ title, subtitle, body, aside, lang, demo }) {
  const language = i18n.LANGS.indexOf(lang) !== -1 ? lang : 'ar';
  const a = aside || {};
  const health = a.health || null;
  const series = health && Array.isArray(health.series) ? health.series : [];
  const peak = series.length ? Math.max.apply(null, series.concat([1])) : 1;
  const bars = series.map((value) => `<span style="height:${Math.max(8, Math.round((Number(value) / peak) * 100))}%"></span>`).join('');
  const readings = (a.readings || []).filter(Boolean).map((item) => `<div class="side-reading"><b>${e(String(item.value))}</b><small>${e(item.label)}</small></div>`).join('');
  const quote = a.quote ? `<p class="side-quote">${e(a.quote.text)}${a.quote.by ? `<b>${e(a.quote.by)}</b>` : ''}</p>` : '';
  const panel = a.headline ? `<aside class="auth-side">
    <div class="auth-side-top">
      <a class="auth-side-brand" href="/">
        <span class="rail-mark">BS</span>
        <span class="rail-brand-text"><strong>Bot Studio</strong><small style="color:#9DBEC3">${language === 'en' ? 'The WhatsApp bot platform' : 'منصة بوت الواتساب'}</small></span>
      </a>
      <span>${e(a.version || 'لوحة الإدارة')}</span>
    </div>
    <div class="auth-side-body">
      <h2>${e(a.headline)}</h2>
      ${a.lead ? `<p class="lead">${e(a.lead)}</p>` : ''}
      ${health ? `<div class="side-card">
        <div class="side-card-top"><span>${e(health.label || 'صحة المنصة')}</span><span>${e(health.period || '')}</span></div>
        <div class="side-score"><b>${e(String(health.value))}${e(health.unit || '')}</b>${health.chip ? `<span class="side-chip">${e(health.chip)}</span>` : ''}</div>
        ${bars ? `<div class="side-bars" aria-hidden="true">${bars}</div>` : ''}
      </div>` : ''}
      ${readings ? `<div class="side-readings">${readings}</div>` : ''}
      ${quote}
    </div>
  </aside>` : '';
  // Only the two login doors carry the demo strip: a demo notice on a signup or
  // reset page would be noise, and on a live install the function returns ''.
  const demoStrip = demo ? require('../lib/demoStrip').strip(language) : '';
  return `<!doctype html>
<html lang="${language}" dir="${i18n.dirOf(language)}" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#0E7C86">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Bot Studio">
<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png">
<title>${e(title)} · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
${THEME_SCRIPT}
</head>
<body class="auth-body${panel ? '' : ' auth-plain'}">
  <main class="auth-main">
    ${demoStrip}
    <a class="brand auth-brand" href="/">
      <span class="brand-mark">BS</span>
      <span class="brand-text"><strong>Bot Studio</strong><small>${language === 'en' ? 'The WhatsApp bot platform' : 'منصة بوت الواتساب'}</small></span>
    </a>
    <div class="auth-inner">
      <h1 class="auth-title">${e(title)}</h1>
      ${subtitle ? `<p class="auth-sub">${e(subtitle)}</p>` : ''}
      ${body}
    </div>
    <div class="auth-foot"><span></span>${i18n.html(language, viewControls())}</div>
  </main>
  ${panel}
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
    ${item.delta ? `<div class="kpi-meta"><span class="kpi-delta is-${item.tone || 'flat'}">${e(item.delta)}</span>${item.prev != null ? `<span class="kpi-prev">${e(item.prevLabel || 'عن السابق')} ${e(item.prev)}</span>` : ''}</div>` : ''}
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
      ${spec.prev != null ? `<span class="kpi-prev">${e(spec.prevLabel || 'عن الفترة السابقة')} ${live(spec.prevKey, spec.prev, 'kpi-prev-value')}</span>` : ''}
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
  return `<input class="input" type="${opts.type || 'text'}" name="${e(name)}" value="${e(value == null ? '' : value)}"${opts.placeholder ? ` placeholder="${e(opts.placeholder)}"` : ''}${opts.required ? ' required' : ''}${opts.step ? ` step="${e(opts.step)}"` : ''}${opts.min != null ? ` min="${e(opts.min)}"` : ''}${opts.max != null ? ` max="${e(opts.max)}"` : ''}${opts.dir ? ` dir="${e(opts.dir)}"` : ''}>`;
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

// A time a person types in Arabic: hour, minute and ص/م, in the product's own
// controls. The route keeps reading the same 24-hour "HH:MM" string from a
// hidden field, so no handler changes and no value is lost in translation.
function timeAr(name, value, lang) {
  const en = lang === 'en';
  const raw = String(value == null ? '' : value).trim();
  const hit = /^(\d{1,2}):(\d{2})/.exec(raw);
  const blank = !hit;
  const h24 = hit ? Math.min(23, Number(hit[1])) : 9;
  const mm = hit ? Math.min(59, Number(hit[2])) : 0;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const hours = [];
  for (let h = 1; h <= 12; h += 1) hours.push(h);
  const minutes = [];
  for (let m = 0; m < 60; m += 5) minutes.push(m);
  if (mm % 5) minutes.push(mm);
  minutes.sort((a, b) => a - b);
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return `<span class="tin" data-tin>
      <input type="hidden" name="${e(name)}" value="${blank ? '' : pad(h24) + ':' + pad(mm)}">
      <select class="tin-s tin-h" aria-label="${en ? 'Hour' : 'الساعة'}">${blank ? '<option value="">—</option>' : ''}${hours.map((h) => `<option value="${h}"${!blank && h === h12 ? ' selected' : ''}>${h}</option>`).join('')}</select>
      <b class="tin-c">:</b>
      <select class="tin-s tin-m" aria-label="${en ? 'Minute' : 'الدقيقة'}">${blank ? '<option value="">—</option>' : ''}${minutes.map((m) => `<option value="${m}"${!blank && m === mm ? ' selected' : ''}>${pad(m)}</option>`).join('')}</select>
      <select class="tin-s tin-p" aria-label="${en ? 'Morning or evening' : 'صباحًا أو مساءً'}">${blank ? '<option value="">—</option>' : ''}<option value="am"${!blank && h24 < 12 ? ' selected' : ''}>${en ? 'AM' : 'ص'}</option><option value="pm"${!blank && h24 >= 12 ? ' selected' : ''}>${en ? 'PM' : 'م'}</option></select>
    </span>`;
}

// A date a person picks in Arabic: day, month by its Arabic name, year. The
// route still reads the same ISO "YYYY-MM-DD" string from a hidden field.
const AR_MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const EN_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function dateAr(name, value, lang) {
  const en = lang === 'en';
  const months = en ? EN_MONTH_NAMES : AR_MONTH_NAMES;
  const raw = String(value == null ? '' : value).trim();
  const hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  const blank = !hit;
  const y = hit ? Number(hit[1]) : 0;
  const m = hit ? Number(hit[2]) : 0;
  const d = hit ? Number(hit[3]) : 0;
  const thisYear = new Date().getFullYear();
  const years = [];
  for (let k = thisYear - 1; k <= thisYear + 3; k += 1) years.push(k);
  if (y && years.indexOf(y) === -1) years.push(y);
  years.sort((a, b) => a - b);
  const pad = (n) => (n < 10 ? '0' + n : String(n));
  return `<span class="din" data-din>
      <input type="hidden" name="${e(name)}" value="${blank ? '' : y + '-' + pad(m) + '-' + pad(d)}">
      <select class="tin-s din-d" aria-label="${en ? 'Day' : 'اليوم'}">${blank ? '<option value="">—</option>' : ''}${Array.from({ length: 31 }, (_, i) => i + 1).map((day) => `<option value="${day}"${!blank && day === d ? ' selected' : ''}>${day}</option>`).join('')}</select>
      <select class="tin-s din-m" aria-label="${en ? 'Month' : 'الشهر'}">${blank ? '<option value="">—</option>' : ''}${months.map((label, i) => `<option value="${i + 1}"${!blank && i + 1 === m ? ' selected' : ''}>${label}</option>`).join('')}</select>
      <select class="tin-s din-y" aria-label="${en ? 'Year' : 'السنة'}">${blank ? '<option value="">—</option>' : ''}${years.map((yy) => `<option value="${yy}"${!blank && yy === y ? ' selected' : ''}>${yy}</option>`).join('')}</select>
    </span>`;
}

function checkbox(name, checked, label) {
  return `<label class="check"><input type="checkbox" name="${e(name)}" value="1"${checked ? ' checked' : ''}><span>${e(label)}</span></label>`;
}

// Every cell carries its column's header, so a row built as a table can stack
// into a card on a narrow screen without the screen passing anything extra. The
// label is only read by the narrow rules; nothing on the page changes because
// of it. A cell that is already labelled keeps its own.
function stampCells(rowHtml, headers) {
  let index = 0;
  return String(rowHtml).replace(/<td(\s[^>]*)?>([\s\S]*?)<\/td>/g, (match, attrs, content) => {
    const label = headers[index++];
    let at = attrs || '';
    if (label !== undefined && String(label).trim() !== '' && !/\bdata-label=/.test(at)) {
      at += ' data-label="' + e(String(label)) + '"';
    }
    // A long value is cut with an ellipsis on a wide screen, so it carries the
    // whole thing in the title: the eye reads the start, the hover reads it all.
    const plain = String(content).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!/\btitle=/.test(at) && plain.length > 18) at += ' title="' + e(plain) + '"';
    return '<td' + at + '>' + content + '</td>';
  });
}

function table(headers, rows, emptyText) {
  const list = Array.isArray(rows) ? rows : (rows ? [rows] : []);
  const clean = list.filter((row) => row && String(row).trim());
  if (!clean.length) return `<div class="empty">${e(emptyText || 'لا يوجد شيء بعد.')}</div>`;
  return `<div class="table-wrap"><table class="table">
    <thead><tr>${headers.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead>
    <tbody data-stagger>${clean.map((row) => stampCells(row, headers)).join('')}</tbody>
  </table></div>`;
}

// Stored timestamps are UTC; show them in the clinic's own timezone.
// A date the way the rest of the app says it: today and yesterday by name, the
// last week by how many days ago, older ones as a day and an Arabic month. Times
// keep the clock the schedules use, with ص and م.
const AR_MONTHS_SHORT = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
// One numeral system across the product, the one WhatsApp prints and the one
// every Gulf dashboard beside it prints: Western digits in Arabic text. This
// helper stays so the call sites keep their meaning; it no longer rewrites the
// digits, because two systems on one screen was the defect.
function arDigits(value) {
  return String(value == null ? '' : value);
}
function whenAr(value, timezone) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  const iso = text.includes('T') ? text : text.replace(' ', 'T') + 'Z';
  const ms = Date.parse(iso);
  if (!ms) return text;
  const tz = timezone || 'Asia/Riyadh';
  const dayOf = (at) => new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(at);
  const day = dayOf(new Date(ms));
  const today = dayOf(new Date());
  const diff = Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z')) / 86400000);
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(ms));
  const [hh, mm] = clock.split(':').map(Number);
  const suffix = hh < 12 ? 'ص' : 'م';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  const at = h12 + ':' + String(mm).padStart(2, '0') + ' ' + suffix;
  if (diff === 0) return 'اليوم ' + at;
  if (diff === 1) return 'أمس ' + at;
  if (diff > 1 && diff <= 6) return 'قبل ' + arDigits(diff) + ' أيام';
  const [year, month, date] = day.split('-').map(Number);
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return arDigits(date) + ' ' + AR_MONTHS_SHORT[month - 1] + (sameYear ? '' : ' ' + arDigits(year));
}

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
  // A result message is written by the route before the page knows its
  // language, so it is translated here, where the request does.
  const lang = i18n.langOf(req);
  const msg = req.query.ok ? i18n.htmlSafe(lang, String(req.query.ok)) : '';
  const err = req.query.err ? i18n.htmlSafe(lang, String(req.query.err)) : '';
  if (!msg && !err) return '';
  return `<div class="toasts" aria-live="polite">
    ${err ? `<div class="toast toast-err">${e(err)}</div>` : ''}
    ${msg ? `<div class="toast toast-ok">${e(msg)}</div>` : ''}
  </div>`;
}

/* ---------------------------------------------------------------------------
   Direction A components. Built once here so every screen draws the same thing
   the same way: the stat card, the sparkline with its area and last dot, the
   line chart with its grid and tooltip, the attention rows, the activity rows
   and the bar list.
   --------------------------------------------------------------------------- */

let seq = 0;
function uid(prefix) { seq += 1; return prefix + seq; }

// A thin line, the area under it fading to nothing, and a dot on the last
// point. The fill is what makes it read as designed rather than charted.
function spark(series, opts) {
  const nums = (series || []).map((v) => (v == null ? 0 : Number(v)));
  if (nums.length < 2) return '';
  const w = 220, h = 44, pad = 4, top = 8;
  const max = Math.max.apply(null, nums.concat([1]));
  const step = (w - pad * 2) / (nums.length - 1);
  const pts = nums.map((v, i) => [pad + i * step, h - pad - (v / max) * (h - pad - top)]);
  const line = pts.map((pt, i) => (i ? 'L' : 'M') + pt[0].toFixed(1) + ' ' + pt[1].toFixed(1)).join(' ');
  const area = line + ' L' + pts[pts.length - 1][0].toFixed(1) + ' ' + h + ' L' + pts[0][0].toFixed(1) + ' ' + h + ' Z';
  const id = uid('spark');
  const last = pts[pts.length - 1];
  return '<div class="spark"><svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true">' +
    '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="var(--accent)" stop-opacity=".22"/>' +
    '<stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>' +
    '<path d="' + area + '" fill="url(#' + id + ')"/>' +
    '<path d="' + line + '" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) + '" r="2.6" fill="var(--accent)"/>' +
    '</svg></div>';
}

// One stat card: icon, label, the number, a delta chip, one muted line, and the
// sparkline flush to the card's lower edge.
function statCard(o) {
  const d = o.delta || null;
  const arrow = d && d.tone !== 'flat'
    ? (d.tone === 'good'
      ? '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V3"/><path d="M3 6l3-3 3 3"/></svg>'
      : '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v6"/><path d="M3 6l3 3 3-3"/></svg>')
    : '';
  // The number and the chip share one line, the chip to the number's left, the
  // way the reference draws it. The note and the sparkline sit under them.
  return '<article class="stat-card">' +
    '<div class="stat-top"><span class="stat-ico" aria-hidden="true">' + (ICON[o.icon] || ICON.grid) + '</span>' +
    '<span class="stat-label">' + e(o.label) + '</span></div>' +
    '<div class="stat-line">' +
    '<div class="stat-num"' + (o.liveKey ? ' data-live="' + e(o.liveKey) + '"' : '') + countAttr(o.value) + '>' + e(String(o.value)) +
    (o.unit ? '<small>' + e(o.unit) + '</small>' : '') + '</div>' +
    (d ? '<span class="delta is-' + e(d.tone) + '">' + arrow + e(d.text) + '</span>' : '') +
    '</div>' +
    (o.note ? '<p class="stat-note">' + e(o.note) + '</p>' : '') +
    (o.series && o.series.length > 1 ? spark(o.series) : '') +
    '</article>';
}

// The line chart: soft area under the line, dashed gridlines, a dot on the last
// point, and a dark tooltip pill that follows the pointer along the line.
function areaChart(series, opts) {
  const options = opts || {};
  const rows = (series || []).map((pt) => ({ day: String(pt.day || ''), value: Number(pt.value || 0) }));
  if (rows.length < 2) return `<p class="muted">${options.lang === 'en' ? 'Not enough data to draw this yet.' : 'ما فيه بيانات كافية للرسم بعد.'}</p>`;
  const width = 700, height = options.height || 200, padX = 16, top = 18, bottom = 30;
  const max = Math.max.apply(null, rows.map((r) => r.value).concat([1]));
  const step = (width - padX * 2) / (rows.length - 1);
  const yOf = (v) => top + (1 - v / max) * (height - top - bottom);
  const pts = rows.map((r, i) => ({ x: padX + i * step, y: yOf(r.value), day: r.day, value: r.value }));
  const line = pts.map((pt, i) => (i ? 'L' : 'M') + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1)).join(' ');
  const base = height - bottom;
  const area = line + ' L' + pts[pts.length - 1].x.toFixed(1) + ' ' + base + ' L' + pts[0].x.toFixed(1) + ' ' + base + ' Z';
  const id = uid('area');
  const grid = [0, 0.5, 1].map((frac) => {
    const y = (top + (1 - frac) * (height - top - bottom)).toFixed(1);
    return '<line x1="' + padX + '" y1="' + y + '" x2="' + (width - padX) + '" y2="' + y + '" stroke="var(--line)" stroke-width="1" stroke-dasharray="3 5"/>';
  }).join('');
  const labels = pts.map((pt, i) => (i % 2 === 0 || i === pts.length - 1
    ? '<text x="' + pt.x.toFixed(1) + '" y="' + (height - 10) + '" font-size="9.5" fill="var(--muted-2)" text-anchor="middle" font-family="Inter">'
      + (options.lang === 'en'
        ? (() => { const full = i18n.dateEn(pt.day, false).split(' '); return e(full[0]) + ' ' + e(String(full[1] || '').slice(0, 3)); })()
        : e(pt.day.slice(8, 10)) + '/' + e(pt.day.slice(5, 7)))
      + '</text>'
    : '')).join('');
  const hits = pts.map((pt, i) => '<circle class="chart-hit" data-i="' + i + '" cx="' + pt.x.toFixed(1) + '" cy="' + pt.y.toFixed(1) + '" r="11" fill="transparent"/>').join('');
  const points = JSON.stringify(pts.map((pt) => ({ label: pt.day, value: pt.value })));
  const last = pts[pts.length - 1];
  return '<div class="chart" data-chart data-points="' + e(points) + '">' +
    '<svg viewBox="0 0 ' + width + ' ' + height + '" width="100%" height="' + height + '" preserveAspectRatio="none" role="img" aria-label="' + e(options.label || '') + '">' +
    '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0%" stop-color="var(--accent)" stop-opacity=".20"/>' +
    '<stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>' +
    grid +
    '<path d="' + area + '" fill="url(#' + id + ')"/>' +
    '<path d="' + line + '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="' + last.x.toFixed(1) + '" cy="' + last.y.toFixed(1) + '" r="3.2" fill="var(--accent)"/>' +
    labels + hits +
    '</svg><div class="chart-tip" hidden></div></div>';
}

// Number badge, bold title, one muted line, the action, a chevron.
function attention(rows) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return '<p class="muted" style="padding:var(--s4) var(--s5)">ما فيه شي يحتاج انتباهك الآن.</p>';
  return '<div class="attn-list">' + list.map((row) => '<div class="attn-row">' +
    '<span class="attn-num' + (row.clear ? ' is-clear' : '') + '">' + e(String(row.n == null ? '' : row.n)) + '</span>' +
    '<a class="attn-text" href="' + e(row.href || '#') + '"><b>' + e(row.title) + '</b>' +
    (row.why ? '<small>' + e(row.why) + '</small>' : '') + '</a>' +
    (row.action ? '<span class="attn-act">' + row.action + '</span>' : '') +
    '<a class="attn-chev" href="' + e(row.href || '#') + '" aria-label="' + e(row.title) + '">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></a>' +
    '</div>').join('') + '</div>';
}

// Icon tile, the sentence, an optional pill, the time.
function activity(rows) {
  const list = (rows || []).filter(Boolean);
  if (!list.length) return '<p class="muted">ما فيه نشاط بعد.</p>';
  return '<div class="act-list">' + list.map((row) => {
    const inner = '<span class="act-ico" aria-hidden="true">' + (ICON[row.icon] || ICON.chat) + '</span>' +
      '<span class="act-main"><b>' + e(row.title) + '</b>' + (row.sub ? '<small>' + e(row.sub) + '</small>' : '') + '</span>' +
      (row.pill ? badge(row.pill.text, row.pill.tone) : '') +
      (row.time ? '<span class="act-time">' + e(row.time) + '</span>' : '');
    return row.href ? '<a class="act-row" href="' + e(row.href) + '">' + inner + '</a>' : '<div class="act-row">' + inner + '</div>';
  }).join('') + '</div>';
}

// The head line's readings: a label, a number that carries weight, an optional
// unit, and an optional chip for the change against yesterday. One line, no
// boxes — the same strip the home screen prints under the greeting.
// A signed number has to keep its sign on the side it was written on: inside an
// RTL line, "-26" otherwise paints as "26-" and reads as a different number.
function deltaText(text) {
  const raw = String(text);
  if (/[\u0600-\u06FF]/.test(raw) || !/[0-9]/.test(raw)) return e(raw);
  return '<bdi dir="ltr">' + e(raw) + '</bdi>';
}

function readings(items) {
  const list = (items || []).filter(Boolean);
  if (!list.length) return '';
  return '<div class="readings">' + list.map((item) => '<span class="reading">' +
    '<span class="reading-label">' + e(item.label) + '</span>' +
    '<b' + (item.key ? ' data-live="' + e(item.key) + '"' : '') + (item.count != null ? ' data-count="' + e(String(item.count)) + '"' : '') + '>' + e(String(item.value)) + '</b>' +
    (item.unit ? '<span class="reading-unit">' + e(item.unit) + '</span>' : '') +
    (item.delta ? '<span class="reading-delta is-' + e(item.delta.tone) + '">' + deltaText(item.delta.text) + '</span>' : '') +
    '</span>').join('') + '</div>';
}

// Label, one thin bar, the number. No grid, no axis.
function bars(items, opts) {
  const options = opts || {};
  const list = (items || []).filter(Boolean);
  if (!list.length) return '<p class="muted">ما فيه بيانات بعد.</p>';
  const max = Math.max.apply(null, list.map((i) => Number(i.value) || 0).concat([1]));
  return '<div class="bars">' + list.map((item) => '<div class="bar-row">' +
    '<span class="bar-label">' + e(item.label) +
    (options.note && item.note ? '<small>' + e(item.note) + '</small>' : '') + '</span>' +
    '<span class="bar-track"><span class="bar-fill" style="width:' + Math.max(3, Math.round((Number(item.value) / max) * 100)) + '%"></span></span>' +
    '<span class="bar-num">' + e(String(item.value)) + '</span>' +
    '</div>').join('') + '</div>';
}


module.exports = { e, shell, authShell, whenAr, arDigits, readings, card, stat, kpi, sparkline, band, cols, panel, spark, statCard, areaChart, attention, activity, bars, topTable, badge, field, input, textarea, select, checkbox, timeAr, dateAr, table, flash, navLink, viewControls, skeleton, countAttr, ICON, stamp, RAIL, tabsBar };
