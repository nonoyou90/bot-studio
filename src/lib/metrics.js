'use strict';
// The one place a number is computed.
//
// Every screen (dashboard, reports, decisions, waitlist, owner panel) reads its
// figures from summary() or now(), so the same metric can never show two
// different values in two places. Each number is a query over real rows inside
// one date range, expressed in the clinic's own timezone.
//
// The rows for the range and the period before it are loaded in one pass, then
// bucketed by day. That gives the change indicators (compare) and the
// sparklines (series) without paying for a second trip to the database.

const crm = require('./crm');

// Booking statuses as they are actually written by the app and by older rows.
const CANCELED = ['canceled', 'cancelled'];
const NO_SHOW = ['no_show', 'noshow'];
const COMPLETED = ['completed', 'done', 'attended'];

// Metrics where a rise is bad news. Everything else going up is good.
const BAD_WHEN_UP = ['canceled', 'no_show', 'canceled_total', 'needed_human', 'first_reply'];

const UNITS = {
  conversations: 'محادثة',
  messages_in: 'رسالة',
  messages_out: 'رسالة',
  first_reply: 'دقيقة',
  needed_human: 'محادثة',
  bot_closed: 'محادثة',
  handoffs: 'تحويل',
  booked: 'حجز',
  confirmed: 'حجز',
  canceled: 'حجز',
  canceled_total: 'حجز',
  no_show: 'حجز',
  completed: 'حجز',
  passed: 'موعد',
  chat_bookings: 'حجز',
  recovered: 'موعد',
  recovered_value: 'ريال',
  enquiries: 'محادثة',
  enquiries_booked: 'محادثة',
  conversion: '٪',
  avg_price: 'ريال',
  needs: 'محادثة',
  open_sessions: 'محادثة',
  waiting: 'مريض',
  open_handoffs: 'تحويل',
};

function isCanceled(status) {
  return CANCELED.includes(String(status || ''));
}
function isNoShow(status) {
  return NO_SHOW.includes(String(status || ''));
}
function isCompleted(status) {
  return COMPLETED.includes(String(status || ''));
}

// A stored timestamp is UTC ('2026-12-05 15:04:00'); the clinic lives in its own
// timezone, so the day a row belongs to is decided here and nowhere else.
// Intl formatters are expensive to build and we call them once per row, so one
// per timezone is kept for the life of the process.
const DAY_FMT = new Map();
const HOUR_FMT = new Map();

function dayFormatter(tz) {
  const key = tz || 'Asia/Riyadh';
  if (!DAY_FMT.has(key)) {
    DAY_FMT.set(key, new Intl.DateTimeFormat('en-CA', { timeZone: key, year: 'numeric', month: '2-digit', day: '2-digit' }));
  }
  return DAY_FMT.get(key);
}

function hourFormatter(tz) {
  const key = tz || 'Asia/Riyadh';
  if (!HOUR_FMT.has(key)) {
    HOUR_FMT.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: key, hour: '2-digit', hour12: false }));
  }
  return HOUR_FMT.get(key);
}

function dayOf(ts, timezone) {
  const text = String(ts || '').trim();
  if (!text) return '';
  const ms = Date.parse(text.includes('T') ? text : text.replace(' ', 'T') + 'Z');
  if (!ms) return text.slice(0, 10);
  try {
    return dayFormatter(timezone).format(new Date(ms));
  } catch (err) {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function hourOf(ts, timezone) {
  const text = String(ts || '').trim();
  if (!text) return null;
  const ms = Date.parse(text.includes('T') ? text : text.replace(' ', 'T') + 'Z');
  if (!ms) return null;
  try {
    const parts = hourFormatter(timezone).formatToParts(new Date(ms));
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

function money(amount, currency, lang) {
  const labels = { SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال' };
  const unit = lang === 'en' ? (currency || 'SAR') : (labels[currency] || currency || 'ريال');
  return Number(Math.round(Number(amount) || 0)).toLocaleString('en-US') + ' ' + unit;
}

function pct(value) {
  if (value == null) return '—';
  return Math.round(value * 1000) / 10 + '%';
}

function number(value) {
  if (value == null) return '—';
  return Number(value).toLocaleString('en-US');
}

// The same number of days, ending the day before the range starts.
function previousRange(from, to) {
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const span = Math.round((end - start) / 86400000) + 1;
  return {
    from: new Date(start - span * 86400000).toISOString().slice(0, 10),
    to: new Date(start - 86400000).toISOString().slice(0, 10),
  };
}

// Widen a clinic-local range to a UTC window so SQLite can use the indexes,
// then the exact day check happens in JS with dayOf().
function utcWindow(from, to) {
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  return {
    lo: new Date(start - 2 * 86400000).toISOString().slice(0, 19).replace('T', ' '),
    hi: new Date(end + 2 * 86400000).toISOString().slice(0, 19).replace('T', ' '),
  };
}

// Every row the numbers can come from, for one UTC window, in one go.
function load(db, businessId, from, to, opts) {
  const options = opts || {};
  const { lo, hi } = utcWindow(from, to);
  const sessions = db.prepare(
    `SELECT id, channel, status, customer_phone, created_at, last_staff_reply_at
       FROM chat_sessions
      WHERE business_id = ? AND created_at >= ? AND created_at <= ?`
  ).all(businessId, lo, hi);

  // the message scan is the heavy part; a caller that only needs bookings and
  // conversation counts can skip it
  const messages = options.messages === false ? [] : db.prepare(
    `SELECT m.session_id, m.role, m.created_at
       FROM chat_messages m
       JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.business_id = ? AND s.created_at >= ? AND s.created_at <= ?
      ORDER BY m.id`
  ).all(businessId, lo, hi);

  const handoffs = db.prepare(
    `SELECT session_id, created_at FROM handoffs
      WHERE business_id = ? AND created_at >= ? AND created_at <= ?`
  ).all(businessId, lo, hi);

  const bookings = db.prepare(
    `SELECT * FROM bookings
      WHERE business_id = ? AND substr(start_at, 1, 10) >= ? AND substr(start_at, 1, 10) <= ?`
  ).all(businessId, from, to);

  const created = db.prepare(
    `SELECT * FROM bookings
      WHERE business_id = ? AND created_at >= ? AND created_at <= ?`
  ).all(businessId, lo, hi);

  const services = db.prepare('SELECT id, name, price, active FROM services WHERE business_id = ?').all(businessId);

  return { sessions, messages, handoffs, bookings, created, services };
}

// One window of days, counted from rows that are already in memory.
function compute(raw, from, to, tz) {
  const days = eachDay(from, to);
  const daySet = new Set(days);
  const bucketOf = new Map(days.map((d) => [d, {
    conversations: 0, messages_in: 0, reply_sum: 0, reply_count: 0, needed_human: 0, bot_closed: 0,
    booked: 0, confirmed: 0, canceled: 0, no_show: 0, completed: 0, passed: 0,
    chat_bookings: 0, recovered: 0, recovered_value: 0, enquiries_booked: 0,
  }]));

  const sessions = raw.sessions.filter((row) => daySet.has(dayOf(row.created_at, tz)));
  for (const row of sessions) {
    const b = bucketOf.get(dayOf(row.created_at, tz));
    if (b) b.conversations += 1;
  }

  // messages are grouped by session; only sessions inside this window are read
  const bySession = new Map();
  for (const msg of raw.messages) {
    if (!bySession.has(msg.session_id)) bySession.set(msg.session_id, []);
    bySession.get(msg.session_id).push(msg);
  }

  let replySum = 0;
  let replyCount = 0;
  const hours = new Array(24).fill(0);
  let inbound = 0;
  let outbound = 0;

  for (const session of sessions) {
    const b = bucketOf.get(dayOf(session.created_at, tz));
    const list = bySession.get(session.id) || [];
    let firstUser = null;
    let firstBot = null;
    for (const msg of list) {
      if (msg.role === 'user') {
        inbound += 1;
        if (b) b.messages_in += 1;
        if (!firstUser) firstUser = msg.created_at;
        const hour = hourOf(msg.created_at, tz);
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
        if (b) {
          b.reply_sum += diff;
          b.reply_count += 1;
        }
      }
    }
  }

  const handoffs = raw.handoffs.filter((row) => daySet.has(dayOf(row.created_at, tz)));
  const handoffSessions = new Set(handoffs.map((row) => row.session_id).filter(Boolean));
  let neededHuman = 0;
  let botClosed = 0;
  for (const row of sessions) {
    const b = bucketOf.get(dayOf(row.created_at, tz));
    const needed = handoffSessions.has(row.id) || row.last_staff_reply_at;
    if (needed) {
      neededHuman += 1;
      if (b) b.needed_human += 1;
    }
    if (row.status === 'done' && !handoffSessions.has(row.id)) {
      botClosed += 1;
      if (b) b.bot_closed += 1;
    }
  }

  const bookings = raw.bookings.filter((row) => daySet.has(String(row.start_at || '').slice(0, 10)));
  const created = raw.created.filter((row) => daySet.has(dayOf(row.created_at, tz)));
  const nowText = new Date().toISOString().slice(0, 19).replace('T', ' ');

  let confirmedCount = 0;
  let canceledCount = 0;
  let noShowCount = 0;
  let completedCount = 0;
  let passedCount = 0;
  for (const row of bookings) {
    const b = bucketOf.get(String(row.start_at || '').slice(0, 10));
    if (b) b.booked += 1;
    if (row.status === 'confirmed') {
      confirmedCount += 1;
      if (b) b.confirmed += 1;
      if (String(row.start_at || '') < nowText) {
        passedCount += 1;
        if (b) b.passed += 1;
      }
    }
    if (isCanceled(row.status)) {
      canceledCount += 1;
      if (b) b.canceled += 1;
    }
    if (isNoShow(row.status)) {
      noShowCount += 1;
      if (b) b.no_show += 1;
    }
    if (isCompleted(row.status)) {
      completedCount += 1;
      if (b) b.completed += 1;
    }
  }

  const serviceById = new Map(raw.services.map((row) => [row.id, row]));
  const serviceCount = new Map();
  for (const row of bookings) {
    if (row.status !== 'confirmed') continue;
    const service = serviceById.get(row.service_id);
    const key = service ? service.name : 'غير معروف';
    const entry = serviceCount.get(key) || { name: key, count: 0, revenue: 0 };
    entry.count += 1;
    entry.revenue += Number(service ? service.price : 0);
    serviceCount.set(key, entry);
  }

  const channelCount = new Map();
  for (const row of sessions) {
    const key = row.channel || 'chat';
    channelCount.set(key, (channelCount.get(key) || 0) + 1);
  }

  let chatConfirmed = 0;
  let recovered = 0;
  let recoveredValue = 0;
  const bookedPhones = new Set();
  for (const row of created) {
    if (row.status !== 'confirmed') continue;
    bookedPhones.add(crm.phoneKey(row.patient_phone));
    const b = bucketOf.get(dayOf(row.created_at, tz));
    if (row.source === 'chat' || row.source === 'chat-ai') {
      chatConfirmed += 1;
      if (b) b.chat_bookings += 1;
    }
    if (row.source === 'waitlist') {
      const price = Number((serviceById.get(row.service_id) || {}).price || 0);
      recovered += 1;
      recoveredValue += price;
      if (b) {
        b.recovered += 1;
        b.recovered_value += price;
      }
    }
  }
  bookedPhones.delete('');

  let enquiriesBooked = 0;
  for (const row of sessions) {
    if (!bookedPhones.has(crm.phoneKey(row.customer_phone))) continue;
    enquiriesBooked += 1;
    const b = bucketOf.get(dayOf(row.created_at, tz));
    if (b) b.enquiries_booked += 1;
  }

  const conversations = sessions.length;
  const kpis = {
    conversations,
    messages_in: inbound,
    messages_out: outbound,
    first_reply: replyCount ? Math.round((replySum / replyCount) * 10) / 10 : null,
    needed_human: neededHuman,
    bot_closed: botClosed,
    handoffs: handoffs.length,
    booked: bookings.length,
    confirmed: confirmedCount,
    canceled: canceledCount,
    canceled_total: canceledCount + noShowCount,
    no_show: noShowCount,
    completed: completedCount,
    passed: passedCount,
    chat_bookings: chatConfirmed,
    recovered,
    recovered_value: recoveredValue,
    enquiries: conversations,
    enquiries_booked: enquiriesBooked,
    conversion: conversations ? Math.round((enquiriesBooked / conversations) * 100) : null,
    avg_price: raw.services.length
      ? Math.round(raw.services.reduce((sum, row) => sum + Number(row.price || 0), 0) / raw.services.length)
      : 0,
  };

  const list = Array.from(bucketOf.values());
  const series = {
    conversations: list.map((b) => b.conversations),
    messages_in: list.map((b) => b.messages_in),
    first_reply: list.map((b) => (b.reply_count ? Math.round((b.reply_sum / b.reply_count) * 10) / 10 : null)),
    needed_human: list.map((b) => b.needed_human),
    bot_closed: list.map((b) => b.bot_closed),
    booked: list.map((b) => b.booked),
    confirmed: list.map((b) => b.confirmed),
    canceled: list.map((b) => b.canceled),
    canceled_total: list.map((b) => b.canceled + b.no_show),
    passed: list.map((b) => b.passed),
    chat_bookings: list.map((b) => b.chat_bookings),
    recovered: list.map((b) => b.recovered),
    recovered_value: list.map((b) => b.recovered_value),
    enquiries_booked: list.map((b) => b.enquiries_booked),
  };

  return {
    from,
    to,
    days: days.map((date) => ({ date, conversations: (bucketOf.get(date) || {}).conversations || 0 })),
    conversations,
    avgFirstReplyMinutes: kpis.first_reply,
    neededHuman,
    botClosed,
    bookings: {
      created: created.length,
      confirmed: confirmedCount,
      canceled: canceledCount,
      noShow: noShowCount,
      completed: completedCount,
      passed: passedCount,
    },
    topServices: Array.from(serviceCount.values()).sort((a, b) => b.count - a.count).slice(0, 6),
    hours,
    channels: Array.from(channelCount.entries()).map(([channel, count]) => ({ channel, count })).sort((a, b) => b.count - a.count),
    messages: { inbound, outgoing: outbound, outbound },
    selling: {
      chatConfirmed,
      recovered,
      recoveredValue,
      estimated: true,
      enquiries: conversations,
      enquiriesBooked,
      conversionPct: kpis.conversion,
    },
    kpis,
    series,
    rows: { bookings, services: raw.services, sessions },
    thin: conversations < 5 || confirmedCount === 0,
  };
}

// Everything the report page, the decisions board and the dashboard need for
// one clinic inside one date range. options: {compare, light}.
function summary(db, businessId, options) {
  const opts = options || {};
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return null;
  const tz = biz.timezone || 'Asia/Riyadh';
  const currency = biz.currency || 'SAR';
  const from = opts.from;
  const to = opts.to;

  const prev = opts.compare === false ? null : previousRange(from, to);
  const raw = load(db, businessId, prev ? prev.from : from, to, { messages: opts.light !== true });
  const current = compute(raw, from, to, tz);
  const before = prev ? compute(raw, prev.from, prev.to, tz) : null;

  return {
    business: { id: biz.id, name: biz.name, timezone: tz, currency },
    tz,
    currency,
    from,
    to,
    ...current,
    compare: before ? { from: prev.from, to: prev.to, kpis: before.kpis } : null,
  };
}

// The numbers that describe the clinic right now, independent of any range.
function now(db, businessId) {
  const needs = db.prepare("SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'needs'").get(businessId).c;
  const openSessions = db.prepare("SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'open'").get(businessId).c;
  const waiting = db.prepare("SELECT COUNT(*) c FROM waitlist WHERE business_id = ? AND state = 'waiting'").get(businessId).c;
  const openHandoffs = db.prepare("SELECT COUNT(*) c FROM handoffs WHERE business_id = ? AND status = 'open'").get(businessId).c;
  return { needs, open_sessions: openSessions, waiting, open_handoffs: openHandoffs };
}

function fmt(key, value, currency, lang) {
  if (value == null) return '—';
  if (key === 'recovered_value' || key === 'avg_price') return money(value, currency, lang);
  if (key === 'conversion') return pct(value / 100);
  if (key === 'first_reply') return number(value);
  return number(value);
}

// The change against the previous period, as one ready-made string.
function deltaText(model, key, lang) {
  if (!model.compare) return '';
  const cur = model.kpis[key];
  const prev = model.compare.kpis[key];
  if (cur == null || prev == null) return '';
  if (!prev) return cur ? (lang === 'en' ? 'new in this period' : 'جديد في هذي الفترة') : '';
  const change = ((cur - prev) / Math.abs(prev)) * 100;
  const rounded = Math.round(change * 10) / 10;
  if (!rounded) return lang === 'en' ? 'no change' : 'بدون تغيير';
  return (rounded > 0 ? '▲ ' : '▼ ') + Math.abs(rounded).toLocaleString('en-US') + '%';
}

// The same numbers, already formatted the one way the app writes them. The page
// renders these strings and the live poller replaces them with the same ones.
function display(model, extras, lang) {
  const currency = model.currency;
  const k = model.kpis;
  const out = {
    conversations: fmt('conversations', k.conversations, currency, lang),
    messages_in: fmt('messages_in', k.messages_in, currency, lang),
    messages_out: fmt('messages_out', k.messages_out, currency, lang),
    first_reply: fmt('first_reply', k.first_reply, currency, lang),
    needed_human: fmt('needed_human', k.needed_human, currency, lang),
    bot_closed: fmt('bot_closed', k.bot_closed, currency, lang),
    handoffs: fmt('handoffs', k.handoffs, currency, lang),
    booked: fmt('booked', k.booked, currency, lang),
    confirmed: fmt('confirmed', k.confirmed, currency, lang),
    canceled: fmt('canceled', k.canceled, currency, lang),
    canceled_total: fmt('canceled_total', k.canceled_total, currency, lang),
    no_show: fmt('no_show', k.no_show, currency, lang),
    completed: fmt('completed', k.completed, currency, lang),
    passed: fmt('passed', k.passed, currency, lang),
    chat_bookings: fmt('chat_bookings', k.chat_bookings, currency, lang),
    recovered: fmt('recovered', k.recovered, currency, lang),
    recovered_value: fmt('recovered_value', k.recovered_value, currency, lang),
    enquiries: fmt('enquiries', k.enquiries, currency, lang),
    enquiries_booked: fmt('enquiries_booked', k.enquiries_booked, currency, lang),
    conversion: fmt('conversion', k.conversion, currency, lang),
    avg_price: fmt('avg_price', k.avg_price, currency, lang),
    // the two places a page shows a pair as one figure
    enquiries_pair: lang === 'en' ? k.enquiries_booked + ' of ' + k.enquiries : k.enquiries_booked + ' من ' + k.enquiries,
    canceled_pair: k.canceled + ' / ' + k.no_show,
  };
  for (const key of Object.keys(k)) {
    if (key === 'avg_price') continue;
    out[key + '_delta'] = deltaText(model, key, lang);
    out[key + '_prev'] = model.compare ? fmt(key, model.compare.kpis[key], currency, lang) : '—';
  }
  if (extras) Object.assign(out, extras);
  return out;
}

module.exports = {
  summary, now, display, money, pct, number, fmt, deltaText,
  dayOf, hourOf, minutesBetween, eachDay, previousRange, utcWindow,
  isCanceled, isNoShow, isCompleted,
  CANCELED, NO_SHOW, COMPLETED, BAD_WHEN_UP, UNITS,
};
