'use strict';
// Reports, straight from the database. Every number here is a query with a
// date filter; nothing is estimated. When the window is too thin we say so
// instead of drawing a chart that means nothing.

function pad(n) {
  return String(n).padStart(2, '0');
}

function dayIn(ts, timezone) {
  const text = String(ts || '').trim();
  if (!text) return '';
  const ms = Date.parse(text.includes('T') ? text : text.replace(' ', 'T') + 'Z');
  if (!ms) return text.slice(0, 10);
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch (err) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function hourIn(ts, timezone) {
  const text = String(ts || '').trim();
  if (!text) return null;
  const ms = Date.parse(text.includes('T') ? text : text.replace(' ', 'T') + 'Z');
  if (!ms) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone || 'Asia/Riyadh', hour: '2-digit', hour12: false }).formatToParts(new Date(ms));
    const hour = Number((parts.find((p) => p.type === 'hour') || {}).value);
    return Number.isFinite(hour) ? hour % 24 : null;
  } catch (err) {
    return new Date(ms).getUTCHours();
  }
}

function minutesBetween(a, b) {
  const ma = Date.parse(String(a).replace(' ', 'T') + 'Z');
  const mb = Date.parse(String(b).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return null;
  const diff = (mb - ma) / 60000;
  return diff >= 0 ? diff : null;
}

function defaultRange(days) {
  const span = days || 30;
  const to = new Date();
  const from = new Date(to.getTime() - (span - 1) * 86400000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

function eachDay(from, to) {
  const out = [];
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return out;
  for (let ms = start; ms <= end && out.length < 400; ms += 86400000) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

// Everything the report page needs for one clinic inside a date range.
function collect(db, businessId, from, to) {
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return null;
  const tz = biz.timezone || 'Asia/Riyadh';
  const days = eachDay(from, to);
  const daySet = new Set(days);

  const sessions = db.prepare('SELECT id, channel, status, created_at, last_staff_reply_at FROM chat_sessions WHERE business_id = ?').all(businessId)
    .filter((row) => daySet.has(dayIn(row.created_at, tz)));

  const perDay = new Map(days.map((d) => [d, 0]));
  for (const row of sessions) {
    const day = dayIn(row.created_at, tz);
    if (perDay.has(day)) perDay.set(day, perDay.get(day) + 1);
  }

  const messages = db.prepare(
    'SELECT session_id, role, created_at FROM chat_messages WHERE session_id IN (SELECT id FROM chat_sessions WHERE business_id = ?) ORDER BY id'
  ).all(businessId);

  const bySession = new Map();
  for (const msg of messages) {
    if (!bySession.has(msg.session_id)) bySession.set(msg.session_id, []);
    bySession.get(msg.session_id).push(msg);
  }

  let replySum = 0;
  let replyCount = 0;
  const hours = new Array(24).fill(0);
  let inbound = 0;
  let outbound = 0;

  for (const session of sessions) {
    const list = bySession.get(session.id) || [];
    let firstUser = null;
    let firstBot = null;
    for (const msg of list) {
      if (msg.role === 'user') {
        inbound += 1;
        if (!firstUser) firstUser = msg.created_at;
        const hour = hourIn(msg.created_at, tz);
        if (hour != null) hours[hour] += 1;
      } else if (msg.role === 'bot') {
        outbound += 1;
        if (firstUser && !firstBot && msg.created_at >= firstUser) firstBot = msg.created_at;
      }
    }
    if (firstUser && firstBot) {
      const diff = minutesBetween(firstUser, firstBot);
      if (diff != null) {
        replySum += diff;
        replyCount += 1;
      }
    }
  }

  const handoffRows = db.prepare('SELECT session_id, created_at FROM handoffs WHERE business_id = ?').all(businessId)
    .filter((row) => daySet.has(dayIn(row.created_at, tz)));
  const handoffSessions = new Set(handoffRows.map((row) => row.session_id).filter(Boolean));
  const neededHuman = sessions.filter((row) => handoffSessions.has(row.id) || row.last_staff_reply_at).length;
  const botClosed = sessions.filter((row) => row.status === 'done' && !handoffSessions.has(row.id)).length;

  const bookings = db.prepare('SELECT id, status, service_id, start_at, created_at FROM bookings WHERE business_id = ?').all(businessId);
  const created = bookings.filter((row) => daySet.has(String(row.created_at || '').slice(0, 10)));
  const inRange = bookings.filter((row) => daySet.has(String(row.start_at || '').slice(0, 10)));
  const canceled = inRange.filter((row) => row.status === 'canceled').length;
  const noShow = inRange.filter((row) => row.status === 'no_show' || row.status === 'noshow').length;
  const confirmed = inRange.filter((row) => row.status === 'confirmed').length;

  const services = db.prepare('SELECT id, name, price FROM services WHERE business_id = ?').all(businessId);
  const serviceById = new Map(services.map((row) => [row.id, row]));
  const serviceCount = new Map();
  for (const row of inRange) {
    if (row.status !== 'confirmed') continue;
    const service = serviceById.get(row.service_id);
    const key = service ? service.name : 'غير معروف';
    const entry = serviceCount.get(key) || { name: key, count: 0, revenue: 0 };
    entry.count += 1;
    entry.revenue += Number(service ? service.price : 0);
    serviceCount.set(key, entry);
  }
  const topServices = Array.from(serviceCount.values()).sort((a, b) => b.count - a.count).slice(0, 6);

  const channelCount = new Map();
  for (const row of sessions) {
    const key = row.channel || 'chat';
    channelCount.set(key, (channelCount.get(key) || 0) + 1);
  }

  const conversations = sessions.length;
  return {
    business: { id: biz.id, name: biz.name, timezone: tz },
    from,
    to,
    days: days.map((date) => ({ date, conversations: perDay.get(date) || 0 })),
    conversations,
    avgFirstReplyMinutes: replyCount ? Math.round((replySum / replyCount) * 10) / 10 : null,
    neededHuman,
    botClosed,
    bookings: { created: created.length, confirmed, canceled, noShow },
    topServices,
    hours,
    channels: Array.from(channelCount.entries()).map(([channel, count]) => ({ channel, count })).sort((a, b) => b.count - a.count),
    messages: { inbound, outbound },
    thin: conversations < 5 || confirmed === 0,
  };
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

const CHANNEL_LABEL = { chat: 'الموقع', whatsapp: 'واتساب', web: 'الموقع' };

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
  lines.push('');
  lines.push('اليوم, المحادثات');
  for (const day of report.days) lines.push(day.date + ', ' + day.conversations);
  lines.push('');
  lines.push('الساعة, رسائل واردة');
  report.hours.forEach((count, hour) => lines.push(pad(hour) + ':00, ' + count));
  lines.push('');
  lines.push('الخدمة, عدد الحجوزات');
  for (const service of report.topServices) lines.push(service.name + ', ' + service.count);
  lines.push('');
  lines.push('القناة, المحادثات');
  for (const channel of report.channels) lines.push((CHANNEL_LABEL[channel.channel] || channel.channel) + ', ' + channel.count);
  return lines.join('\n');
}

module.exports = { collect, allClinics, csv, defaultRange, eachDay, dayIn, hourIn, CHANNEL_LABEL };
