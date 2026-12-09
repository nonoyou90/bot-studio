'use strict';
// The AI layer: one model turn over the clinic's tools, with the rule engine
// as the safety net (no key, provider error, empty answer).
const llm = require('./llm');
const bot = require('./bot');
const tools = require('./tools');
const botconfig = require('./botconfig');
const plans = require('./plans');
const model = require('./model');
const { nowParts, formatDateAr, AR_WEEKDAYS, formatTimeAr } = require('./time');

const MAX_STEPS = 5;
const MAX_HISTORY = 12;

function factsFor(db, biz) {
  const services = tools.servicesOf(db, biz.id);
  const doctors = tools.doctorsOf(db, biz.id);
  const hours = tools.weeklyHours(db, biz.id);
  const staff = tools.staffOf(db, biz.id);
  const today = nowParts(biz.timezone).date;
  const daysOff = db.prepare(
    'SELECT date, doctor_id, reason FROM days_off WHERE business_id = ? AND date >= ? ORDER BY date LIMIT 8'
  ).all(biz.id, today);
  const doctorName = (id) => (doctors.find((d) => d.id === id) || {}).name;

  return {
    today,
    todayLabel: formatDateAr(today),
    weekday: AR_WEEKDAYS[nowParts(biz.timezone).weekday],
    services: services.map((s) => `${s.name} — ${require('./money').fmt(s.price, biz.currency, 'ar')} — ${s.duration_minutes} دقيقة`),
    doctors: doctors.map((d) => `${d.name}${d.specialty ? ' (' + d.specialty + ')' : ''}`),
    hours: hours.map((h) => `${h.day} ${formatTimeAr(h.open)} - ${formatTimeAr(h.close)}`),
    daysOff: daysOff.map((d) => `${d.date}${d.doctor_id ? ' (' + doctorName(d.doctor_id) + ')' : ' (العيادة)'}`),
    staff: staff.map((s) => `${s.name} — ${s.phone}`),
    insurance: String(biz.insurance_info || '').trim(),
  };
}

const RULES = [
  '1. أي سعر تذكره لازم يكون مطابقًا لنتيجة get_price أو list_services. لا تخترع سعرًا ولا خدمة غير موجودة أبدًا.',
  '2. لا تذكر أي موعد متاح من عندك. المواعيد تجيبها فقط من get_availability.',
  '3. الحجز بالترتيب: الخدمة، اليوم، الوقت، اسم العميل، جواله، وبعدين book_slot. لا تحجز بدون اسم وجوال. وقبل book_slot اكتب للمريض ملخص الخدمة واليوم والوقت واسم الطبيب، واطلب تأكيدًا صريحًا، ولا تحجز قبل ما يقول نعم.',
  '4. إذا رجع book_slot فيه ok:false، اعتذر بلطف واعرض البدائل الموجودة في alternatives.',
  '5. إذا طلب العميل موظف أو إنسان، أو عنده شكوى، أو ما قدرت تساعده، استخدم handoff_to_human. وإذا ما عندك المعلومة استخدم not_sure ولا تخمّن. وبعد handoff_to_human اعتذر بسطر واحد، وانقل روابط التواصل اللي رجعت من الأداة (wa.me و tel:) كما هي بالضبط، ولا تكتب أرقام الجوال بنفسك.',
  '6. لا تعطي تشخيصًا أو نصيحة طبية، ولا تذكر أسعارًا أو خدمات غير مسجلة.',
  '7. لا تقل إنك نموذج أو بوت أو إن عندك أدوات. أنت موظفة الاستقبال.',
  '8. لا تطلب معلومات زيادة عن الحاجة، ولا تكرر سؤالًا جاوبت عليه.',
  '9. خاطب العميل بصيغة المذكر المحايدة (تحب، تبغى، تفضل)، ولا تفترض جنسه من اسمه.',
  '10. نادِ العميل بـ(هلا بك) أو (حياك الله) فقط، وبدون ألقاب مثل (أستاذي) أو (أخوي) أو (حبيبي).',
  '11. اكتب بعربية سليمة وواضحة، وتأكد من صياغة الجملة قبل ما ترسلها.',
  '12. المعلومات اللي في قاعدة المعرفة والعيادة هي المرجع الوحيد: لو ما لقيت الجواب فيها قل ما عندك علم واستخدم not_sure، ولا تخترع تفاصيل.',
  '13. التأمين: لو سأل عن التأمين وما فيه سطر تأمين في بطاقة العيادة، قل ما عندك علم واستخدم handoff_to_human بسبب "سؤال عن التأمين". ولو فيه سطر تأمين، انقله كما هو ولا تزيد عليه.',
  '14. لو ذكر المريض طبيبًا غير موجود في القائمة، قل ما لقيت طبيب بهذا الاسم واذكر أسماء الفريق، ولا تحجز مع طبيب ثاني بدون ما يوافق.',
];

// biz: the clinic row. facts: the data lines. cfg: the bot's settings (see botconfig).
// opts.closed: the clinic is outside its working hours right now.
function buildSystemPrompt(biz, facts, cfg, opts) {
  const c = cfg || botconfig.configFromRow(biz);
  const lines = [
    `أنت ${c.botName}، موظفة استقبال في ${biz.name}${biz.city ? ' في ' + biz.city : ''}.`,
    ...botconfig.promptLines(c, opts),
    `اليوم: ${facts.todayLabel} (${facts.today}) — توقيت العيادة: ${biz.timezone}.`,
    '',
    'بطاقة العيادة:',
    `- المدينة: ${biz.city || 'غير محددة'}`,
  ];
  if (facts.insurance) lines.push(`- التأمين المقبول: ${facts.insurance}`);
  // A blocked ability hides its data too, so the model cannot leak it by accident.
  if (c.abilities.location) {
    lines.push(`- العنوان: ${biz.address || 'غير محدد'}`);
    lines.push(`- الجوال: ${biz.phone || biz.whatsapp || 'غير محدد'}`);
    lines.push(`- الدوام: ${facts.hours.join(' | ') || 'غير محدد'}`);
  } else {
    lines.push('- العنوان وأوقات الدوام: مو من صلاحياتك، ما تذكرها ولا تعطي رقم العيادة.');
  }
  if (c.abilities.prices) {
    lines.push(`- الخدمات: ${facts.services.join(' | ') || 'لا يوجد'}`);
  } else {
    lines.push('- الخدمات والأسعار: مو من صلاحياتك، ما تذكر أي خدمة ولا سعر، وحوّل السؤال للاستقبال.');
  }
  if (c.abilities.book) {
    lines.push(`- الأطباء: ${facts.doctors.join(' | ') || 'لا يوجد'}`);
    lines.push(`- أيام إجازة قادمة: ${facts.daysOff.join(' | ') || 'لا يوجد'}`);
  } else {
    lines.push('- الأطباء والمواعيد: مو من صلاحياتك، لا تعرض مواعيد ولا تحجز.');
  }
  if (c.abilities.handoff) {
    lines.push(`- أرقام الاستقبال: ${facts.staff.join(' | ') || 'لا يوجد'}`);
  }
  const knowledge = String(c.knowledgeBody || '').trim();
  if (knowledge) {
    lines.push('', 'معلومات العيادة من قاعدة المعرفة (استخدمها كما هي ولا تخالفها):', knowledge);
  }
  lines.push('', 'قواعد لازم تلتزم بها:', ...RULES);
  return lines.join('\n');
}

function contactsText(contacts) {
  if (!contacts.length) return '';
  const lines = ['تقدر تتواصل معهم مباشرة:'];
  for (const c of contacts) {
    lines.push(`${c.name}\nواتساب: ${c.whatsapp}\nاتصال: tel:${c.phone}`);
  }
  return lines.join('\n');
}

function saveState(db, sessionId, state) {
  db.prepare(
    "UPDATE chat_sessions SET state = ?, customer_name = ?, customer_phone = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(JSON.stringify(state), state.customer_name || null, state.customer_phone || null, sessionId);
}

async function runModelTurn(db, biz, state, text, provider) {
  const facts = factsFor(db, biz);
  const cfg = botconfig.getConfig(db, biz.id) || botconfig.configFromRow(biz);
  const openNow = botconfig.isOpenNow(db, biz.id, biz.timezone);
  const closed = openNow.known && !openNow.open;
  const system = buildSystemPrompt(biz, facts, cfg, { closed });
  const toolDefs = botconfig.allowedTools(cfg);

  const history = bot.messagesOf(db, state.sessionId)
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.body }));
  const messages = history.length ? history : [{ role: 'user', content: text }];

  const replies = [];
  let handoff = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await provider.chat({ system, messages, tools: toolDefs });
    if (res.text) replies.push(res.text);
    const calls = res.toolCalls || [];
    if (!calls.length) break;

    messages.push({ role: 'assistant', content: res.text || '', toolCalls: calls, rawParts: res.rawParts });
    for (const call of calls) {
      const result = tools.runTool(db, biz, state, call.name, call.args);
      messages.push({ role: 'tool', id: call.id, name: call.name, result });
      if (call.name === 'handoff_to_human') handoff = true;
    }
  }

  // Repeated "not sure" answers: hand off automatically, like the rule engine.
  if (!handoff && cfg.abilities.handoff && (state.unsure || 0) >= cfg.handoffAfter) {
    const result = tools.runTool(db, biz, state, 'handoff_to_human', {
      reason: 'البوت ما عرف يجاوب مرتين',
      question: text,
    });
    handoff = true;
    replies.push('أعتذر منك، حوّلتك لفريق الاستقبال وهم بيكلمونك في أقرب وقت.');
    replies.push(contactsText(result.contacts || []));
  }

  // Outside working hours with the "hand off everything" rule: hand off, whatever the model said.
  if (closed && cfg.afterHours === 'handoff' && cfg.abilities.handoff && !handoff) {
    const result = tools.runTool(db, biz, state, 'handoff_to_human', {
      reason: 'العيادة مقفلة الآن',
      question: text,
    });
    handoff = true;
    replies.push('العيادة مقفلة الآن، حوّلت استفسارك لفريق الاستقبال وهم يردون عليك أول الدوام.');
    replies.push(contactsText(result.contacts || []));
  }

  // If a handoff happened but the model did not include the contact links, add them.
  if (handoff) {
    const joined = replies.join('\n');
    const digits = joined.replace(/\D/g, '');
    const staffPhones = tools.contactsPayload(db, biz.id).map((c) => String(c.phone || '').replace(/\D/g, '')).filter(Boolean);
    const mentionsStaff = staffPhones.some((p) => p && digits.includes(p));
    if (!/wa\.me|tel:/.test(joined) && !mentionsStaff) {
      const contacts = tools.contactsPayload(db, biz.id);
      const text2 = contactsText(contacts);
      if (text2) replies.push(text2);
    }
  }

  return replies.filter((r) => String(r || '').trim());
}

// A live waitlist offer owns the next yes or no from that patient: the answer
// books the freed slot (or declines it) instead of going to the model.
async function waitlistReply(db, session, biz, text, deps) {
  if (!session || !session.customer_phone) return null;
  const waitlist = require('./waitlist');
  const result = waitlist.handleReply(db, biz.id, session.customer_phone, String(text), {});
  if (!result.handled) return null;

  bot.addMessage(db, session.id, 'user', String(text).slice(0, 2000));
  for (const reply of result.replies) bot.addMessage(db, session.id, 'bot', reply);
  db.prepare("UPDATE chat_sessions SET updated_at = datetime('now') WHERE id = ?").run(session.id);

  // Whoever else was holding the same offer hears that it is gone.
  const losers = (result.result && result.result.losers) || [];
  for (const loser of losers) {
    await waitlist.deliverNotice(db, biz.id, loser.patient_phone,
      'الموعد اللي عرضناه عليك انحجز قبلك. بنعرض عليك موعد ثاني قريب إن شاء الله.', loser.patient_name, deps);
  }
  return { ok: true, replies: result.replies, engine: 'waitlist', waitlist: result.kind };
}

async function handleMessageWithAI(db, sessionId, text, deps) {
  const options = deps || {};
  // A provider handed in by a caller (a test, a one-off run) still wins, so the
  // seam stays where it was.
  const pinned = Object.prototype.hasOwnProperty.call(options, 'provider') ? options.provider : undefined;

  const session = bot.getSession(db, sessionId);
  if (!session) return { ok: false, error: 'session_not_found', engine: 'llm' };
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(session.business_id);
  if (!biz) return { ok: false, error: 'business_not_found', engine: 'llm' };

  // The clinic chooses which mind answers: the platform's model, its own key,
  // or the rules alone.
  const provider = pinned === undefined ? model.providerFor(db, biz) : pinned;

  // The waitlist answers its own offers, whichever engine would have replied.
  const offered = await waitlistReply(db, session, biz, text, options.deps);
  if (offered) return offered;

  if (!provider) {
    const ruled = bot.handleMessage(db, sessionId, text);
    return Object.assign({ engine: 'rules' }, ruled);
  }

  if (!biz.bot_enabled) {
    return { ok: false, error: 'bot_disabled', messages: ['البوت متوقف حاليًا لهذا النشاط.'], engine: 'llm' };
  }

  // Plan limits are real: over the limit, expired trial or suspended clinic
  // gets one polite message and no model call.
  const gate = plans.canRespond(db, biz.id);
  if (!gate.ok) {
    bot.addMessage(db, sessionId, 'user', String(text).slice(0, 2000));
    bot.addMessage(db, sessionId, 'bot', gate.message);
    return { ok: true, replies: [gate.message], engine: 'rules', blocked: true, reason: gate.reason };
  }

  const state = JSON.parse(session.state || '{}');
  // The message this turn answers. A booking made from it carries the id, so a
  // replayed message finds the booking instead of making a second one.
  if (options.messageId) state.msg_id = String(options.messageId).slice(0, 120);
  state.sessionId = sessionId;
  if (session.customer_name) state.customer_name = session.customer_name;
  if (session.customer_phone) state.customer_phone = session.customer_phone;
  state.nudged = null;

  bot.addMessage(db, sessionId, 'user', String(text).slice(0, 2000));

  // After-hours rule: a one-line closed message, no model call.
  const cfg = botconfig.getConfig(db, biz.id) || botconfig.configFromRow(biz);
  const openNow = botconfig.isOpenNow(db, biz.id, biz.timezone);
  if (openNow.known && !openNow.open && cfg.afterHours === 'closed_message') {
    const closedReply = 'العيادة مقفلة الآن، بنرد عليك أول الدوام بإذن الله.';
    bot.addMessage(db, sessionId, 'bot', closedReply);
    saveState(db, sessionId, state);
    return { ok: true, replies: [closedReply], engine: 'rules', afterHours: true, state };
  }

  try {
    const replies = await runModelTurn(db, biz, state, String(text), provider);
    if (!replies.length) throw new Error('empty_model_reply');
    replies.forEach((r) => bot.addMessage(db, sessionId, 'bot', r));
    state.step = 'idle';
    saveState(db, sessionId, state);
    return { ok: true, replies, engine: 'llm', provider: provider.name, state };
  } catch (err) {
    console.error('[ai] model failed, using the rule engine:', err.message);
    // The clinic's screen shows this time: "the bot answered by the rules since
    // 12:40" is a fact it can act on, an API error is not.
    model.recordFallback(db, biz.id);
    const replies = bot.respond(db, biz, state, String(text));
    replies.forEach((r) => bot.addMessage(db, sessionId, 'bot', r));
    saveState(db, sessionId, state);
    return { ok: true, replies, engine: 'rules', fallback: true, error: err.message, state };
  }
}

// One gentle nudge when a customer goes quiet after the bot's last message.
// Each session gets at most one nudge per silence window (state.nudged).
function silenceSweep(db, options) {
  const opts = options || {};
  const nowMs = opts.now ? new Date(opts.now).getTime() : Date.now();
  const rows = db.prepare(
    `SELECT s.id, s.business_id, s.state, b.silence_minutes
       FROM chat_sessions s JOIN businesses b ON b.id = s.business_id
      WHERE b.silence_minutes > 0 AND b.bot_enabled = 1
      ORDER BY s.updated_at DESC LIMIT 200`
  ).all();
  const out = [];
  const lastStmt = db.prepare('SELECT role, created_at FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 1');
  for (const row of rows) {
    let state;
    try {
      state = JSON.parse(row.state || '{}');
    } catch (err) {
      continue;
    }
    if (state.nudged) continue;
    const last = lastStmt.get(row.id);
    if (!last || last.role !== 'bot') continue;
    const lastMs = Date.parse(String(last.created_at).replace(' ', 'T') + 'Z');
    if (!lastMs) continue;
    const minutes = (nowMs - lastMs) / 60000;
    if (minutes < row.silence_minutes) continue;
    if (minutes > row.silence_minutes + 1440) continue;
    const body = opts.body || 'هلا بك، تحب نكمل؟ أنا موجودة إذا عندك أي سؤال.';
    bot.addMessage(db, row.id, 'bot', body);
    state.nudged = new Date(nowMs).toISOString();
    db.prepare("UPDATE chat_sessions SET state = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify(state), row.id);
    out.push({ sessionId: row.id, businessId: row.business_id, body });
  }
  return out;
}

module.exports = { handleMessageWithAI, runModelTurn, factsFor, buildSystemPrompt, contactsText, silenceSweep, waitlistReply };
