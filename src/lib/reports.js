'use strict';
// Reports, straight from the database. Every number here comes from the one
// metrics layer, so the reports page, the dashboard and the decisions board can
// never disagree. Nothing is estimated; when the window is too thin we say so.

const metrics = require('./metrics');

const CHANNEL_LABEL = { chat: 'الموقع', whatsapp: 'واتساب', web: 'الموقع' };

function dayIn(ts, timezone) {
  return metrics.dayOf(ts, timezone);
}

function hourIn(ts, timezone) {
  return metrics.hourOf(ts, timezone);
}

// The window the report opens on: the last span days, and the coming week.
// A report that stops at today reads as empty on the first day a clinic uses
// it, because every booking it has taken is still ahead of it.
const AHEAD_DAYS = 7;
function defaultRange(days) {
  const span = days || 30;
  const now = new Date();
  const from = new Date(now.getTime() - (span - 1) * 86400000);
  const to = new Date(now.getTime() + AHEAD_DAYS * 86400000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

// Everything the report page needs for one clinic inside a date range.
function collect(db, businessId, from, to, options) {
  const opts = options || {};
  return metrics.summary(db, businessId, { from, to, compare: opts.compare !== false });
}

// Owner level: one row per clinic, busiest first.
function allClinics(db, from, to) {
  const rows = db.prepare('SELECT id, name FROM businesses ORDER BY id').all();
  return rows.map((biz) => {
    const report = collect(db, biz.id, from, to);
    return {
      business: biz,
      conversations: report.conversations,
      neededHuman: report.neededHuman,
      bookings: report.bookings.confirmed,
      canceled: report.bookings.canceled,
      noShow: report.bookings.noShow,
      avgFirstReplyMinutes: report.avgFirstReplyMinutes,
    };
  }).sort((a, b) => b.conversations - a.conversations || b.bookings - a.bookings);
}

function csv(report) {
  const lines = [];
  lines.push('تقرير, ' + report.business.name + ', من ' + report.from + ' إلى ' + report.to);
  lines.push('');
  lines.push('المحادثات, ' + report.conversations);
  lines.push('متوسط أول رد (دقيقة), ' + (report.avgFirstReplyMinutes == null ? '—' : report.avgFirstReplyMinutes));
  lines.push('احتاجت موظف, ' + report.neededHuman);
  lines.push('قفلها البوت, ' + report.botClosed);
  lines.push('حجوزات جديدة, ' + report.bookings.created);
  lines.push('حجوزات مؤكدة, ' + report.bookings.confirmed);
  lines.push('ملغاة, ' + report.bookings.canceled);
  lines.push('عدم حضور, ' + report.bookings.noShow);
  lines.push('رسائل واردة, ' + report.messages.inbound);
  lines.push('رسائل صادرة, ' + report.messages.outbound);
  if (report.selling) {
    lines.push('حجوزات من المحادثة, ' + report.selling.chatConfirmed);
    lines.push('مواعيد رجعت بعد إلغاء, ' + report.selling.recovered);
    lines.push('قيمة المواعيد اللي رجعت (تقديري), ' + report.selling.recoveredValue);
    lines.push('استفسارات تحولت لحجز, ' + report.selling.enquiriesBooked + ' من ' + report.selling.enquiries);
  }
  lines.push('');
  lines.push('اليوم, المحادثات');
  for (const day of report.days) lines.push(day.date + ', ' + day.conversations);
  lines.push('');
  lines.push('الساعة, رسائل واردة');
  report.hours.forEach((count, hour) => lines.push(String(hour).padStart(2, '0') + ':00, ' + count));
  lines.push('');
  lines.push('الخدمة, عدد الحجوزات');
  for (const service of report.topServices) lines.push(service.name + ', ' + service.count);
  lines.push('');
  lines.push('القناة, المحادثات');
  for (const channel of report.channels) lines.push((CHANNEL_LABEL[channel.channel] || channel.channel) + ', ' + channel.count);
  return lines.join('\n');
}

module.exports = { collect, allClinics, csv, defaultRange, eachDay: metrics.eachDay, dayIn, hourIn, CHANNEL_LABEL };
