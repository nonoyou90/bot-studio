'use strict';
// The AI layer: one model turn over the clinic's tools, with the rule engine
// as the safety net (no key, provider error, empty answer).
const llm = require('./llm');
const bot = require('./bot');
const tools = require('./tools');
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
    services: services.map((s) => `${s.name} — ${s.price} ${biz.currency} — ${s.duration_minutes} دقيقة`),
    doctors: doctors.map((d) => `${d.name}${d.specialty ? ' (' + d.specialty + ')' : ''}`),
    hours: hours.map((h) => `${h.day} ${formatTimeAr(h.open)} - ${formatTimeAr(h.close)}`),
    daysOff: daysOff.map((d) => `${d.date}${d.doctor_id ? ' (' + doctorName(d.doctor_id) + ')' : ' (العيادة)'}`),
    staff: staff.map((s) => `${s.name} — ${s.phone}`),
  };
}

function buildSystemPrompt(biz, facts) {
  return `أنت ${biz.bot_name}، موظفة استقبال في ${biz.name}${biz.city ? ' في ' + biz.city : ''}.
تتكلم عربي بلهجة خليجية بسيطة ومهذبة، وردودك قصيرة: سطر إلى ثلاثة.
اليوم: ${facts.todayLabel} (${facts.today}) — توقيت العيادة: ${biz.timezone}.

بطاقة العيادة:
- المدينة: ${biz.city || 'غير محددة'}
- العنوان: ${biz.address || 'غير محدد'}
- الجوال: ${biz.phone || biz.whatsapp || 'غير محدد'}
- الخدمات: ${facts.services.join(' | ') || 'لا يوجد'}
- الدكاترة: ${facts.doctors.join(' | ') || 'لا يوجد'}
- الدوام: ${facts.hours.join(' | ') || 'غير محدد'}
- أيام إجازة قادمة: ${facts.daysOff.join(' | ') || 'لا يوجد'}
- أرقام الاستقبال: ${facts.staff.join(' | ') || 'لا يوجد'}

قواعد لازم تلتزم بها:
1. أي سعر تذكره لازم يكون مطابقًا لنتيجة get_price أو list_services. لا تخترع سعرًا ولا خدمة غير موجودة أبدًا.
2. لا تذكر أي موعد متاح من عندك. المواعيد تجيبها فقط من get_availability.
3. الحجز بالترتيب: الخدمة، اليوم، الوقت، اسم العميل، جواله، وبعدين book_slot. لا تحجز بدون اسم وجوال.
4. إذا رجع book_slot فيه ok:false، اعتذر بلطف واعرض البدائل الموجودة في alternatives.
5. إذا طلب العميل موظف أو إنسان، أو عنده شكوى، أو ما قدرت تساعده، استخدم handoff_to_human. وإذا ما عندك المعلومة استخدم not_sure ولا تخمّن. وبعد handoff_to_human اعتذر بسطر واحد، وانقل روابط التواصل اللي رجعت من الأداة (wa.me و tel:) كما هي بالضبط، ولا تكتب أرقام الجوال بنفسك.
6. لا تعطي تشخيصًا أو نصيحة طبية، ولا تذكر أسعارًا أو خدمات غير مسجلة.
7. لا تقل إنك نموذج أو بوت أو إن عندك أدوات. أنت موظفة الاستقبال.
8. لا تطلب معلومات زيادة عن الحاجة، ولا تكرر سؤالًا جاوبت عليه.
9. خاطب العميل بصيغة المذكر المحايدة (تحب، تبغى، تفضل)، ولا تفترض جنسه من اسمه.\n10. نادِ العميل بـ(هلا بك) أو (حياك الله) فقط، وبدون ألقاب مثل (أستاذي) أو (أخوي) أو (حبيبي).\n11. اكتب بعربية سليمة وواضحة، وتأكد من صياغة الجملة قبل ما ترسلها.`;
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
  const system = buildSystemPrompt(biz, facts);

  const history = bot.messagesOf(db, state.sessionId)
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.body }));
  const messages = history.length ? history : [{ role: 'user', content: text }];

  const replies = [];
  let handoff = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await provider.chat({ system, messages, tools: tools.TOOL_DEFS });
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

  // Two "not sure" answers in a row: hand off automatically, like the rule engine.
  if (!handoff && (state.unsure || 0) >= 2) {
    const result = tools.runTool(db, biz, state, 'handoff_to_human', {
      reason: 'البوت ما عرف يجاوب مرتين',
      question: text,
    });
    handoff = true;
    replies.push('أعتذر منك، حوّلتك لفريق الاستقبال وهم بيكلمونك في أقرب وقت.');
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

async function handleMessageWithAI(db, sessionId, text, deps) {
  const options = deps || {};
  const provider = Object.prototype.hasOwnProperty.call(options, 'provider')
    ? options.provider
    : llm.getProvider();

  if (!provider) {
    const ruled = bot.handleMessage(db, sessionId, text);
    return Object.assign({ engine: 'rules' }, ruled);
  }

  const session = bot.getSession(db, sessionId);
  if (!session) return { ok: false, error: 'session_not_found', engine: 'llm' };
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(session.business_id);
  if (!biz) return { ok: false, error: 'business_not_found', engine: 'llm' };
  if (!biz.bot_enabled) {
    return { ok: false, error: 'bot_disabled', messages: ['البوت متوقف حاليًا لهذا النشاط.'], engine: 'llm' };
  }

  const state = JSON.parse(session.state || '{}');
  state.sessionId = sessionId;
  if (session.customer_name) state.customer_name = session.customer_name;
  if (session.customer_phone) state.customer_phone = session.customer_phone;

  bot.addMessage(db, sessionId, 'user', String(text).slice(0, 2000));

  try {
    const replies = await runModelTurn(db, biz, state, String(text), provider);
    if (!replies.length) throw new Error('empty_model_reply');
    replies.forEach((r) => bot.addMessage(db, sessionId, 'bot', r));
    state.step = 'idle';
    saveState(db, sessionId, state);
    return { ok: true, replies, engine: 'llm', provider: provider.name, state };
  } catch (err) {
    console.error('[ai] model failed, using the rule engine:', err.message);
    const replies = bot.respond(db, biz, state, String(text));
    replies.forEach((r) => bot.addMessage(db, sessionId, 'bot', r));
    saveState(db, sessionId, state);
    return { ok: true, replies, engine: 'rules', fallback: true, error: err.message, state };
  }
}

module.exports = { handleMessageWithAI, runModelTurn, factsFor, buildSystemPrompt, contactsText };
