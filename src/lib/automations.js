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
const plans = require('./plans');

const KINDS = [
  {
    key: 'followup',
    label: 'متابعة بعد المحادثة',
    delay: 60,
    min: 5,
    max: 2880,
    unit: 'دقيقة بعد إغلاق المحادثة',
    label_en: 'Follow-up after the conversation',
    unit_en: 'minutes after the conversation closes',
    desc_en: 'One message once the conversation closes, asking the patient whether anything is still open.',
    desc: 'رسالة وحدة بعد ما تنقفل المحادثة، تسأل المريض لو باقي شي.',
    template: 'هلا {{name}}، طمّنا عليك بعد زيارتك لـ{{clinic}}. لو باقي عندك أي سؤال أنا موجود.',
  },
  {
    key: 'review',
    label: 'طلب تقييم',
    delay: 120,
    min: 15,
    max: 10080,
    unit: 'دقيقة بعد نهاية الزيارة',
    label_en: 'Review request',
    unit_en: 'minutes after the visit ends',
    desc_en: 'After the visit we ask the patient for a review that lifts the clinic\'s ranking. The link comes from the settings below.',
    desc: 'بعد الزيارة، نطلب من المريض تقييم يرفع ترتيب العيادة. الرابط من الإعدادات تحت.',
    template: 'هلا {{name}}، عسى زيارتك كانت مريحة. تقييمك يفرق معنا: {{review_link}}',
  },
  {
    key: 'reminder',
    label: 'تذكير بالموعد',
    delay: 1440,
    min: 30,
    max: 4320,
    unit: 'دقيقة قبل الموعد',
    label_en: 'Appointment reminder',
    unit_en: 'minutes before the appointment',
    desc_en: 'A reminder before the appointment with the patient, the doctor, the date and the time, and the patient can confirm or ask for a change.',
    // Two reminders by default, each one sent once: a day before, and again two
    // hours before. The clinic edits the list.
    leads: [1440, 120],
    desc: 'تذكير قبل الموعد فيه اسم المريض والطبيب والتاريخ والوقت، والمريض يرد يأكد أو يطلب تغيير.',
    template: 'هلا {{name}}، نذكّرك بموعدك مع {{doctor}} في {{clinic}} يوم {{date}} الساعة {{time}}.\n'
      + 'رد بـ«أكد» ليوصلك الموعد، أو «أبي أغيّره» ونعطيك أقرب وقت ثاني.',
  },
  {
    key: 'no_show',
    label: 'لم يحضر: عرض إعادة حجز',
    delay: 60,
    min: 15,
    max: 2880,
    unit: 'دقيقة بعد الموعد',
    label_en: 'No-show: offer a rebook',
    unit_en: 'minutes after the appointment',
    desc_en: 'When the front desk marks a booking a no-show, a message offers to book again.',
    desc: 'لما الاستقبال يعلّم الحجز «لم يحضر»، تنرسل رسالة تعرض عليه يحجز من جديد.',
    template: 'فاتنا نلقاك اليوم في {{clinic}} يا {{name}}. تحب نحجزلك موعد ثاني مع {{doctor}}؟ رد علينا ونعطيك أقرب الأوقات.',
  },
  {
    key: 'reactivate',
    label: 'إعادة تنشيط',
    delay: 43200,
    min: 1440,
    max: 525600,
    unit: 'دقيقة من آخر زيارة',
    label_en: 'Win-back',
    unit_en: 'minutes since the last visit',
    desc_en: 'For a patient who has not come back for a while, a friendly message with a small offer.',
    desc: 'للمريض اللي ما رجع من مدة، رسالة ودّية مع عرض بسيط.',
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
    'INSERT OR IGNORE INTO automations (business_id, kind, enabled, delay_minutes, template, lead_minutes) VALUES (?, ?, 0, ?, ?, ?)'
  );
  for (const kind of KINDS) {
    insert.run(businessId, kind.key, kind.delay, kind.template, kind.leads ? kind.leads.join(',') : null);
  }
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


// A change to one automation, recorded with who made it: on, off, how long
// before the appointment, and the words themselves.
function save(db, businessId, kind, body, actor) {
  const audit = require('./audit');
  const before = get(db, businessId, kind);
  const result = saveInner(db, businessId, kind, body);
  if (!result) return result;
  const after = get(db, businessId, kind);
  const name = (KIND_MAP[kind] ? KIND_MAP[kind].label : kind) + ' — ';
  audit.record(db, businessId, 'automations', audit.diff(
    { enabled: before ? before.enabled : '', delay_minutes: before ? before.delay_minutes : '', template: before ? before.template : '' },
    { enabled: after.enabled, delay_minutes: after.delay_minutes, template: after.template },
    { enabled: name + 'مفعّلة', delay_minutes: name + 'المدة قبل الإرسال', template: name + 'نص الرسالة' }
  ), actor || 'الفريق');
  return result;
}

function saveInner(db, businessId, kind, body) {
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
  // A kind with lead times keeps them as a list; the single delay stays as the
  // longest lead so an older screen or an older database reads something sane.
  let leads = before ? before.lead_minutes : null;
  if (data.lead_minutes != null && String(data.lead_minutes).trim() !== '') {
    const wanted = String(data.lead_minutes).split(',').map((part) => Number(String(part).trim()))
      .filter((n) => Number.isFinite(n) && n > 0)
      .map((n) => Math.min(meta.max, Math.max(meta.min, Math.round(n))));
    if (wanted.length) leads = [...new Set(wanted)].sort((a, b) => b - a).slice(0, 3).join(',');
  }
  // The single delay stays the longest lead, so anything that reads only that
  // column still waits the right amount for the first reminder.
  const longest = leads ? Math.max(...String(leads).split(',').map(Number).filter(Boolean)) : 0;
  const delayOut = meta.leads && longest ? Math.min(meta.max, Math.max(meta.min, longest)) : delay;
  db.prepare('UPDATE automations SET enabled = ?, delay_minutes = ?, template = ?, lead_minutes = ?, updated_at = datetime(\'now\') WHERE id = ?')
    .run(enabled, delayOut, template, leads, before.id);
  return get(db, businessId, kind);
}

function logRows(db, businessId, limit) {
  return db.prepare(
    `SELECT l.*, a.kind FROM automation_log l LEFT JOIN automations a ON a.id = l.automation_id
      WHERE l.business_id = ? ORDER BY l.id DESC LIMIT ?`
  ).all(businessId, limit || 20);
}

// The lead times this clinic wants, in minutes before the visit. A single
// number in the old column still works, so nothing already saved is lost.
function leadsOf(automation) {
  const meta = KIND_MAP[automation && automation.kind] || {};
  const raw = String((automation && automation.lead_minutes) || '').trim();
  const parsed = raw.split(',').map((part) => Number(String(part).trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
    .map((n) => Math.min(meta.max || 4320, Math.max(meta.min || 5, Math.round(n))));
  const fallback = Number(automation && automation.delay_minutes);
  const list = parsed.length ? parsed
    : (Number.isFinite(fallback) && fallback > 0 ? [fallback] : (meta.leads || [1440]));
  return [...new Set(list)].sort((a, b) => a - b);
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
      `SELECT b.*, s.name AS service_name, d.name AS doctor_name
         FROM bookings b LEFT JOIN services s ON s.id = b.service_id
         LEFT JOIN doctors d ON d.id = b.doctor_id
        WHERE b.business_id = ? AND b.status = 'confirmed' ORDER BY b.start_at LIMIT 200`
    ).all(biz.id);
    // Each lead has its own window: the 24-hour reminder is for visits that are
    // between two hours and a day away, the 2-hour one for visits inside two
    // hours. A lead whose window has passed is not sent late, and a cancelled
    // booking is never in this list at all because only 'confirmed' rows are.
    const leads = leadsOf(automation);
    for (const row of rows) {
      const startMs = bookingMs(row.start_at);
      if (startMs == null) continue;
      const diff = startMs - nowMs;
      if (diff <= 0) continue;
      leads.forEach((lead, index) => {
        const lower = index === 0 ? 0 : leads[index - 1];
        if (diff > lead * 60000 || diff <= lower * 60000) return;
        out.push({
          ref: 'booking:' + row.id + ':' + lead,
          phone: row.patient_phone,
          name: row.patient_name,
          vars: {
            name: row.patient_name || 'هلا بك',
            clinic: biz.name,
            doctor: row.doctor_name || 'الطبيب',
            service: row.service_name || '',
            date: formatDateAr(String(row.start_at).slice(0, 10)),
            time: formatTimeAr(String(row.start_at).slice(11, 16)),
          },
        });
      });
    }
    return out;
  }

  // A no-show message is for the visit the desk already marked, and it waits
  // the clinic's delay after the appointment so it does not land while the
  // patient is still in the car park.
  if (automation.kind === 'no_show') {
    const rows = db.prepare(
      `SELECT b.*, s.name AS service_name, d.name AS doctor_name
         FROM bookings b LEFT JOIN services s ON s.id = b.service_id
         LEFT JOIN doctors d ON d.id = b.doctor_id
        WHERE b.business_id = ? AND b.status = 'no_show' ORDER BY b.start_at DESC LIMIT 200`
    ).all(biz.id);
    for (const row of rows) {
      const startMs = bookingMs(row.start_at);
      if (startMs == null || nowMs - startMs < delayMs) continue;
      if (nowMs - startMs > 30 * 86400000) continue; // a month-old no-show is not worth a nudge
      out.push({
        ref: 'booking:' + row.id + ':noshow',
        phone: row.patient_phone,
        name: row.patient_name,
        vars: {
          name: row.patient_name || 'هلا بك',
          clinic: biz.name,
          doctor: row.doctor_name || 'الطبيب',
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
  // The patient's own language, read from the conversation this message belongs
  // to: a reminder in Arabic to someone who wrote to us in English is a
  // reminder they cannot read.
  const lang = thread ? (JSON.parse(thread.state || '{}').lang || 'ar') : 'ar';
  if (lang === 'en') text = require('./patient-copy').lines([text])[0];
  if (thread) bot.addMessage(db, thread.id, 'bot', text);

  const win = thread ? booking.freeTextWindow(db, thread.id) : { inside: false };
  if (!win.inside) {
    const name = whatsapp.templates(db, biz.id).reminder;
    if (!name) {
      // Say it where the clinic reads it: the message is in the thread, and it
      // did not go to the phone because there is no approved template.
      if (thread) {
        bot.addMessage(db, thread.id, 'bot',
          '⚠️ هذي الرسالة ما وصلت للجوال: تحتاج قالب معتمد من ميتا في صفحة القنوات، أو إن المريض يكتب لنا خلال 24 ساعة.');
      }
      return { ok: false, channel: 'thread', error: 'no_template' };
    }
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
    // A clinic that is suspended, or whose trial ran out, sends nothing. The
    // messages would go out on the platform's number and be paid for by nobody.
    const sub = plans.state(db, biz.id);
    if (sub.status === 'suspended' || sub.status === 'expired') {
      results.push({ businessId: biz.id, kind: null, status: 'skipped_' + sub.status });
      continue;
    }
    const nowParts2 = nowParts(biz.timezone || 'Asia/Riyadh', now);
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
            titleEn: 'A reminder was not sent',
            body: 'مر 24 ساعة على آخر رسالة من المريض، وواتساب ما يقبل نص حر بعدها. أضف قالب تذكيرات معتمد من شاشة الإشعارات.',
            bodyEn: '24 hours have passed since the patient last wrote, and WhatsApp does not accept free text after that. Add an approved reminder template from the notifications screen.',
            entityType: 'automation',
            entityId: automation.id,
            href: '/notifications',
          }, { dedupeKey: 'no_template:' + automation.id + ':' + ctx.nowLocal.date });
        }
        db.prepare('UPDATE automation_log SET status = ?, error = ? WHERE id = ?')
          .run(sent.ok ? 'sent' : 'failed', sent.ok ? null : sent.error, inserted.lastInsertRowid);
        // A reminder that went out is part of the booking's own story, so the
        // receptionist reading the timeline sees it next to the visit it is for.
        const ref = String(candidate.ref || '');
        if (ref.startsWith('booking:')) {
          const bookingId = Number(ref.split(':')[1]);
          const LINE = {
            reminder: ['reminder_sent', 'reminder_failed'],
            followup: ['followup_sent', 'followup_sent'],
            review: ['review_sent', 'review_sent'],
            no_show: ['no_show_message_sent', 'no_show_message_sent'],
          }[automation.kind];
          if (bookingId && LINE) {
            const lead = ref.split(':')[2];
            booking.logEvent(db, {
              businessId: biz.id,
              bookingId,
              kind: sent.ok ? LINE[0] : LINE[1],
              actor: 'الأتمتة',
              actorKind: 'system',
              detail: sent.ok
                ? (/^\d+$/.test(lead || '') ? 'قبل الموعد بـ ' + lead + ' دقيقة، على ' + candidate.phone : 'على ' + candidate.phone)
                : 'السبب: ' + (sent.error === 'no_template' ? 'ما فيه قالب معتمد' : String(sent.error || 'غير معروف')),
            });
          }
        }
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
  leadsOf,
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
