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
  'يحتاج تدخلك': 'Needs you',
  'لوحة التحكم': 'Overview',
  'واتساب المريض': 'Patient WhatsApp',
  'رجوع': 'Back',
  'محادثة': 'Conversation',
  'المحادثة': 'Conversation',
  'ردّك على المريض': 'Your reply to the patient',
  'الرد ينزل في نفس محادثة المريض على الموقع، ويتقفل طلب التحويل.': 'The reply lands in the patient chat and closes the handoff request.',
  'اكتب ردك للمريض...': 'Write your reply to the patient…',
  'أرسل الرد': 'Send reply',
  'تم (بدون رد)': 'Done (no reply)',
  'إعادة للبوت': 'Back to the bot',
  'ملخص التحويل': 'Handoff summary',
  'مفتوح': 'Open',
  'مقفول': 'Closed',
  'رد ما انرسل': 'replies not sent',
  'الاستقبال': 'Reception',
  'تحويل': 'Handoff',
  'زائر': 'Visitor',
  'محادثة بدون نص': 'Conversation with no text yet',
  'ما وصلت رسالة بعد': 'No message yet',
  'العيادة': 'Clinic',
  'كل العيادات': 'All clinics',
  'بحث بالاسم أو الجوال': 'Search by name or phone',
  'اسم المريض أو 05xxxxxxxx': 'Patient name or 05xxxxxxxx',
  'الدكتور': 'Doctor',
  'الخدمة': 'Service',
  'القناة': 'Channel',
  'كل القنوات': 'All channels',
  'مسح': 'Clear',
  'فلترة': 'Filters',
  'فلترة وبحث': 'Filter and search',
  'تعيين لي': 'Assign to me',
  'مسندة إلى': 'Assigned to',
  'مكتومة': 'Muted',
  'حتى': 'until',
  'ملف المريض': 'Patient record',
  'كتم ساعة': 'Mute 1 hour',
  'كتم لبكرة': 'Mute until tomorrow',
  'إلغاء الكتم': 'Unmute',
  'أضف لقائمة الانتظار': 'Add to waiting list',
  'تم. الدخول بعد كده بكلمة السر مع الرقم التسلسلي.': 'Done. From now on you sign in with your password and serial.',
  'قفلنا كل الجلسات. ادخل تاني بكلمة السر.': 'All sessions are signed out. Sign in again with your password.',
  'ما قدرنا نرسل الرد. اكتب نص أول.': "We couldn't send the reply. Write something first.",
  'وصل ردك على واتساب.': 'Your reply went out on WhatsApp.',
  'انحفظ الرد في المحادثة، بس ما انرسل على واتساب. السبب: ': 'The reply is saved in the conversation but did not go out on WhatsApp. Reason: ',
  'وصل ردك للمريض.': 'Your reply reached the patient.',
  'ما قدرنا نحدّث المحادثة.': "We couldn't update the conversation.",
  'تم تعليم المحادثة كمنتهية.': 'The conversation is marked done.',
  'ما قدرنا نرجّع المحادثة للبوت.': "We couldn't hand the conversation back to the bot.",
  'رجعت المحادثة للبوت.': 'The conversation went back to the bot.',
  'ما فيه تحويل في هذي المحادثة': 'This conversation has no handoff',
  'انحفظ ملخص التحويل': 'The handoff summary is saved',
  'ما فيه رقم جوال لهذا المريض': 'This patient has no phone number',
  'ما قدرنا نضيفه للقائمة': "We couldn't add them to the list",
  'انضاف لقائمة الانتظار. أول موعد يفضى بنعرضه عليه.': 'Added to the waiting list. The first opening gets offered to them.',
  'ما قدرنا نلغي هذا الموعد': "We couldn't cancel this booking",
  'انلغى الموعد، وانعرض على {n} من قائمة الانتظار': 'The booking is cancelled, and the slot was offered to {n} from the waiting list.',
  'رسالة': 'message',
  'البوت': 'Bot',
  'تم': 'Done',
  'الكل': 'All',
  'فلترة': 'Filter',
  'فلترة وبحث': 'Filter and search',
  'ما فيه محادثات في هذا التاب': 'No conversations in this tab',
  'جرّب تاب ثاني، أو امسح الفلاتر فوق.': 'Try another tab, or clear the filters above.',
  'عرض كل المحادثات': 'Show all conversations',
  'ما فيه فلتر — تعرض الكل': 'No filter, showing everything',
  'اخرج من كل الأجهزة': 'Sign out everywhere',
  'المريض': 'Patient',
  'آخر رسالة': 'Last message',
  'العيادة': 'Clinic',
  'القناة': 'Channel',
  'كل العيادات': 'All clinics',
  'واتساب': 'WhatsApp',
  'محادثة الموقع': 'Website chat',
  'دكتور محدد': 'One doctor',
  'خدمة محددة': 'One service',
  'المرضى': 'Patients',
  'محرر البوت': 'Bot editor',
  'قواعد المعرفة': 'Knowledge',
  'القنوات': 'Channels',
  'الأتمتة': 'Automations',
  'الحملات': 'Campaigns',
  'الاشتراك': 'Subscription',
  'ر.س': 'SAR',
  'السعر': 'Price',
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
  // the rail's own words, in full: a shorter key inside them would leave its
  // tail behind ("البوتات" turned into "Bot" plus two stray letters).
  'البوتات': 'Bots',
  'المرضى': 'Patients',
  'القنوات': 'Channels',
  'المساعد': 'Assistant',
  'المزيد': 'More',
  'المراجعة': 'Review',
  'الدعم': 'Support',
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
  'السجل': 'Open',
  'إلغاء': 'Cancel',
  'تأكيد': 'Confirm',
  'مؤكد': 'Confirmed',
  'معلّق': 'Pending',
  'معلق': 'Pending',
  'ملغى': 'Canceled',
  'لم يحضر': 'No-show',
  'مكتمل': 'Completed',
  'انتهى الحجز المبدئي': 'Hold expired',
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

const EN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// A clinic date, said the way an English reader says it: Tuesday, 8 December.
// The weekday only when the sentence needs it, so a range reads 5 – 11 December.
function dateEn(dateStr, withWeekday) {
  const parts = String(dateStr || '').split('-').map(Number);
  if (!parts[0] || !parts[1] || !parts[2]) return String(dateStr || '');
  const at = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const day = at.getUTCDate();
  const month = EN_MONTHS[parts[1] - 1];
  if (!withWeekday) return day + ' ' + month;
  return EN_WEEKDAYS[at.getUTCDay()] + ', ' + day + ' ' + month;
}

// 24-hour clock to the same clock a person reads: 10:00 AM.
function timeEn(hhmm) {
  const hit = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || '').trim());
  if (!hit) return String(hhmm || '');
  const h24 = Number(hit[1]);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return h12 + ':' + hit[2] + ' ' + (h24 < 12 ? 'AM' : 'PM');
}

function moneyUnit(lang) { return lang === 'en' ? 'SAR' : 'ر.س'; }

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

module.exports = { LANGS, COOKIE, EN, langOf, dirOf, t, html, dateEn, timeEn, moneyUnit };
