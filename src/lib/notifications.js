'use strict';
// Notifications: one row per event worth a human's attention, an in-app feed,
// and outbound WhatsApp, email or device push that obey the clinic's
// preferences. The rules live here, not in the screen: an opt-in, quiet hours,
// a daily cap, a mute and the daily digest all block a send in code, every
// attempt is logged, and a handoff nobody picks up goes up to the owner.

const KINDS = [
  { key: 'handoff', label: 'مريض يحتاج تدخل', hint: 'البوت حوّل المحادثة للاستقبال' },
  { key: 'booking', label: 'حجز جديد مؤكد', hint: 'حجز انحجز من البوت أو من الاستقبال' },
  { key: 'cancellation', label: 'إلغاء موعد', hint: 'موعد انلغى، والوقت رجع للانتظار' },
  { key: 'waitlist', label: 'عرض انتظار انحجز', hint: 'مريض من قائمة الانتظار أكد الموعد' },
  { key: 'unanswered', label: 'سؤال ما عرف يجاوبه البوت', hint: 'سؤال يستاهل يضاف لقاعدة المعرفة' },
  { key: 'limit', label: 'قربت من حد الخطة', hint: 'المحادثات وصلت 80 بالمئة أو الحد كامل' },
  { key: 'automation', label: 'تذكير ما انرسل', hint: 'واتساب ما يقبل نص حر بعد 24 ساعة، وما فيه قالب تذكيرات معتمد' },
  { key: 'send_failure', label: 'فشل إرسال', hint: 'رسالة ما وصلت، ويحتاج إعادة إرسال أو رقم ثاني' },
  { key: 'system', label: 'خطأ في النظام', hint: 'شي في المنصة تعطّل ويحتاج نظرة' },
  { key: 'backup_failure', label: 'فشل النسخ الاحتياطي', hint: 'ما أُخذت نسخة، أو النسخة ما نجحت في الفحص' },
];
const KIND_KEYS = KINDS.map((k) => k.key);
const CHANNELS = ['inapp', 'whatsapp', 'email', 'push'];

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

// Stored stamps are UTC, the way sqlite writes them.
const utc = (date) => (date instanceof Date ? date : new Date(date || Date.now())).toISOString().replace('T', ' ').slice(0, 19);

function timezoneOf(db, businessId) {
  const row = db.prepare('SELECT timezone FROM businesses WHERE id = ?').get(businessId);
  return (row && row.timezone) || 'Asia/Riyadh';
}

// How far the clinic's clock is from UTC at this moment, in minutes.
function tzOffset(date, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(date).reduce((out, part) => Object.assign(out, { [part.type]: part.value }), {});
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
    return Math.round((asUtc - date.getTime()) / 60000);
  } catch (err) {
    return 0;
  }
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
  const escalate = Number(b.escalate_minutes);
  const base = String(b.base_url || '').trim().replace(/\/+$/, '').slice(0, 200);
  db.prepare(
    `UPDATE notification_settings SET quiet_from = ?, quiet_to = ?, digest_hour = ?, daily_cap = ?,
        whatsapp_optin = ?, email_optin = ?, notify_phone = ?, notify_email = ?,
        base_url = ?, escalate_minutes = ?, updated_at = datetime('now')
      WHERE business_id = ?`
  ).run(
    clock(b.quiet_from), clock(b.quiet_to),
    /^([01]?\d|2[0-3])$/.test(hour) ? String(hour).padStart(2, '0') : '',
    Number.isFinite(cap) && cap > 0 ? Math.min(200, Math.round(cap)) : current.daily_cap,
    b.whatsapp_optin === '1' || b.whatsapp_optin === 1 || b.whatsapp_optin === true ? 1 : 0,
    b.email_optin === '1' || b.email_optin === 1 || b.email_optin === true ? 1 : 0,
    String(b.notify_phone || '').trim().slice(0, 30) || null,
    String(b.notify_email || '').trim().slice(0, 120) || null,
    /^https?:\/\/[^\s]+$/.test(base) ? base : (current.base_url || null),
    Number.isFinite(escalate) && escalate >= 1 && escalate <= 120 ? Math.round(escalate) : current.escalate_minutes,
    businessId
  );
  return settings(db, businessId);
}

// Only the two WhatsApp template names: a business-initiated message needs an
// approved template, one for the code and one for the alert.
function saveTemplates(db, businessId, body) {
  const b = body || {};
  settings(db, businessId);
  db.prepare("UPDATE notification_settings SET wa_template_auth = ?, wa_template_alert = ?, wa_template_reminder = ?, wa_template_night = ?, updated_at = datetime('now') WHERE business_id = ?")
    .run(
      String(b.wa_template_auth || '').trim().slice(0, 60) || null,
      String(b.wa_template_alert || '').trim().slice(0, 60) || null,
      String(b.wa_template_reminder || '').trim().slice(0, 60) || null,
      String(b.wa_template_night || '').trim().slice(0, 60) || null,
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
      ? { inapp: Boolean(row.inapp), whatsapp: Boolean(row.whatsapp), email: Boolean(row.email), push: row.push == null ? true : Boolean(row.push) }
      : { inapp: true, whatsapp: false, email: false, push: true };
  }
  return map;
}

// Every key is written on every save: an unchecked box sends nothing, and
// silence here must mean "off", not "keep the old value".
function savePrefs(db, businessId, body) {
  const b = body || {};
  const write = db.prepare(
    `INSERT INTO notification_prefs (business_id, kind, inapp, whatsapp, email, push) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id, kind) DO UPDATE SET inapp = excluded.inapp, whatsapp = excluded.whatsapp,
        email = excluded.email, push = excluded.push`
  );
  for (const kind of KIND_KEYS) {
    write.run(
      businessId, kind,
      b['inapp_' + kind] === '1' ? 1 : 0,
      b['whatsapp_' + kind] === '1' ? 1 : 0,
      b['email_' + kind] === '1' ? 1 : 0,
      b['push_' + kind] === '1' ? 1 : 0
    );
  }
  return prefs(db, businessId);
}

/* ---------------- who owns the conversation ---------------- */

function staffRow(db, businessId, staffId) {
  if (staffId == null) return null;
  return db.prepare('SELECT id, name, phone, role FROM staff_contacts WHERE id = ? AND business_id = ?').get(Number(staffId), businessId) || null;
}

function ownerOf(db, businessId) {
  const contacts = db.prepare('SELECT id, name, phone, role FROM staff_contacts WHERE business_id = ? ORDER BY id').all(businessId);
  const biz = db.prepare('SELECT phone, whatsapp FROM businesses WHERE id = ?').get(businessId) || {};
  const digits = (value) => String(value || '').replace(/\D/g, '');
  const byRole = contacts.find((c) => String(c.role || '') === 'owner');
  if (byRole) return byRole;
  const byPhone = contacts.find((c) => {
    const phone = digits(c.phone);
    return phone && (phone === digits(biz.whatsapp) || phone === digits(biz.phone) || phone.slice(-9) === digits(biz.phone).slice(-9));
  });
  return byPhone || contacts[0] || null;
}

// The staff member who should hear about this conversation: whoever owns it,
// or nobody specific (the whole clinic) when it is unassigned.
function recipientFor(db, businessId, sessionId, staffId) {
  if (staffId != null) return staffRow(db, businessId, staffId);
  if (!sessionId) return null;
  const session = db.prepare('SELECT assigned_staff_id FROM chat_sessions WHERE id = ? AND business_id = ?').get(String(sessionId), businessId);
  return session ? staffRow(db, businessId, session.assigned_staff_id) : null;
}

function assign(db, businessId, sessionId, staffId) {
  const staff = staffRow(db, businessId, staffId);
  if (!staff) return { ok: false, error: 'no_staff' };
  db.prepare("UPDATE chat_sessions SET assigned_staff_id = ?, assigned_at = datetime('now') WHERE id = ? AND business_id = ?")
    .run(staff.id, String(sessionId), businessId);
  return { ok: true, staff };
}

/* ---------------- mutes ---------------- */

function muteUntil(kind, now, tz) {
  const at = now instanceof Date ? now : new Date(now || Date.now());
  if (kind === 'off') return null;
  if (kind === 'hour') return new Date(at.getTime() + 60 * 60000);
  if (kind === 'tomorrow') {
    const day = local(at, tz).day;
    const parts = day.split('-').map(Number);
    const midnightUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]) + 24 * 3600 * 1000;
    return new Date(midnightUtc - tzOffset(at, tz) * 60000);
  }
  return null;
}

function mute(db, businessId, sessionId, staffId, kind, by, now) {
  const at = now instanceof Date ? now : new Date(now || Date.now());
  const tz = timezoneOf(db, businessId);
  if (kind === 'off') return unmute(db, businessId, sessionId, staffId);
  const until = muteUntil(kind, at, tz);
  const key = staffId == null ? null : Number(staffId);
  db.prepare(
    `INSERT INTO notification_mutes (business_id, session_id, staff_id, until_at, created_by)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(business_id, session_id, IFNULL(staff_id, 0)) DO UPDATE SET
       until_at = excluded.until_at, created_by = excluded.created_by, created_at = datetime('now')`
  ).run(businessId, String(sessionId), key, until ? utc(until) : null, String(by || '').slice(0, 80) || null);
  return { ok: true, muted: true, until_at: until ? utc(until) : null, kind };
}

function unmute(db, businessId, sessionId, staffId) {
  const key = staffId == null ? null : Number(staffId);
  const info = db.prepare('DELETE FROM notification_mutes WHERE business_id = ? AND session_id = ? AND IFNULL(staff_id, 0) = IFNULL(?, 0)')
    .run(businessId, String(sessionId), key);
  return { ok: true, muted: false, removed: info.changes };
}

function mutes(db, businessId, staffId) {
  const stamp = utc(new Date());
  return db.prepare(
    `SELECT * FROM notification_mutes WHERE business_id = ? AND (staff_id IS NULL OR staff_id = ?)
      AND (until_at IS NULL OR until_at > ?) ORDER BY id DESC`
  ).all(businessId, staffId == null ? -1 : Number(staffId), stamp);
}

function isMuted(db, businessId, sessionId, staffId, now) {
  if (!sessionId) return { muted: false };
  const stamp = utc(now || new Date());
  const rows = db.prepare('SELECT * FROM notification_mutes WHERE business_id = ? AND session_id = ?').all(businessId, String(sessionId));
  const live = rows.filter((row) => !row.until_at || row.until_at > stamp);
  const mine = live.find((row) => row.staff_id != null && Number(row.staff_id) === Number(staffId));
  const whole = live.find((row) => row.staff_id == null);
  const hit = mine || whole;
  if (!hit) return { muted: false };
  return { muted: true, until_at: hit.until_at, scope: hit.staff_id == null ? 'clinic' : 'staff' };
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
    // Free text only inside the 24-hour window. Outside it a notification is
    // recorded as not sent, with the reason, instead of being refused by Meta.
    const win = require('./waWindow').state(db, businessId, phone);
    if (!win.open) return Promise.resolve({ ok: false, error: 'outside_window' });
    return whatsapp.sendToCustomer(db, businessId, phone, text)
      .then((out) => ({ ok: Boolean(out && out.ok), error: out && out.error }))
      .catch((err) => ({ ok: false, error: err.message }));
  },
  email(to, subject, text) {
    const mailer = require('./mailer');
    return mailer.send({ to, subject, text });
  },
};

// The link that turns a message into a door: the conversation itself, not the
// home page.
function linkFor(st, row) {
  if (!row || !row.href) return null;
  const base = String(st.base_url || process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  return base + row.href;
}

function linkLabel(href) {
  const text = String(href || '');
  if (text.startsWith('/inbox/c/')) return 'افتح المحادثة';
  if (text.startsWith('/waitlist')) return 'افتح قائمة الانتظار';
  if (text.startsWith('/customers')) return 'افتح ملف المريض';
  if (text.startsWith('/billing')) return 'افتح الاشتراك';
  return 'افتح المنصة';
}

function messageText(row, st) {
  const lines = [row.title];
  if (row.body) lines.push(row.body);
  const link = linkFor(st, row);
  if (link) lines.push(linkLabel(row.href) + ': ' + link);
  lines.push('— منصة العيادة');
  return lines.join('\n');
}

function deliver(db, businessId, row, channel, allowed, st, now, transport, tz, options) {
  const opts = options || {};
  const at = local(now, tz);
  if (opts.muted) return log(db, businessId, row.id, channel, 'blocked', 'muted', null, at.day);
  if (!allowed) return log(db, businessId, row.id, channel, 'blocked', 'pref_off', null, at.day);
  if (channel === 'whatsapp' && !st.whatsapp_optin) return log(db, businessId, row.id, channel, 'blocked', 'no_optin', null, at.day);
  if (channel === 'email' && !st.email_optin) return log(db, businessId, row.id, channel, 'blocked', 'no_optin', null, at.day);
  // The address has to be one that proved itself: a number typed into a staff
  // record receives nothing until a code came back from it.
  const recipient = opts.recipient || null;
  const proved = opts.to ? null : require('./verify').verifiedTarget(db, businessId, recipient && recipient.id, channel);
  const to = opts.to || (proved ? proved.address : null);
  if (!to) {
    return log(db, businessId, row.id, channel, 'skipped', 'unverified_target',
      recipient ? recipient.name : null, at.day);
  }
  // No provider, no send: the attempt is on the record with the reason.
  const provider = opts.provider || null;
  if (provider && provider.live === false) {
    return log(db, businessId, row.id, channel, 'skipped', 'provider_not_configured',
      provider.missing || provider.reason || null, at.day);
  }
  if (inQuietHours(st, now, tz)) return log(db, businessId, row.id, channel, 'blocked', 'quiet_hours', null, at.day);
  if (!opts.escalation && st.digest_hour) return log(db, businessId, row.id, channel, 'blocked', 'digest_mode', null, at.day);
  if (outboundToday(db, businessId, at.day) >= st.daily_cap) return log(db, businessId, row.id, channel, 'blocked', 'daily_cap', null, at.day);

  const text = messageText(row, st);
  const result = channel === 'whatsapp'
    ? transport.whatsapp(db, businessId, to, text)
    : transport.email(to, (opts.subject || 'إشعار: ') + row.title, text);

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

// Push: the phone itself. Permission is the opt-in, so the only rules left are
// the clinic's own switch for this kind, the mute, and quiet hours.
function deliverPush(db, businessId, row, pref, st, now, tz, muted, recipient, options) {
  const opts = options || {};
  const at = local(now, tz);
  if (opts.push === false) return null;
  if (!pref || !pref.push) { log(db, businessId, row.id, 'push', 'blocked', 'pref_off', null, at.day); return null; }
  if (muted) { log(db, businessId, row.id, 'push', 'blocked', 'muted', null, at.day); return null; }
  if (inQuietHours(st, now, tz)) { log(db, businessId, row.id, 'push', 'blocked', 'quiet_hours', null, at.day); return null; }
  const staffId = recipient ? recipient.id : null;
  const list = require('./push').devices(db, businessId, staffId);
  if (!list.length) { log(db, businessId, row.id, 'push', 'blocked', 'no_devices', null, at.day); return null; }

  const pending = log(db, businessId, row.id, 'push', 'sending', null, (recipient && recipient.name) || 'كل الفريق', at.day);
  const payload = {
    title: row.title,
    body: row.body || '',
    url: linkFor(st, row) || '/notifications',
    tag: 'notif-' + row.id,
    kind: row.kind,
  };
  return require('./push').send(db, businessId, staffId, payload, { subscriptions: list })
    .then((out) => {
      db.prepare('UPDATE notification_log SET status = ?, reason = ?, detail = ? WHERE id = ?').run(
        out && out.sent ? 'sent' : 'failed',
        out && out.sent ? null : String((out && out.reason) || (out && out.failed ? 'push_failed' : 'no_devices')).slice(0, 60),
        (out ? out.sent + '/' + (out.sent + out.failed) + ' جهاز' : null),
        pending.id
      );
      return db.prepare('SELECT * FROM notification_log WHERE id = ?').get(pending.id);
    })
    .catch((err) => {
      db.prepare('UPDATE notification_log SET status = ?, reason = ? WHERE id = ?').run('failed', String(err.message || 'push_failed').slice(0, 60), pending.id);
      return null;
    });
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
  // Conversation ids are text in this app, so they travel as they are.
  const sessionId = event.sessionId != null ? String(event.sessionId)
    : (event.entityType === 'session' && event.entityId != null ? String(event.entityId) : null);
  const actor = opts.actorStaffId == null ? null : Number(opts.actorStaffId);
  const recipient = recipientFor(db, businessId, sessionId, opts.staffId);

  // Nobody is told about their own work: the staff member who cancelled the
  // appointment, or answered the patient, does not get a notification for it.
  if (actor && recipient && Number(recipient.id) === actor) {
    return { ok: true, skipped: 'self', recipient, sent: [] };
  }

  if (dedupe) {
    const dup = db.prepare('SELECT id FROM notifications WHERE business_id = ? AND dedupe_key = ?').get(businessId, dedupe);
    if (dup) return { ok: true, duplicate: true, id: dup.id, sent: [] };
  }

  // A mute counts for the person the event is addressed to, and also for the
  // clinic owner when nobody owns the conversation - they are the one whose
  // phone would ring.
  const owner = sessionId ? ownerOf(db, businessId) : null;
  const targets = [recipient ? recipient.id : null, owner ? owner.id : null];
  let muted = { muted: false };
  for (const target of targets) {
    const hit = isMuted(db, businessId, sessionId, target, now);
    if (hit.muted) { muted = hit; break; }
  }

  const info = db.prepare(
    `INSERT INTO notifications (business_id, kind, title, body, title_en, body_en, entity_type, entity_id, href, patient_name, service_name,
        inapp, dedupe_key, day, at_local, session_id, assignee_staff_id, assignee_name, muted, mute_until, actor_staff_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    businessId, kind, String(event.title || '').slice(0, 160), event.body ? String(event.body).slice(0, 400) : null,
    event.titleEn ? String(event.titleEn).slice(0, 160) : null,
    event.bodyEn ? String(event.bodyEn).slice(0, 400) : null,
    event.entityType || null, event.entityId == null ? null : String(event.entityId), event.href || null,
    event.patientName || null, event.serviceName || null, pref.inapp ? 1 : 0, dedupe, at.day, at.time,
    sessionId, recipient ? recipient.id : null, recipient ? recipient.name : null,
    muted.muted ? 1 : 0, muted.muted ? (muted.until_at || null) : null, actor
  );
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(info.lastInsertRowid);
  const transport = opts.transport || defaultTransport;
  // Who the phone and the inbox belong to: the person the event is addressed
  // to, or the owner when it is a broadcast. An injected transport is a stub
  // network, so the provider check only applies on the real path.
  const dialRecipient = recipient || ownerOf(db, businessId);
  const providerStates = opts.providers || (opts.transport ? null : require('./providers').state(db, businessId));
  const dial = (channel) => ({
    muted: muted.muted,
    recipient: dialRecipient,
    provider: providerStates ? providerStates[channel] : null,
  });
  const sent = [
    deliver(db, businessId, row, 'whatsapp', pref.whatsapp, st, now, transport, tz, dial('whatsapp')),
    deliver(db, businessId, row, 'email', pref.email, st, now, transport, tz, dial('email')),
  ];
  const push = deliverPush(db, businessId, row, pref, st, now, tz, muted.muted, recipient, opts);
  return { ok: true, notification: row, sent, push, recipient, muted };
}

/* ---------------- escalation ---------------- */

// A handoff that nobody acknowledged inside the window goes up to the owner,
// and both the escalation and the send are on the record.
function escalate(db, businessId, options) {
  const opts = options || {};
  const now = opts.now ? new Date(opts.now) : new Date();
  const tz = opts.timezone || timezoneOf(db, businessId);
  const st = settings(db, businessId);
  const minutes = Math.max(1, Number(st.escalate_minutes) || 5);
  const cutoff = utc(new Date(now.getTime() - minutes * 60000));
  const rows = db.prepare(
    `SELECT * FROM notifications WHERE business_id = ? AND kind = 'handoff' AND read_at IS NULL AND ack_at IS NULL
      AND escalated_at IS NULL AND created_at <= ? ORDER BY id`
  ).all(businessId, cutoff);
  if (!rows.length) return { ok: true, escalated: [] };

  const owner = ownerOf(db, businessId);
  const pref = prefs(db, businessId).handoff;
  const transport = opts.transport || defaultTransport;
  const providerStates = opts.providers || (opts.transport ? null : require('./providers').state(db, businessId));
  const out = [];
  for (const row of rows) {
    const to = owner ? owner.name : 'المالك';
    db.prepare("UPDATE notifications SET escalated_at = datetime('now'), escalated_to = ? WHERE id = ?").run(to, row.id);
    // Escalation goes to the owner's own proven address, never to a number that
    // was only typed somewhere.
    const delivered = [
      deliver(db, businessId, row, 'whatsapp', pref.whatsapp, st, now, transport, tz, {
        recipient: owner, escalation: true, subject: 'تصعيد: ',
        provider: providerStates ? providerStates.whatsapp : null,
      }),
      deliver(db, businessId, row, 'email', pref.email, st, now, transport, tz, {
        recipient: owner, escalation: true, subject: 'تصعيد: ',
        provider: providerStates ? providerStates.email : null,
      }),
    ];
    const status = delivered.some((entry) => entry && entry.status === 'sent') ? 'sent'
      : delivered.some((entry) => entry && entry.status === 'sending') ? 'sending'
      : delivered.some((entry) => entry && entry.status === 'skipped') ? 'skipped' : 'blocked';
    const esc = db.prepare(
      'INSERT INTO notification_escalations (business_id, notification_id, session_id, to_name, to_phone, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(businessId, row.id, row.session_id || null, to, (owner && owner.phone) || st.notify_phone || null,
      'no_ack_' + minutes + 'm', status);
    if (owner && owner.id) {
      deliverPush(db, businessId, row, pref, st, now, tz, false, owner, { push: opts.push });
    }
    out.push({ notification: row.id, escalation: esc.lastInsertRowid, to, status });
  }
  return { ok: true, escalated: out };
}

function escalations(db, businessId, limit) {
  return db.prepare('SELECT * FROM notification_escalations WHERE business_id = ? ORDER BY id DESC LIMIT ?')
    .all(businessId, Math.min(50, Number(limit) || 10));
}

/* ---------------- the feed ---------------- */

// The centre's tabs. Phase-one alerts keep their place in front of everything
// that came after them, so a nightly hold notice is never buried under a
// technical failure a technician is already looking at.
const PHASE_ONE_KINDS = ['booking', 'cancellation', 'waitlist', 'handoff', 'unanswered', 'automation', 'limit'];
const TABS = [
  { key: 'all', label: 'الكل', kinds: null },
  { key: 'bookings', label: 'الحجوزات', kinds: ['booking', 'cancellation', 'waitlist'] },
  { key: 'chats', label: 'المحادثات', kinds: ['handoff', 'unanswered', 'automation'] },
  { key: 'send', label: 'الإرسال', kinds: ['send_failure'] },
  { key: 'system', label: 'النظام', kinds: ['system', 'limit'] },
  { key: 'backup', label: 'النسخ الاحتياطي', kinds: ['backup_failure'] },
];

function tabOf(key) {
  const wanted = String(key || 'all');
  return TABS.find((tab) => tab.key === wanted) || TABS[0];
}

// Every tab with its counts, so the screen can say how much is waiting behind
// each one without querying per tab.
function tabCounts(db, businessId, viewer) {
  const scope = viewerClause(viewer);
  const rows = db.prepare(
    'SELECT kind, COUNT(*) AS c, SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS u FROM notifications' +
    ' WHERE business_id = ? AND inapp = 1' + scope.sql + ' GROUP BY kind'
  ).all(businessId, ...scope.params);
  const byKind = new Map(rows.map((row) => [row.kind, { c: Number(row.c) || 0, u: Number(row.u) || 0 }]));
  const out = {};
  for (const tab of TABS) {
    const keys = tab.kinds || [...byKind.keys()];
    out[tab.key] = keys.reduce((sum, key) => {
      const hit = byKind.get(key) || { c: 0, u: 0 };
      return { c: sum.c + hit.c, u: sum.u + hit.u };
    }, { c: 0, u: 0 });
  }
  return out;
}

function feed(db, businessId, options) {
  const o = options || {};
  const tab = tabOf(o.tab);
  const limit = Math.min(200, Number(o.limit) || 60);
  const viewer = viewerClause(o.viewer);
  const params = [businessId, ...viewer.params];
  let where = 'business_id = ? AND inapp = 1' + viewer.sql;
  if (tab.kinds) {
    where += ' AND kind IN (' + tab.kinds.map(() => '?').join(',') + ')';
    params.push(...tab.kinds);
  }
  const rows = db.prepare('SELECT * FROM notifications WHERE ' + where + ' ORDER BY id DESC LIMIT ?')
    .all(...params, limit);
  if (!tab.kinds) {
    const rank = (row) => (PHASE_ONE_KINDS.includes(row.kind) ? 0 : 1);
    rows.sort((a, b) => (rank(a) - rank(b)) || (b.id - a.id));
  }
  return { tab: tab.key, rows, counts: tabCounts(db, businessId, o.viewer) };
}

// Why a message did not go out, in the words the desk can act on. The provider's
// own code stays after it, for whoever debugs the channel.
const SEND_WHY_AR = {
  no_template: 'ما فيه قالب واتساب معتمد',
  not_connected: 'قناة الواتساب مو مربوطة',
  outside_window: 'آخر رسالة من المريض أقدم من 24 ساعة',
  no_channel: 'ما فيه قناة توصل للمريض',
  skipped: 'الإرسال ما تم',
};

function whyAr(key) {
  const code = String(key || '');
  if (SEND_WHY_AR[code]) return SEND_WHY_AR[code];
  if (/network|ECONN|timeout|fetch/i.test(code)) return 'الاتصال بخدمة واتساب ما استجاب';
  if (/131030|not in allowed/i.test(code)) return 'الرقم مو مسموح في حساب واتساب';
  if (/131047|re-?engagement/i.test(code)) return 'المحادثة مسكّرة ويحتاج قالب';
  return 'تعذّر الإرسال';
}

// A message that did not go out is a system fact, not a booking line. One row
// per clinic per hour per reason, however many attempts failed inside it.
function noticeSendFailure(db, businessId, info) {
  const i = info || {};
  const hour = new Date().toISOString().slice(0, 13);
  const why = String(i.error || 'unknown').slice(0, 120);
  return emit(db, businessId, {
    kind: 'send_failure',
    title: 'رسالة ما وصلت' + (i.what ? ' — ' + i.what : ''),
    body: (i.phone ? 'الرقم ' + i.phone + ' · ' : '') + 'السبب: ' + whyAr(why) + ' (' + why + ')' + (i.detail ? ' · ' + i.detail : ''),
    entityType: i.entityType || null,
    entityId: i.entityId == null ? null : String(i.entityId),
    href: '/notifications/inbox?tab=send',
  }, { dedupeKey: 'send-failure:' + businessId + ':' + why + ':' + hour });
}

// A backup that failed is the clinic's data too, not only the platform's
// problem, so each clinic hears about it once a day and nobody hears it twice.
function noticeBackupFailure(db, businessId, info) {
  const i = info || {};
  const day = new Date().toISOString().slice(0, 10);
  return emit(db, businessId, {
    kind: 'backup_failure',
    title: 'ما أخذنا نسخة احتياطية اليوم',
    body: 'نسخة قاعدة البيانات ما نجحت · السبب: ' + String(i.reason || 'تعذّر أخذ النسخة').slice(0, 160)
      + ' · آخر نسخة سليمة تبقى مكانها، والفريق التقني يحتاج يتدخل.',
    href: '/notifications/inbox?tab=backup',
  }, { dedupeKey: 'backup-failure:' + businessId + ':' + day });
}

// One viewer's feed: the whole clinic's broadcasts, plus what is assigned to
// them, minus what they did themselves.
function viewerClause(viewer) {
  if (!viewer || viewer.isAdmin) return { sql: '', params: [] };
  const staffId = viewer.staffId == null ? -1 : Number(viewer.staffId);
  return {
    sql: ' AND (assignee_staff_id IS NULL OR assignee_staff_id = ?) AND (actor_staff_id IS NULL OR actor_staff_id <> ?)',
    params: [staffId, staffId],
  };
}

function list(db, businessId, opts) {
  const options = opts || {};
  const limit = Math.min(100, Number(options.limit) || 40);
  const viewer = viewerClause(options.viewer);
  return db.prepare(
    'SELECT * FROM notifications WHERE business_id = ? AND inapp = 1' + viewer.sql + ' ORDER BY id DESC LIMIT ?'
  ).all(businessId, ...viewer.params, limit);
}

function unread(db, businessId, viewer) {
  const scope = viewerClause(viewer);
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM notifications WHERE business_id = ? AND inapp = 1 AND read_at IS NULL' + scope.sql
  ).get(businessId, ...scope.params);
  return row ? row.c : 0;
}

function markRead(db, businessId, id, by) {
  const row = db.prepare('SELECT * FROM notifications WHERE id = ? AND business_id = ?').get(id, businessId);
  if (!row) return null;
  if (!row.read_at) {
    db.prepare("UPDATE notifications SET read_at = datetime('now'), ack_at = COALESCE(ack_at, datetime('now')), read_by = ? WHERE id = ?")
      .run(String(by || '').slice(0, 80) || null, id);
  }
  return db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
}

function markAllRead(db, businessId, by, viewer) {
  const scope = viewerClause(viewer);
  const info = db.prepare(
    "UPDATE notifications SET read_at = datetime('now'), ack_at = COALESCE(ack_at, datetime('now')), read_by = ? WHERE business_id = ? AND read_at IS NULL" + scope.sql
  ).run(String(by || '').slice(0, 80) || null, businessId, ...scope.params);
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
  const providerStates = opts.providers || (opts.transport ? null : require('./providers').state(db, businessId));
  const owner = ownerOf(db, businessId);
  const sent = [];
  const wants = ['whatsapp', 'email'].filter((channel) => {
    const anyKind = KIND_KEYS.some((kind) => prefs(db, businessId)[kind][channel]);
    return anyKind;
  });
  for (const channel of wants) {
    const proved = owner ? require('./verify').verifiedTarget(db, businessId, owner.id, channel) : null;
    const target = proved ? proved.address : null;
    const optin = channel === 'whatsapp' ? st.whatsapp_optin : st.email_optin;
    if (!optin) { sent.push(log(db, businessId, null, 'digest', 'blocked', 'no_optin', channel, at.day)); continue; }
    if (!target) { sent.push(log(db, businessId, null, 'digest', 'skipped', 'unverified_target', channel, at.day)); continue; }
    if (providerStates && providerStates[channel] && providerStates[channel].live === false) {
      sent.push(log(db, businessId, null, 'digest', 'skipped', 'provider_not_configured', providerStates[channel].missing || channel, at.day));
      continue;
    }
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
  const escalation = escalate(db, businessId, opts);
  return { digest, limits, escalation };
}

module.exports = {
  KINDS, KIND_KEYS, CHANNELS,
  settings, saveSettings, saveTemplates, prefs, savePrefs,
  emit, list, groups, feed, TABS, tabOf, tabCounts, PHASE_ONE_KINDS, noticeSendFailure, noticeBackupFailure, unread, markRead, markAllRead,
  maybeDigest, checkLimits, tick, inQuietHours, outboundToday, log, local, timezoneOf, digestText,
  defaultTransport, linkFor, linkLabel, messageText,
  recipientFor, assign, ownerOf, staffRow,
  mute, unmute, mutes, isMuted, muteUntil,
  escalate, escalations,
  viewerClause, utc,
};
