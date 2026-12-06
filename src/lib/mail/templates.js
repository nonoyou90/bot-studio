'use strict';
// The four messages the clinic sends, in Arabic. Each one renders twice: plain
// text for every client, and a small RTL HTML alternative for the ones that can
// show it. No images, no tracking pixels, no external assets.

function e(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function shell(biz, title, lines, footer) {
  biz = biz || {};
  const rows = lines.map((line) => `<p style="margin:0 0 10px">${e(line)}</p>`).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(title)}</title></head>
<body style="margin:0;padding:24px;background:#f4f6f7;font-family:'Segoe UI',Tahoma,Arial,sans-serif">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e3e8ea;border-radius:14px;padding:24px">
<div style="font-size:15px;font-weight:700;color:#0f172a;margin-bottom:16px">${e(biz.name)}</div>
${rows}
<div style="margin-top:18px;padding-top:14px;border-top:1px solid #eef2f4;font-size:12px;color:#7a8794">${e(footer || '')}</div>
</div></body></html>`;
}

function bizOf(data) {
  return (data && data.business) || { name: 'Bot Studio' };
}

function confirmation(data) {
  const b = data.booking || {};
  const lines = [
    `أهلاً ${data.patientName || b.patient_name || ''}،`,
    'تم تأكيد موعدك:',
    `الخدمة: ${b.service_name}`,
    `الدكتور: ${b.doctor_name}`,
    `الموعد: ${b.when_label}`,
    `السعر: ${b.price_label}`,
    `رقم الحجز: ${b.id}`,
    `المكان: ${bizOf(data).address || bizOf(data).city || ''}`,
    'لو ما تقدر تحضر، كلمنا قبل الموعد عشان نعطي المكان لغيرك.',
  ];
  return {
    subject: `تأكيد موعدك في ${bizOf(data).name} — ${b.when_label || ''}`,
    text: lines.join('\n'),
    html: shell(bizOf(data), 'تأكيد موعد', lines, data.footer),
  };
}

function reminder(data) {
  const b = data.booking || {};
  const lines = [
    `تذكير بموعدك ${data.lead_label || 'بكرة'}:`,
    `الخدمة: ${b.service_name}`,
    `الدكتور: ${b.doctor_name}`,
    `الموعد: ${b.when_label}`,
    `رقم الحجز: ${b.id}`,
    'ننتظرك.',
  ];
  return {
    subject: `تذكير بموعدك في ${bizOf(data).name} — ${b.when_label || ''}`,
    text: lines.join('\n'),
    html: shell(bizOf(data), 'تذكير بموعد', lines, data.footer),
  };
}

function cancellation(data) {
  const b = data.booking || {};
  const lines = [
    'تم إلغاء موعدك:',
    `الخدمة: ${b.service_name}`,
    `الموعد: ${b.when_label}`,
    `رقم الحجز: ${b.id}`,
    'لو تبغى موعد ثاني، رد على هذي الرسالة أو كلمنا.',
  ];
  return {
    subject: `إلغاء موعدك في ${bizOf(data).name}`,
    text: lines.join('\n'),
    html: shell(bizOf(data), 'إلغاء موعد', lines, data.footer),
  };
}

function passwordReset(data) {
  const lines = [
    'طلبت تغيير كلمة المرور لحسابك.',
    'افتح الرابط التالي خلال ساعة، وبتقدر تحدد كلمة مرور جديدة:',
    String(data.link || ''),
    'لو ما طلبت هذا، تجاهل الرسالة وكلمة مرورك تبقى كما هي.',
  ];
  return {
    subject: `إعادة تعيين كلمة المرور — ${bizOf(data).name}`,
    text: lines.join('\n'),
    html: shell(bizOf(data), 'إعادة تعيين كلمة المرور', lines, data.footer),
  };
}

// The clinic's own copy. This is not a confirmation and is never worded like one:
// it is the front desk being told that a booking exists.
function clinicNotification(data) {
  const b = data.booking || {};
  const lines = [
    'حجز جديد مؤكد:',
    `المريض: ${b.patient_name || data.patientName || ''}`,
    `الجوال: ${b.patient_phone || ''}`,
    `الخدمة: ${b.service_name || ''}`,
    `الدكتور: ${b.doctor_name || ''}`,
    `الموعد: ${b.when_label || ''}`,
    `السعر: ${b.price_label || ''}`,
    `رقم الحجز: ${b.id || ''}`,
    `المصدر: ${b.source_label || b.source || ''}`,
  ];
  return {
    subject: `حجز جديد — ${b.when_label || ''} — ${b.service_name || ''}`,
    text: lines.join('\n'),
    html: shell(bizOf(data), 'حجز جديد', lines, data.footer),
  };
}

// The button on the settings screen. It says what it is: a test, sent because
// someone pressed a button, carrying the time it was sent.
function testMessage(data) {
  const lines = [
    'هذي رسالة تجريبية من Bot Studio.',
    `أُرسلت إلى ${data.to || ''} في ${data.at || ''}.`,
    'إذا وصلتك، فإعدادات البريد عند العيادة شغالة: التأكيدات والتذكيرات بتوصل بنفس الطريقة.',
  ];
  return {
    subject: `رسالة تجريبية — ${bizOf(data).name}`,
    text: lines.join('\n'),
    html: shell(bizOf(data), 'رسالة تجريبية', lines, data.footer),
  };
}

const RENDERERS = {
  booking_confirmation: confirmation,
  booking_reminder: reminder,
  booking_cancelled: cancellation,
  password_reset: passwordReset,
  clinic_new_booking: clinicNotification,
  test_message: testMessage,
};

function render(kind, data) {
  const fn = RENDERERS[kind];
  if (!fn) throw new Error('unknown_template:' + kind);
  return fn(data || {});
}

module.exports = { render, kinds: Object.keys(RENDERERS) };
