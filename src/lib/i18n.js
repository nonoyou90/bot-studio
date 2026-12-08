'use strict';
// English for the interface, Arabic for the work.
//
// The product is Arabic first: every screen is written in Arabic and the RTL
// layout is the one it was designed in. This file adds the second language for
// the frame of the app - the navigation, the buttons and the headings a person
// sees before they read a single patient's name - and the few screens that are
// fully translated below.
//
// A missing key is not an error: the Arabic stands, which is why a half
// translated screen still reads correctly instead of showing a placeholder.

const LANGS = ['ar', 'en'];
const COOKIE = 'bs-lang';

const EN = {
  // the doors
  'نظرة عامة': 'Overview',
  'المنشآت': 'Clinics',
  'الحجوزات': 'Bookings',
  'طلبات المراجعة': 'Review requests',
  'تذاكر الدعم': 'Support tickets',
  'طلبات الموقع': 'Site leads',
  'التحليلات': 'Analytics',
  'المحادثات': 'Conversations',
  'المرضى': 'Patients',
  'محرر البوت': 'Bot editor',
  'قواعد المعرفة': 'Knowledge',
  'القنوات': 'Channels',
  'الأتمتة': 'Automations',
  'الحملات': 'Campaigns',
  'الاشتراك': 'Subscription',
  'التقارير': 'Reports',
  'بحث شامل': 'Search',
  'الإعدادات': 'Settings',
  'تهيئة من موقعك': 'Set up from your site',
  'بوابة العميل': 'Customer portal',
  'التطبيق': 'App',
  'الإشعارات': 'Notifications',
  'قائمة الانتظار': 'Waitlist',
  'الشخصيات': 'Personas',
  'المساعد': 'Assistant',
  'لوحة المالك': 'Owner board',
  'تجربة البوت': 'Try the bot',
  'خروج': 'Sign out',

  // the frame
  'مالك المنصة': 'Platform owner',
  'مدير المنصة': 'Platform admin',
  'فريق العيادة': 'Clinic team',
  'المستخدم': 'User',
  'فاتح': 'Light',
  'داكن': 'Dark',
  'الوضع': 'Theme',
  'أضف للتطبيق': 'Install app',
  'الرئيسية': 'Home',
  'البوت': 'Bot',
  'بحث': 'Search',
  'المزيد': 'More',

  // bookings
  'المريض': 'Patient',
  'الخدمة': 'Service',
  'الطبيب': 'Doctor',
  'الموعد': 'Appointment',
  'السعر (ر.س)': 'Price (SAR)',
  'الحالة': 'Status',
  'حجوزات هذا الأسبوع': 'This week',
  'حجوزات الفلتر': 'Filtered bookings',
  'مؤكدة': 'Confirmed',
  'بانتظار التأكيد': 'Awaiting confirmation',
  'الإيراد المتوقع': 'Expected revenue',
  'حجز متكرر': 'Repeating booking',
  'قائمة': 'List',
  'يوم': 'Day',
  'ابحث باسم المريض أو الجوال…': 'Search by patient name or phone…',
  'كل الحالات': 'All statuses',
  'كل الأطباء': 'All doctors',
  'تطبيق': 'Apply',
  'عرض': 'Showing',

  // login
  'دخول العيادة': 'Clinic sign in',
  'الرقم التسلسلي': 'Serial',
  'الجوال': 'Phone',
  'دخول': 'Sign in',
};

// No cookie middleware in this app: the one cookie that matters is read here.
function cookieValue(req, name) {
  const header = String((req && req.headers && req.headers.cookie) || '');
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at === -1) continue;
    if (part.slice(0, at).trim() === name) return decodeURIComponent(part.slice(at + 1).trim());
  }
  return '';
}

function langOf(req) {
  const raw = cookieValue(req, COOKIE) || (req && req.cookies && req.cookies[COOKIE]) || '';
  return LANGS.indexOf(raw) !== -1 ? raw : 'ar';
}

function dirOf(lang) { return lang === 'en' ? 'ltr' : 'rtl'; }

function t(lang, arabic) {
  if (lang !== 'en') return arabic;
  return EN[arabic] || arabic;
}

// For markup that was built before the language was known (the navigation is
// built by each screen): swap the phrases this file knows, longest first, so
// «حجوزات هذا الأسبوع» is not half-replaced by «الحجوزات».
const KEYS = Object.keys(EN).sort((a, b) => b.length - a.length);
function html(lang, markup) {
  if (lang !== 'en' || !markup) return markup;
  let out = String(markup);
  for (const key of KEYS) out = out.split(key).join(EN[key]);
  return out;
}

module.exports = { LANGS, COOKIE, EN, langOf, dirOf, t, html };
