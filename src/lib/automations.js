'use strict';
// Post-chat automations: a follow-up after the conversation closes, a review
// request after the visit, an appointment reminder, and a win-back for
// customers who stopped coming. Each one: toggle, delay, editable Arabic
// template, quiet hours, at most one send per trigger, and a log.

const bot = require('./bot');
const booking = require('./booking');
const notifications = require('./notifications');
const { nowParts, formatDateAr, formatTimeAr } = require('./time');
const whatsapp = require('./whatsapp');

const KINDS = [
  {
    key: 'followup',
    label: 'متابعة بعد المحادثة',
    delay: 60,
    min: 5,
    max: 2880,
    unit: 'دقيقة بعد إغلاق المحادثة',
    desc: 'رسالة وحدة بعد ما تنقفل المحادثة، تسأل العميل لو باقي شي.',
    template: 'هلا {{name}}، طمّنا عليك بعد زيارتك لعيادة {{clinic}}. لو باقي عندك أي سؤال أنا موجود.',
  },
  {
    key: 'review',
    label: 'طلب تقييم',
    delay: 120,
    min: 15,
    max: 10080,
    unit: 'دقيقة بعد نهاية الزيارة',
    desc: 'بعد الزيارة، نطلب من العميل تقييم يرفع ترتيب العيادة. الرابط من الإعدادات تحت.',
    template: 'هلا {{name}}، عسى زيارتك كانت مريحة. تقييمك يفرق معنا: {{review_link}}',
  },
  {
    key: 'reminder',
    label: 'تذكير بالموعد',
    delay: 1440,
    min: 30,
    max: 4320,
    unit: 'دقيقة قبل الموعد',
    desc: 'تذكير قبل الموعد، فيه التاريخ والوقت والخدمة.',
    template: 'تذكير بموعدك في {{clinic}} يوم {{date}} الساعة {{time}} لـ{{service}}. لو تحتاج تغيّره كلّمنا.',
  },
  {
    key: 'reactivate',
    label: 'إعادة تنشيط',
    delay: 43200,
    min: 1440,
    max: 525600,
    unit: 'دقيقة من آخر زيارة',
    desc: 'للعميل اللي ما رجع من مدة، رسالة ودّية مع عرض بسيط.',
    template: 'هلا {{name}}، صار لك فترة ما شفناك في {{clinic}}. تحب نحجز لك موعد؟',
  },
];

const KIND_MAP = KINDS.reduce((out, kind) => Object.assign(out, { [kind.key]: kind }), {});

function isQuiet(timeHHMM, start, end) {
  const a = String(start || '').trim();
  const b = String(end || '').trim();
  if (!/^\d{2}:\d{2}$/.test(a) || !/^\d{2}:\d{2}$/.test(b) || a === b) return false;
  const t = String(timeHHMM || '').slice(0, 5);
  if (a < b) return t >= a && t < b;
  return t >= a || t < b;
}

function ensureDefaults(db, businessId) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO automations (business_id, kind, enabled, delay_minutes, template) VALUES (?, ?, 0, ?, ?)'
  );
  for (const kind of KINDS) insert.run(businessId, kind.key, kind.delay, kind.template);
}

function list(db, businessId) {
  ensureDefaults(db, businessId);
  const rows = db.prepare('SELECT * FROM automations WHERE business_id = ?').all(businessId);
  const byKind = rows.reduce((out, row) => Object.assign(out, { [row.kind]: row }), {});
  return KINDS.map((kind) => Object.assign({}, kind, byKind[kind.key] || {}, {
    kind: kind.key,
    enabled: Boolean(byKind[kind.key] && byKind[kind.key].enabled),
  }));
}

function get(db, businessId, kind) {
  ensureDefaults(db, businessId);
  return db.prepare('SELECT * FROM automations WHERE business_id = ? AND kind = ?').get(businessId, kind) || null;
}

function save(db, businessId, kind, body) {
  const meta = KIND_MAP[kind];
  if (!meta) return null;
  const before = get(db, businessId, kind);
  const data = body || {};
  const enabled = String(data.enabled || '') === '1' ? 1 : 0;
  const rawDelay = Number(data.delay_minutes);
  const delay = Number.isFinite(rawDelay) && rawDelay > 0
    ? Math.min(meta.max, Math.max(meta.min, Math.round(rawDelay)))
    : (before ? before.delay_minutes : meta.delay);
  const template = String(data.template || '').trim().slice(0, 900) || (before ? before.template : meta.template);
  db.prepare('UPDATE automations SET enabled = ?, delay_minutes = ?, template = ?, updated_at = datetime(\'now\') WHERE id = ?')
    .run(enabled, delay, template, before.id);
  return get(db, businessId, kind);
}

function logRows(db, businessId, limit) {
  return db.prepare(
    `SELECT l.*, a.kind FROM automation_log l LEFT JOIN automations a ON a.id = l.automation_id
      WHERE l.business_id = ? ORDER BY l.id DESC LIMIT ?`
  ).all(businessId, limit || 20);
}

function render(template, vars) {
  return String(template || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (all, key) => {
    const value = vars[key];
    return value == null ? '' : String(value);
  });
}

function digits(value) {
  return String(value || '').replace(/[^\d]/g, '');
}

// Local wall-clock milliseconds, so bookings and "now" compare in the clinic's
// own timezone without any tz library.
function localMs(dateStr, timeStr) {
  const date = String(dateStr || '').slice(0, 10);
  const time = String(timeStr || '00:00').slice(0, 5);
  const ms = Date.parse(date + 'T' + time + ':00Z');
  return Number.isFinite(ms) ? ms : null;
}

function bookingMs(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  return localMs(text.slice(0, 10), text.slice(11, 16));
}

// The clinic's thread with this customer, created if there is none yet.
function threadFor(db, businessId, phone, name) {
  const clean = digits(phone);
  if (!clean) return null;
  const existing = db.prepare(
    `SELECT * FROM chat_sessions WHERE business_id = ?
       AND REPLACE(REPLACE(customer_phone, '+', ''), ' ', '') = ? ORDER BY updated_at DESC LIMIT 1`
  ).get(businessId, clean);
  if (existing) return existing;
  const id = bot.createSession(db, businessId);
  db.prepare("UPDATE chat_sessions SET customer_phone = ?, customer_name = ? WHERE id = ?").run(clean, name || null, id);
  return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id);
}

// "stop if the customer replies": any customer message after this moment means
// they are already talking to us.
function customerWroteSince(db, businessId, phone, sinceMs) {
  const clean = digits(phone);
  if (!clean) return false;
  const rows = db.prepare(
    `SELECT m.created_at FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
      WHERE s.business_id = ? AND m.role = 'user'
        AND REPLACE(REPLACE(s.customer_phone, '+', ''), ' ', '') = ?
      ORDER BY m.id DESC LIMIT 1`
  ).all(businessId, clean);
  if (!rows.length) return false;
  const ms = Date.parse(String(rows[0].created_at).replace(' ', 'T') + 'Z');
  return Number.isFinite(ms) && ms > sinceMs;
}

function candidatesFor(db, biz, automation, ctx) {
  const nowLocal = ctx.nowLocal;
  const nowMs = ctx.nowLocalMs;
  const delayMs = Number(automation.delay_minutes) * 60000;
  const out = [];

  if (automation.kind === 'followup') {
    const cutoff = new Date(ctx.nowMs - delayMs).toISOString().slice(0, 19).replace('T', ' ');
    const rows = db.prepare(
      `SELECT * FROM chat_sessions
        WHERE business_id = ? AND status = 'done' AND handled_at IS NOT NULL AND customer_phone IS NOT NULL
          AND handled_at <= ? ORDER BY handled_at LIMIT 50`
    ).all(biz.id, cutoff);
    for (const row of rows) {
      if (customerWroteSince(db, biz.id, row.customer_phone, Date.parse(String(row.handled_at).replace(' ', 'T') + 'Z'))) continue;
      out.push({
        ref: 'session:' + row.id,
        phone: row.customer_phone,
        name: row.customer_name,
        vars: { name: row.customer_name || 'هلا بك', clinic: biz.name },
      });
    }
    return out;
  }

  if (automation.kind === 'review') {
    const rows = db.prepare(
      `SELECT b.*, s.name AS service_name FROM bookings b LEFT JOIN services s ON s.id = b.service_id
        WHERE b.business_id = ? AND b.status = 'confirmed' ORDER BY b.start_at DESC LIMIT 200`
    ).all(biz.id);
    for (const row of rows) {
      const endMs = bookingMs(row.end_at);
      if (endMs == null || nowMs - endMs < delayMs) continue;
      if (nowMs - endMs > delayMs + 3 * 86400000) continue; // too old to ask
      if (customerWroteSince(db, biz.id, row.patient_phone, endMs)) continue;
      out.push({
        ref: 'booking:' + row.id,
        phone: row.patient_phone,
        name: row.patient_name,
        vars: {
          name: row.patient_name || 'هلا بك',
          clinic: biz.name,
          service: row.service_name || '',
          date: formatDateAr(String(row.start_at).slice(0, 10)),
          time: formatTimeAr(String(row.start_at).slice(11, 16)),
          review_link: biz.review_link || '',
        },
      });
    }
    return out;
  }

  if (automation.kind === 'reminder') {
    const rows = db.prepare(
      `SELECT b.*, s.name AS service_name FROM bookings b LEFT JOIN services s ON s.id = b.service_id
        WHERE b.business_id = ? AND b.status = 'confirmed' ORDER BY b.start_at LIMIT 200`
    ).all(biz.id);
    for (const row of rows) {
      const startMs = bookingMs(row.start_at);
      if (startMs == null) continue;
      const diff = startMs - nowMs;
      if (diff <= 0 || diff > delayMs) continue;
      out.push({
        ref: 'booking:' + row.id,
        phone: row.patient_phone,
        name: row.patient_name,
        vars: {
          name: row.patient_name || 'هلا بك',
          clinic: biz.name,
          service: row.service_name || '',
          date: formatDateAr(String(row.start_at).slice(0, 10)),
          time: formatTimeAr(String(row.start_at).slice(11, 16)),
        },
      });
    }
    return out;
  }

  if (automation.kind === 'reactivate') {
    const rows = db.prepare('SELECT * FROM customers WHERE business_id = ? ORDER BY id LIMIT 500').all(biz.id);
    for (const row of rows) {
      const last = db.prepare(
        "SELECT start_at FROM bookings WHERE business_id = ? AND REPLACE(REPLACE(patient_phone,'+',''),' ','') = ? AND status = 'confirmed' ORDER BY start_at DESC LIMIT 1"
      ).get(biz.id, digits(row.phone));
      const lastMs = last ? bookingMs(last.start_at) : localMs(String(row.created_at).slice(0, 10), '00:00');
      if (lastMs == null || nowMs - lastMs < delayMs) continue;
      if (customerWroteSince(db, biz.id, row.phone, nowMs - 86400000)) continue;
      out.push({
        ref: 'customer:' + row.id,
        phone: row.phone,
        name: row.name,
        vars: { name: row.name || 'هلا بك', clinic: biz.name },
      });
    }
    return out;
  }

  return out;
}

// One approved template carries every automation: name, clinic, service, date,
// time, link, in that order. A kind that has no appointment or no link leaves
// those placeholders empty rather than shifting the ones before them.
function templateParams(candidate) {
  const vars = candidate.vars || {};
  return [vars.name || '', vars.clinic || '', vars.service || '', vars.date || '', vars.time || '', vars.link || vars.review_link || ''];
}

// Sends one automation message: into the clinic's thread, and out through
// WhatsApp when that channel is connected.
//
// A reminder is a business-initiated message. WhatsApp takes free text for 24
// hours after the patient's own last message and refuses it after that, so
// outside the window the same message goes out on the clinic's approved
// template. With no template there is nothing to send, and the log says so
// instead of claiming a delivery that never happened.
async function deliver(db, biz, automation, candidate, text, options) {
  const opts = options || {};
  const thread = threadFor(db, biz.id, candidate.phone, candidate.name);
  if (thread) bot.addMessage(db, thread.id, 'bot', text);

  const win = thread ? booking.freeTextWindow(db, thread.id) : { inside: false };
  if (!win.inside) {
    const name = whatsapp.templates(db, biz.id).reminder;
    if (!name) return { ok: false, channel: 'thread', error: 'no_template' };
    const sent = await whatsapp.sendTemplate(db, biz.id, candidate.phone, name, templateParams(candidate), opts);
    if (sent && sent.ok) return { ok: true, channel: 'template', error: null };
    return { ok: false, channel: 'thread', error: (sent && sent.error) || 'unknown' };
  }

  const out = await whatsapp.sendToCustomer(db, biz.id, candidate.phone, text, opts);
  if (out && out.ok) return { ok: true, channel: 'whatsapp', error: null };
  // No WhatsApp channel: the message still reached the customer's thread on the
  // site, which is a real delivery. Any other failure is a real failure.
  if (out && out.error === 'not_connected') return { ok: true, channel: 'thread', error: null };
  return { ok: false, channel: 'thread', error: (out && out.error) || 'unknown' };
}

// One sweep: every enabled automation of every clinic (or one clinic).
async function run(db, options) {
  const opts = options || {};
  const now = opts.now ? new Date(opts.now) : new Date();
  const businesses = opts.businessId
    ? db.prepare('SELECT * FROM businesses WHERE id = ?').all(opts.businessId)
    : db.prepare('SELECT * FROM businesses ORDER BY id').all();
  const results = [];

  for (const biz of businesses) {
    ensureDefaults(db, biz.id);
    const nowParts2 = nowParts(biz.timezone || 'Asia/Riyadh');
    const ctx = {
      nowMs: now.getTime(),
      nowLocal: nowParts2,
      nowLocalMs: localMs(nowParts2.date, nowParts2.time),
    };
    const quiet = isQuiet(nowParts2.time, biz.quiet_start || '22:00', biz.quiet_end || '07:00');
    const automations = db.prepare('SELECT * FROM automations WHERE business_id = ? AND enabled = 1').all(biz.id);

    for (const automation of automations) {
      if (quiet) {
        results.push({ businessId: biz.id, kind: automation.kind, status: 'skipped_quiet' });
        continue;
      }
      const candidates = candidatesFor(db, biz, automation, ctx);
      for (const candidate of candidates) {
        const text = render(automation.template, candidate.vars);
        const inserted = db.prepare(
          'INSERT OR IGNORE INTO automation_log (business_id, automation_id, kind, target, ref, body, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(biz.id, automation.id, automation.kind, candidate.phone, candidate.ref, text, 'pending');
        if (!inserted.changes) continue; // already sent for this trigger
        const sent = await deliver(db, biz, automation, candidate, text, opts);
        // A reminder nobody hears about is a patient who does not come. When the
        // clinic has no approved template there is nothing to send on, so the
        // desk is told once a day instead of the failure sitting in a log table
        // nobody opens.
        if (!sent.ok && sent.error === 'no_template') {
          notifications.emit(db, biz.id, {
            kind: 'automation',
            title: 'تذكير ما انرسل',
            body: 'مر ٢٤ ساعة على آخر رسالة من المريض، وواتساب ما يقبل نص حر بعدها. أضف قالب تذكيرات معتمد من شاشة الإشعارات.',
            entityType: 'automation',
            entityId: automation.id,
            href: '/notifications',
          }, { dedupeKey: 'no_template:' + automation.id + ':' + ctx.nowLocal.date });
        }
        db.prepare('UPDATE automation_log SET status = ?, error = ? WHERE id = ?')
          .run(sent.ok ? 'sent' : 'failed', sent.ok ? null : sent.error, inserted.lastInsertRowid);
        results.push({
          businessId: biz.id,
          kind: automation.kind,
          ref: candidate.ref,
          phone: candidate.phone,
          status: sent.ok ? 'sent' : 'failed',
          channel: sent.channel,
          error: sent.error,
        });
      }
    }
  }

  return results;
}

module.exports = {
  KINDS,
  KIND_MAP,
  isQuiet,
  ensureDefaults,
  list,
  get,
  save,
  logRows,
  render,
  candidatesFor,
  threadFor,
  run,
};
