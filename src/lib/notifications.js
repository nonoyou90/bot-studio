'use strict';
// Notifications: one row per event worth a human's attention, an in-app feed,
// and outbound WhatsApp or email that obey the clinic's preferences. The rules
// live here, not in the screen: an opt-in, quiet hours, a daily cap and the
// daily digest all block a send in code, and every attempt is logged.

const KINDS = [
  { key: 'handoff', label: 'مريض يحتاج تدخل', hint: 'البوت حوّل المحادثة للاستقبال' },
  { key: 'booking', label: 'حجز جديد مؤكد', hint: 'حجز انحجز من البوت أو من الاستقبال' },
  { key: 'cancellation', label: 'إلغاء موعد', hint: 'موعد انلغى، والوقت رجع للانتظار' },
  { key: 'waitlist', label: 'عرض انتظار انحجز', hint: 'مريض من قائمة الانتظار أكد الموعد' },
  { key: 'unanswered', label: 'سؤال ما عرف يجاوبه البوت', hint: 'سؤال يستاهل يضاف لقاعدة المعرفة' },
  { key: 'limit', label: 'قربت من حد الخطة', hint: 'المحادثات وصلت ٨٠٪ أو الحد كامل' },
];
const KIND_KEYS = KINDS.map((k) => k.key);
const CHANNELS = ['inapp', 'whatsapp', 'email'];

function local(now, timezone) {
  const date = now instanceof Date ? now : new Date(now || Date.now());
  const tz = timezone || 'Asia/Riyadh';
  let day = '';
  let time = '00:00';
  try {
    day = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  } catch (err) {
    day = date.toISOString().slice(0, 10);
    time = date.toISOString().slice(11, 16);
  }
  return { day, time, hour: Number(time.slice(0, 2)), minute: Number(time.slice(3, 5)) };
}

function timezoneOf(db, businessId) {
  const row = db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(businessId);
  return (row && row.timezone) || 'Asia/Riyadh';
}

/* ---------------- settings and preferences ---------------- */

function settings(db, businessId) {
  let row = db.prepare('SELECT * FROM notification_settings WHERE business_id = ?').get(businessId);
  if (!row) {
    db.prepare('INSERT INTO notification_settings (business_id, updated_at) VALUES (?, datetime(\'now\'))').run(businessId);
    row = db.prepare('SELECT * FROM notification_settings WHERE business_id = ?').get(businessId);
  }
  return row;
}

const clock = (value) => {
  const text = String(value || '').trim();
  const m = text.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  return m ? String(m[1]).padStart(2, '0') + ':' + m[2] : '';
};

function saveSettings(db, businessId, body) {
  const b = body || {};
  const current = settings(db, businessId);
  const cap = Number(b.daily_cap);
  const hour = String(b.digest_hour == null ? '' : b.digest_hour).trim();
  db.prepare(
    `UPDATE notification_settings SET quiet_from = ?, quiet_to = ?, digest_hour = ?, daily_cap = ?,
        whatsapp_optin = ?, email_optin = ?, notify_phone = ?, notify_email = ?, updated_at = datetime('now')
      WHERE business_id = ?`
  ).run(
    clock(b.quiet_from), clock(b.quiet_to),
    /^([01]?\d|2[0-3])$/.test(hour) ? String(hour).padStart(2, '0') : '',
    Number.isFinite(cap) && cap > 0 ? Math.min(200, Math.round(cap)) : current.daily_cap,
    b.whatsapp_optin === '1' || b.whatsapp_optin === 1 || b.whatsapp_optin === true ? 1 : 0,
    b.email_optin === '1' || b.email_optin === 1 || b.email_optin === true ? 1 : 0,
    String(b.notify_phone || '').trim().slice(0, 30) || null,
    String(b.notify_email || '').trim().slice(0, 120) || null,
    businessId
  );
  return settings(db, businessId);
}

function prefs(db, businessId) {
  const rows = db.prepare('SELECT * FROM notification_prefs WHERE business_id = ?').all(businessId);
  const map = {};
  for (const kind of KIND_KEYS) {
    const row = rows.find((r) => r.kind === kind);
    map[kind] = row
      ? { inapp: Boolean(row.inapp), whatsapp: Boolean(row.whatsapp), email: Boolean(row.email) }
      : { inapp: true, whatsapp: false, email: false };
  }
  return map;
}

// Every key is written on every save: an unchecked box sends nothing, and
// silence here must mean "off", not "keep the old value".
function savePrefs(db, businessId, body) {
  const b = body || {};
  const write = db.prepare(
    `INSERT INTO notification_prefs (business_id, kind, inapp, whatsapp, email) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(business_id, kind) DO UPDATE SET inapp = excluded.inapp, whatsapp = excluded.whatsapp, email = excluded.email`
  );
  for (const kind of KIND_KEYS) {
    write.run(
      businessId, kind,
      b['inapp_' + kind] === '1' ? 1 : 0,
      b['whatsapp_' + kind] === '1' ? 1 : 0,
      b['email_' + kind] === '1' ? 1 : 0
    );
  }
  return prefs(db, businessId);
}

/* ---------------- the rules that block a send ---------------- */

function inQuietHours(st, now, timezone) {
  const from = clock(st.quiet_from);
  const to = clock(st.quiet_to);
  if (!from || !to || from === to) return false;
  const at = local(now, timezone);
  const minutes = at.hour * 60 + at.minute;
  const start = Number(from.slice(0, 2)) * 60 + Number(from.slice(3, 5));
  const end = Number(to.slice(0, 2)) * 60 + Number(to.slice(3, 5));
  return start < end ? (minutes >= start && minutes < end) : (minutes >= start || minutes < end);
}

function outboundToday(db, businessId, day) {
  const row = db.prepare(
    "SELECT COUNT(*) AS c FROM notification_log WHERE business_id = ? AND day = ? AND status = 'sent' AND channel IN ('whatsapp','email')"
  ).get(businessId, day);
  return row ? row.c : 0;
}

function log(db, businessId, notificationId, channel, status, reason, detail, day) {
  const info = db.prepare(
    'INSERT INTO notification_log (business_id, notification_id, channel, status, reason, detail, day) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(businessId, notificationId || null, channel, status, reason || null, detail ? String(detail).slice(0, 300) : null, day || null);
  return db.prepare('SELECT * FROM notification_log WHERE id = ?').get(info.lastInsertRowid);
}

const defaultTransport = {
  whatsapp(db, businessId, phone, text) {
    const whatsapp = require('./whatsapp');
    return whatsapp.sendToCustomer(db, businessId, phone, text)
      .then((out) => ({ ok: Boolean(out && out.ok), error: out && out.error }))
      .catch((err) => ({ ok: false, error: err.message }));
  },
  email(to, subject, text) {
    const mailer = require('./mailer');
    return mailer.send({ to, subject, text });
  },
};

function messageText(row, st) {
  const lines = [row.title];
  if (row.body) lines.push(row.body);
  lines.push('— ' + 'منصة العيادة');
  return lines.join('\n');
}

function deliver(db, businessId, row, channel, allowed, st, now, transport, tz) {
  const at = local(now, tz);
  if (!allowed) return log(db, businessId, row.id, channel, 'blocked', 'pref_off', null, at.day);
  if (channel === 'whatsapp' && !st.whatsapp_optin) return log(db, businessId, row.id, channel, 'blocked', 'no_optin', null, at.day);
  if (channel === 'email' && !st.email_optin) return log(db, businessId, row.id, channel, 'blocked', 'no_optin', null, at.day);
  const to = channel === 'whatsapp' ? st.notify_phone : st.notify_email;
  if (!to) return log(db, businessId, row.id, channel, 'blocked', 'no_recipient', null, at.day);
  if (inQuietHours(st, now, tz)) return log(db, businessId, row.id, channel, 'blocked', 'quiet_hours', null, at.day);
  if (st.digest_hour) return log(db, businessId, row.id, channel, 'blocked', 'digest_mode', null, at.day);
  if (outboundToday(db, businessId, at.day) >= st.daily_cap) return log(db, businessId, row.id, channel, 'blocked', 'daily_cap', null, at.day);

  const text = messageText(row, st);
  const result = channel === 'whatsapp'
    ? transport.whatsapp(db, businessId, to, text)
    : transport.email(to, 'إشعار: ' + row.title, text);

  if (result && typeof result.then === 'function') {
    const pending = log(db, businessId, row.id, channel, 'sending', null, to, at.day);
    return result.then((out) => {
      db.prepare('UPDATE notification_log SET status = ?, reason = ?, detail = ? WHERE id = ?').run(
        out && out.ok ? 'sent' : 'failed',
        out && out.ok ? null : String((out && out.error) || 'error').slice(0, 60),
        String(to).slice(0, 60), pending.id
      );
      return db.prepare('SELECT * FROM notification_log WHERE id = ?').get(pending.id);
    });
  }
  const ok = Boolean(result && result.ok);
  return log(db, businessId, row.id, channel, ok ? 'sent' : 'failed', ok ? null : String((result && result.error) || 'error').slice(0, 60), to, at.day);
}

/* ---------------- the event ---------------- */

function emit(db, businessId, event, options) {
  const opts = options || {};
  const now = opts.now ? new Date(opts.now) : new Date();
  const kind = event && KIND_KEYS.includes(event.kind) ? event.kind : null;
  if (!businessId || !kind) return { ok: false, error: 'bad_event' };
  const tz = opts.timezone || timezoneOf(db, businessId);
  const at = local(now, tz);
  const st = settings(db, businessId);
  const pref = prefs(db, businessId)[kind];
  const dedupe = opts.dedupeKey ? String(opts.dedupeKey).slice(0, 120) : null;

  if (dedupe) {
    const dup = db.prepare('SELECT id FROM notifications WHERE business_id = ? AND dedupe_key = ?').get(businessId, dedupe);
    if (dup) return { ok: true, duplicate: true, id: dup.id, sent: [] };
  }

  const info = db.prepare(
    `INSERT INTO notifications (business_id, kind, title, body, entity_type, entity_id, href, patient_name, service_name, inapp, dedupe_key, day, at_local)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    businessId, kind, String(event.title || '').slice(0, 160), event.body ? String(event.body).slice(0, 400) : null,
    event.entityType || null, event.entityId == null ? null : String(event.entityId), event.href || null,
    event.patientName || null, event.serviceName || null, pref.inapp ? 1 : 0, dedupe, at.day, at.time
  );
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
  const transport = opts.transport || defaultTransport;
  const sent = [
    deliver(db, businessId, row, 'whatsapp', pref.whatsapp, st, now, transport, tz),
    deliver(db, businessId, row, 'email', pref.email, st, now, transport, tz),
  ];
  return { ok: true, notification: row, sent };
}

/* ---------------- the feed ---------------- */

function list(db, businessId, opts) {
  const options = opts || {};
  const limit = Math.min(100, Number(options.limit) || 40);
  const rows = db.prepare(
    'SELECT * FROM notifications WHERE business_id = ? AND inapp = 1 ORDER BY id DESC LIMIT ?'
  ).all(businessId, limit);
  return rows;
}

function unread(db, businessId) {
  const row = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE business_id = ? AND inapp = 1 AND read_at IS NULL').get(businessId);
  return row ? row.c : 0;
}

function markRead(db, businessId, id, by) {
  const row = db.prepare('SELECT * FROM notifications WHERE id = ? AND business_id = ?').get(id, businessId);
  if (!row) return null;
  if (!row.read_at) {
    db.prepare("UPDATE notifications SET read_at = datetime('now'), read_by = ? WHERE id = ?").run(String(by || '').slice(0, 80) || null, id);
  }
  return db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
}

function markAllRead(db, businessId, by) {
  const info = db.prepare("UPDATE notifications SET read_at = datetime('now'), read_by = ? WHERE business_id = ? AND read_at IS NULL")
    .run(String(by || '').slice(0, 80) || null, businessId);
  return info.changes;
}

function groups(db, businessId, opts) {
  const tz = timezoneOf(db, businessId);
  const today = local(new Date(), tz).day;
  const yesterday = local(new Date(Date.now() - 86400000), tz).day;
  const out = { today: [], yesterday: [], older: [] };
  for (const row of list(db, businessId, opts)) {
    if (row.day === today) out.today.push(row);
    else if (row.day === yesterday) out.yesterday.push(row);
    else out.older.push(row);
  }
  return out;
}

/* ---------------- the daily digest ---------------- */

function digestText(rows) {
  const lines = ['ملخص إشعارات اليوم (' + rows.length + ')'];
  for (const row of rows.slice(0, 12)) {
    lines.push('• ' + row.at_local + ' — ' + row.title);
  }
  if (rows.length > 12) lines.push('و' + (rows.length - 12) + ' غيرها داخل المنصة.');
  return lines.join('\n');
}

function maybeDigest(db, businessId, options) {
  const opts = options || {};
  const now = opts.now ? new Date(opts.now) : new Date();
  const st = settings(db, businessId);
  if (!st.digest_hour) return { ok: false, reason: 'off' };
  const tz = opts.timezone || timezoneOf(db, businessId);
  const at = local(now, tz);
  if (at.hour < Number(st.digest_hour)) return { ok: false, reason: 'not_yet' };
  if (st.digest_last_date === at.day) return { ok: false, reason: 'already_sent' };

  const rows = db.prepare('SELECT * FROM notifications WHERE business_id = ? AND day = ? ORDER BY id').all(businessId, at.day);
  db.prepare('UPDATE notification_settings SET digest_last_date = ? WHERE business_id = ?').run(at.day, businessId);
  if (!rows.length) return { ok: true, count: 0, sent: [] };

  const text = digestText(rows);
  const transport = opts.transport || defaultTransport;
  const sent = [];
  const wants = ['whatsapp', 'email'].filter((channel) => {
    const anyKind = KIND_KEYS.some((kind) => prefs(db, businessId)[kind][channel]);
    return anyKind;
  });
  for (const channel of wants) {
    const row = { id: null, title: 'ملخص إشعارات اليوم', body: null, kind: 'digest' };
    const target = channel === 'whatsapp' ? st.notify_phone : st.notify_email;
    const optin = channel === 'whatsapp' ? st.whatsapp_optin : st.email_optin;
    if (!optin) { sent.push(log(db, businessId, null, 'digest', 'blocked', 'no_optin', channel, at.day)); continue; }
    if (!target) { sent.push(log(db, businessId, null, 'digest', 'blocked', 'no_recipient', channel, at.day)); continue; }
    if (inQuietHours(st, now, tz)) { sent.push(log(db, businessId, null, 'digest', 'blocked', 'quiet_hours', channel, at.day)); continue; }
    if (outboundToday(db, businessId, at.day) >= st.daily_cap) { sent.push(log(db, businessId, null, 'digest', 'blocked', 'daily_cap', channel, at.day)); continue; }
    const result = channel === 'whatsapp'
      ? transport.whatsapp(db, businessId, target, text)
      : transport.email(target, 'ملخص إشعارات اليوم', text);
    if (result && typeof result.then === 'function') {
      const pending = log(db, businessId, null, 'digest', 'sending', null, target, at.day);
      sent.push(pending);
      result.then((out) => {
        db.prepare('UPDATE notification_log SET status = ?, reason = ? WHERE id = ?').run(out && out.ok ? 'sent' : 'failed', out && out.ok ? null : String((out && out.error) || 'error').slice(0, 60), pending.id);
      });
    } else {
      sent.push(log(db, businessId, null, 'digest', result && result.ok ? 'sent' : 'failed', result && result.ok ? null : 'error', target, at.day));
    }
  }
  return { ok: true, count: rows.length, sent, text };
}

/* ---------------- plan limits ---------------- */

function checkLimits(db, businessId, options) {
  const opts = options || {};
  const now = opts.now ? new Date(opts.now) : new Date();
  const tz = opts.timezone || timezoneOf(db, businessId);
  const at = local(now, tz);
  let state = null;
  try {
    state = require('./plans').state(db, businessId);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!state || !state.limits || !state.limits.conversations) return { ok: false, reason: 'no_limits' };
  const used = Number(state.used.conversations) || 0;
  const limit = Number(state.limits.conversations) || 0;
  const pct = limit ? used / limit : 0;
  const out = [];
  if (pct >= 1) {
    out.push(emit(db, businessId, {
      kind: 'limit',
      title: 'وصلت حد المحادثات في خطتك',
      body: used + ' من ' + limit + ' محادثة. البوت يوقف الردود الزايدة لحد ما ترقّي الخطة.',
      href: '/billing',
      entityType: 'plan',
      entityId: state.planKey,
    }, { now, timezone: tz, transport: opts.transport, dedupeKey: 'limit:100:' + at.day }));
  } else if (pct >= 0.8) {
    out.push(emit(db, businessId, {
      kind: 'limit',
      title: 'قربت من حد المحادثات',
      body: used + ' من ' + limit + ' محادثة (' + Math.round(pct * 100) + '%).',
      href: '/billing',
      entityType: 'plan',
      entityId: state.planKey,
    }, { now, timezone: tz, transport: opts.transport, dedupeKey: 'limit:80:' + at.day }));
  }
  return { ok: true, pct, created: out };
}

function tick(db, businessId, options) {
  const opts = options || {};
  const digest = maybeDigest(db, businessId, opts);
  const limits = checkLimits(db, businessId, opts);
  return { digest, limits };
}

module.exports = {
  KINDS, KIND_KEYS, CHANNELS,
  settings, saveSettings, prefs, savePrefs,
  emit, list, groups, unread, markRead, markAllRead,
  maybeDigest, checkLimits, tick, inQuietHours, outboundToday, log, local, timezoneOf, digestText,
  defaultTransport,
};
