'use strict';
const i18n = require('./i18n');
const moneyLib = require('./money');
// One booking's own record.
//
// Every change that touched an appointment is written by the code that made the
// change, into booking_events, with who did it and why. This module turns those
// rows into something a receptionist reads: what happened, in Arabic, newest
// first. It never reconstructs history from the booking row, because the row
// only knows how things ended up, not how they got there.

const { e, whenAr } = require('../views/layout');
const { formatDateAr, formatTimeAr } = require('./time');

// The kinds the code writes. A kind with no label here would reach the desk as a
// code, so the test suite refuses any kind this table does not know.
const KINDS = {
  created: { label: 'أُنشئ الحجز', tone: 'ok' },
  confirmed: { label: 'تأكيد الحجز', tone: 'ok' },
  rescheduled: { label: 'نُقل الموعد', tone: 'warn' },
  edited: { label: 'تعديل بيانات الحجز', tone: 'warn' },
  cancelled: { label: 'إلغاء الحجز', tone: 'dgr' },
  released: { label: 'تحرير حجز معلّق', tone: 'neu' },
  notice_sent: { label: 'وصل المريض التنبيه', tone: 'ok' },
  notice_failed: { label: 'ما وصل المريض التنبيه', tone: 'dgr' },
  conflict_acknowledged: { label: 'اعتُبر التعارض مقصودًا', tone: 'neu' },
  conflict_resolved: { label: 'حُلّ تعارض بإلغاء حجز', tone: 'neu' },
  hours_changed: { label: 'ساعات الطبيب تغيّرت', tone: 'warn' },
  leave_added: { label: 'يوم إجازة للطبيب', tone: 'warn' },
  doctor_inactive: { label: 'الطبيب صار موقوفًا', tone: 'warn' },
  reminder_sent: { label: 'أُرسل تذكير الموعد', tone: 'ok' },
  reminder_failed: { label: 'ما انرسل تذكير الموعد', tone: 'dgr' },
  followup_sent: { label: 'أُرسلت متابعة بعد الزيارة', tone: 'ok' },
  review_sent: { label: 'أُرسل طلب تقييم', tone: 'ok' },
  no_show_message_sent: { label: 'أُرسلت رسالة إعادة الحجز', tone: 'ok' },
  no_show: { label: 'لم يحضر الموعد', tone: 'dgr' },
};

const TONE_CHIP = { ok: 'ok', warn: 'warn', dgr: 'dgr', neu: 'neu' };

const SOURCE_AR = {
  api: 'من نظام خارجي',
  chat: 'محادثة واتساب',
  whatsapp: 'محادثة واتساب',
  manual: 'إدخال يدوي من العيادة',
  desk: 'الاستقبال',
  portal: 'بوابة العيادة',
  demo: 'بيانات تجريبية',
  kapso: 'محادثة واتساب',
  waitlist: 'قائمة الانتظار',
  staff: 'الاستقبال',
  'chat-ai': 'محادثة واتساب',
};

const STATUS_AR = {
  confirmed: { label: 'مؤكد', chip: 'ok' },
  pending: { label: 'معلّق', chip: 'warn' },
  cancelled: { label: 'ملغى', chip: 'dgr' },
  canceled: { label: 'ملغى', chip: 'dgr' },
  no_show: { label: 'لم يحضر', chip: 'dgr' },
  completed: { label: 'مكتمل', chip: 'neu' },
  released: { label: 'انتهى الحجز المبدئي', chip: 'neu' },
};


// The record page speaks the screen's language; the clinic's own names inside
// the lines stay as the clinic wrote them.
const EN_TIMELINE = {
  "أُنشئ الحجز": "Booking created",
  "تأكيد الحجز": "Booking confirmed",
  "نُقل الموعد": "Appointment moved",
  "تعديل بيانات الحجز": "Booking details edited",
  "إلغاء الحجز": "Booking cancelled",
  "تحرير حجز معلّق": "Held booking released",
  "وصل المريض التنبيه": "Patient got the notice",
  "ما وصل المريض التنبيه": "Patient did not get the notice",
  "اعتُبر التعارض مقصودًا": "Conflict marked intended",
  "حُلّ تعارض بإلغاء حجز": "Conflict settled by cancelling one side",
  "ساعات الطبيب تغيّرت": "Doctor hours changed",
  "يوم إجازة للطبيب": "Doctor day off",
  "الطبيب صار موقوفًا": "Doctor paused",
  "أُرسل تذكير الموعد": "Appointment reminder sent",
  "ما انرسل تذكير الموعد": "Reminder not sent",
  "أُرسلت متابعة بعد الزيارة": "Follow-up sent after the visit",
  "أُرسل طلب تقييم": "Review request sent",
  "أُرسلت رسالة إعادة الحجز": "Rebooking message sent",
  "لم يحضر الموعد": "Patient did not show",
  "من نظام خارجي": "From an outside system",
  "محادثة واتساب": "WhatsApp conversation",
  "إدخال يدوي من العيادة": "Entered by hand at the clinic",
  "الاستقبال": "Reception",
  "بوابة العيادة": "Clinic portal",
  "بيانات تجريبية": "Demo data",
  "قائمة الانتظار": "Waitlist",
  "مؤكد": "Confirmed",
  "معلّق": "Pending",
  "ملغى": "Cancelled",
  "لم يحضر": "No-show",
  "مكتمل": "Completed",
  "انتهى الحجز المبدئي": "The hold ended",
  "تحديث على الحجز": "Booking update",
  "غير معروف": "Unknown",
  "النظام": "System",
  "تلقائي": "automatic",
  "الخدمة": "Service",
  "الطبيب": "Doctor",
  "الموعد": "Appointment",
  "جوال المريض": "Patient mobile",
  "السعر": "Price",
  "المصدر": "Source",
  "رابط المريض": "Patient link",
  "يلغي أو يأجل بنفسه": "They cancel or postpone it themselves",
  "هذا اللي وصله في رسالة التأكيد. يفتح الموعد ويقدر يلغي أو يأجل من نفس الصفحة، من غير ما يسجّل دخول.": "This is what the patient got in the confirmation. They open the appointment and can cancel or postpone from that page without signing in.",
  "ما فيه عنوان عام مضبوط للمنصة، فما نقدر نبني رابط للمريض. اضبطه من ": "No public address is set for the platform, so we cannot build a patient link. Set it from ",
  "صفحة القنوات": "the channels page",
  "، وبعدها بيوصل الرابط مع كل تأكيد.": ", and from then on the link goes out with every confirmation.",
  "ما فيه تحديثات مسجّلة على هذا الحجز": "No updates recorded on this booking",
  "أول تحديث ينكتب هنا لحظة ما يصير، باسم اللي سواه ووقته.": "The first update is written here the moment it happens, with who did it and when.",
  "حجز": "Booking",
  "سجل الحجز": "Booking record",
  "تحديثًا · الأحدث أولًا": "updates · newest first",
  "كل سطر ينكتب لحظة ما يصير، باسم اللي سواه ووقته وسببه. ما ينحذف ولا ينعدّل.": "Every line is written the moment it happens, with who did it, when and why. Nothing is deleted or edited."
};
const en_ = (lang) => lang === 'en';
const L = (lang, text) => (en_(lang) ? (EN_TIMELINE[text] || text) : text);

function labelOf(kind, lang) {
  const k = KINDS[kind];
  return L(lang, k ? k.label : 'تحديث على الحجز');
}

function toneOf(kind) {
  const k = KINDS[kind];
  return k ? k.tone : 'neu';
}

function knownKind(kind) {
  return Object.prototype.hasOwnProperty.call(KINDS, kind);
}

function sourceAr(source, lang) {
  return L(lang, SOURCE_AR[String(source || '')] || 'غير معروف');
}

function statusAr(status, lang) {
  const found = STATUS_AR[String(status || '')] || { label: String(status || '—'), chip: 'neu' };
  return { label: L(lang, found.label), chip: found.chip };
}

// One line of the record. The kind is the headline, the detail is the sentence
// the person who acted would say, and the name is whose name it is.
function lineHtml(row, tz, lang) {
  const tone = toneOf(row.kind);
  const auto0 = row.actor_kind === 'system' || !row.actor;
  const who = auto0 ? L(lang, 'النظام') : row.actor;
  const auto = row.actor_kind === 'system' || !row.actor;
  // A provider code travels with the sentence for the technician, not for the
  // receptionist: it sits after the words, small and quiet.
  const text = String(row.detail || '');
  const tail = /^(.*?)\s\(([A-Za-z0-9_.:-]+)\)$/.exec(text);
  const detail = text
    ? `<div class="brec-detail">${e(tail ? tail[1] : text)}${tail ? `<span class="brec-code" dir="ltr">${e(tail[2])}</span>` : ''}</div>`
    : '';
  return `<li class="brec-item brec-${tone}">
    <span class="brec-dot"></span>
    <div class="brec-main">
      <div class="brec-top"><b>${e(labelOf(row.kind, lang))}</b>
        <span class="chip ${TONE_CHIP[tone] || 'neu'}">${e(who)}${auto ? ' · ' + e(L(lang, 'تلقائي')) : ''}</span></div>
      ${detail}
      <div class="brec-meta">${e(en_(lang) ? i18n.dateEn(String(row.created_at || '').slice(0, 10)) + ' · ' + i18n.timeEn(String(row.created_at || '').slice(11, 16)) : whenAr(row.created_at, tz))}</div>
    </div>
  </li>`;
}

function page(opts) {
  const o = opts || {};
  const row = o.row || {};
  const biz = o.biz || {};
  const tz = biz.timezone || 'Asia/Riyadh';
  const events = Array.isArray(o.events) ? o.events : [];
  const lang = o.lang || 'ar';
  const status = statusAr(row.status, lang);
  const start = String(row.start_at || '');
  const when = start
    ? (en_(lang) ? `${i18n.dateEn(start.slice(0, 10))} · ${i18n.timeEn(start.slice(11, 16))}` : `${formatDateAr(start.slice(0, 10))} · ${formatTimeAr(start.slice(11, 16))}`)
    : '—';

  const facts = [
    [L(lang, 'الخدمة'), row.service_name || '—'],
    [L(lang, 'الطبيب'), row.doctor_name || '—'],
    [L(lang, 'الموعد'), when],
    [L(lang, 'جوال المريض'), row.patient_phone || '—'],
    [L(lang, 'السعر'), moneyLib.unset(row.price) ? (en_(lang) ? 'Not set' : 'ما تحدد') : moneyLib.fmt(row.price, biz.currency, lang)],
    [L(lang, 'المصدر'), sourceAr(row.source, lang)],
  ];

  const factsHtml = `<div class="panel-list">${facts.map(([label, value]) => `<div class="panel-row">
      <b>${e(label)}</b><span class="v"${/^[0-9+][0-9+\-\s]*$/.test(String(value)) ? ' dir="ltr"' : ''}>${e(value)}</span>
    </div>`).join('')}</div>`;

  // The link the patient holds. Shown to the desk so a lost message can be
  // re-sent, and so an unset public address is visible instead of silent.
  const manageLink = String(o.manageLink || '');
  const changeable = ['confirmed', 'pending'].includes(String(row.status || ''));
  const linkCard = !changeable ? '' : `<section class="card" style="margin-top:var(--s5)">
    <div class="card-h"><h3>${L(lang, 'رابط المريض')}</h3><span class="sub">${L(lang, 'يلغي أو يأجل بنفسه')}</span></div>
    <div class="card-b">${manageLink
      ? `<input class="in" dir="ltr" readonly value="${e(manageLink)}" onclick="this.select()">
         <p class="muted tiny" style="margin:8px 0 0">${L(lang, 'هذا اللي وصله في رسالة التأكيد. يفتح الموعد ويقدر يلغي أو يأجل من نفس الصفحة، من غير ما يسجّل دخول.')}</p>`
      : `<p class="muted tiny" style="margin:0">${L(lang, 'ما فيه عنوان عام مضبوط للمنصة، فما نقدر نبني رابط للمريض. اضبطه من ')}<a href="/channels">${L(lang, 'صفحة القنوات')}</a>${L(lang, '، وبعدها بيوصل الرابط مع كل تأكيد.')}</p>`}
    </div>
  </section>`;

  const list = events.length
    ? `<ul class="brec">${events.map((ev) => lineHtml(ev, tz, lang)).join('')}</ul>`
    : `<div class="empty"><b>${L(lang, 'ما فيه تحديثات مسجّلة على هذا الحجز')}</b><p>${L(lang, 'أول تحديث ينكتب هنا لحظة ما يصير، باسم اللي سواه ووقته.')}</p></div>`;

  return `<section class="card">
    <div class="card-h"><h3>${e(row.patient_name || L(lang, 'حجز'))}</h3>
      <span class="sub"><span class="chip ${status.chip}"><span class="d"></span>${e(status.label)}</span> · ${en_(lang) ? 'booking' : 'حجز'} #${e(String(row.id || ''))}</span></div>
    <div class="card-b">${factsHtml}</div>
  </section>

  <section class="card" style="margin-top:var(--s5)">
    <div class="card-h"><h3>${L(lang, 'سجل الحجز')}</h3><span class="sub">${e(i18n.counted(lang, events.length, 'update', ['update', 'updates']))} · ${L(lang, 'الأحدث أولًا')}</span></div>
    <div class="card-b">${list}</div>
    <div class="card-f">${L(lang, 'كل سطر ينكتب لحظة ما يصير، باسم اللي سواه ووقته وسببه. ما ينحذف ولا ينعدّل.')}</div>
  </section>

  ${linkCard}`;
}

module.exports = { KINDS, SOURCE_AR, STATUS_AR, labelOf, toneOf, knownKind, sourceAr, statusAr, lineHtml, page };
