'use strict';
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
  conflict_acknowledged: { label: 'اعتُبر التعارض مقصوداً', tone: 'neu' },
  conflict_resolved: { label: 'حُلّ تعارض بإلغاء حجز', tone: 'neu' },
  hours_changed: { label: 'ساعات الطبيب تغيّرت', tone: 'warn' },
  leave_added: { label: 'يوم إجازة للطبيب', tone: 'warn' },
  doctor_inactive: { label: 'الطبيب صار موقوفاً', tone: 'warn' },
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

function labelOf(kind) {
  const k = KINDS[kind];
  return k ? k.label : 'تحديث على الحجز';
}

function toneOf(kind) {
  const k = KINDS[kind];
  return k ? k.tone : 'neu';
}

function knownKind(kind) {
  return Object.prototype.hasOwnProperty.call(KINDS, kind);
}

function sourceAr(source) {
  return SOURCE_AR[String(source || '')] || 'غير معروف';
}

function statusAr(status) {
  return STATUS_AR[String(status || '')] || { label: String(status || '—'), chip: 'neu' };
}

// One line of the record. The kind is the headline, the detail is the sentence
// the person who acted would say, and the name is whose name it is.
function lineHtml(row, tz) {
  const tone = toneOf(row.kind);
  const who = row.actor_kind === 'system' || !row.actor ? 'النظام' : row.actor;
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
      <div class="brec-top"><b>${e(labelOf(row.kind))}</b>
        <span class="chip ${TONE_CHIP[tone] || 'neu'}">${e(who)}${auto ? ' · تلقائي' : ''}</span></div>
      ${detail}
      <div class="brec-meta">${e(whenAr(row.created_at, tz))}</div>
    </div>
  </li>`;
}

function page(opts) {
  const o = opts || {};
  const row = o.row || {};
  const biz = o.biz || {};
  const tz = biz.timezone || 'Asia/Riyadh';
  const events = Array.isArray(o.events) ? o.events : [];
  const status = statusAr(row.status);
  const start = String(row.start_at || '');
  const when = start ? `${formatDateAr(start.slice(0, 10))} · ${formatTimeAr(start.slice(11, 16))}` : '—';

  const facts = [
    ['الخدمة', row.service_name || '—'],
    ['الطبيب', row.doctor_name || '—'],
    ['الموعد', when],
    ['جوال المريض', row.patient_phone || '—'],
    ['السعر', String(Number(row.price || 0)) + ' ر.س'],
    ['المصدر', sourceAr(row.source)],
  ];

  const factsHtml = `<div class="panel-list">${facts.map(([label, value]) => `<div class="panel-row">
      <b>${e(label)}</b><span class="v"${/^[0-9+]/.test(String(value)) ? ' dir="ltr"' : ''}>${e(value)}</span>
    </div>`).join('')}</div>`;

  // The link the patient holds. Shown to the desk so a lost message can be
  // re-sent, and so an unset public address is visible instead of silent.
  const manageLink = String(o.manageLink || '');
  const changeable = ['confirmed', 'pending'].includes(String(row.status || ''));
  const linkCard = !changeable ? '' : `<section class="card" style="margin-top:var(--s5)">
    <div class="card-h"><h3>لينك المريض</h3><span class="sub">يلغي أو يأجل بنفسه</span></div>
    <div class="card-b">${manageLink
      ? `<input class="in" dir="ltr" readonly value="${e(manageLink)}" onclick="this.select()">
         <p class="muted tiny" style="margin:8px 0 0">هذا اللي وصله في رسالة التأكيد. يفتح الموعد ويقدر يلغي أو يأجل من نفس الصفحة، من غير ما يسجّل دخول.</p>`
      : `<p class="muted tiny" style="margin:0">ما فيه عنوان عام مضبوط للمنصة، فما نقدر نبني لينك للمريض. اضبطه من <a href="/channels">صفحة القنوات</a>، وبعدها بيوصل اللينك مع كل تأكيد.</p>`}
    </div>
  </section>`;

  const list = events.length
    ? `<ul class="brec">${events.map((ev) => lineHtml(ev, tz)).join('')}</ul>`
    : `<div class="empty"><b>ما فيه تحديثات مسجّلة على هذا الحجز</b><p>أول تحديث ينكتب هنا لحظة ما يصير، باسم اللي سواه ووقته.</p></div>`;

  return `<section class="card">
    <div class="card-h"><h3>${e(row.patient_name || 'حجز')}</h3>
      <span class="sub"><span class="chip ${status.chip}"><span class="d"></span>${e(status.label)}</span> · حجز #${e(String(row.id || ''))}</span></div>
    <div class="card-b">${factsHtml}</div>
  </section>

  <section class="card" style="margin-top:var(--s5)">
    <div class="card-h"><h3>سجل الحجز</h3><span class="sub">${e(String(events.length))} تحديثاً · الأحدث أولاً</span></div>
    <div class="card-b">${list}</div>
    <div class="card-f">كل سطر ينكتب لحظة ما يصير، باسم اللي سواه ووقته وسببه. ما ينحذف ولا ينعدّل.</div>
  </section>

  ${linkCard}`;
}

module.exports = { KINDS, SOURCE_AR, STATUS_AR, labelOf, toneOf, knownKind, sourceAr, statusAr, lineHtml, page };
