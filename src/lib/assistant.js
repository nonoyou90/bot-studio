'use strict';
// The settings assistant: a plain Arabic sentence in, an exact change out, with
// the before and after shown first. Nothing is applied until the owner confirms,
// and every applied change writes a version with the assistant as the author.

const botconfig = require('./botconfig');
const llm = require('./llm');
const model = require('./model');

const AUTHOR = 'المساعد الذكي';

// The examples the screen shows. They are the five commands the deterministic
// reader below understands with no model key, which is why the demo can offer
// them: every one of them ends in a real before and after.
const EXAMPLES = [
  'خلّ البوت يرد بالإماراتي',
  'اقفل ذكر الأسعار',
  'خلّ الردود قصيرة',
  'أضف خدمة تنظيف الأسنان بـ250 ريال ومدتها 30 دقيقة',
  'خلّ الترحيب: هلا بك في عيادة الابتسامة، كيف نقدر نخدمك؟',
];

function norm(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

function num(text) {
  const digits = String(text || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  const match = digits.match(/\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

function dialektOf(t) {
  if (/اماراتي|امارات/.test(t)) return 'إماراتي';
  if (/سعودي|نجدي|رياض/.test(t)) return 'سعودي نجدي';
  if (/خليجي|كويتي|قطري|بحريني/.test(t)) return 'خليجي';
  if (/فصحي|فصحى|رسمي/.test(t)) return 'فصحى';
  return null;
}

function abilityOf(t) {
  if (/سعر|اسعار|تكلفه|تكاليف/.test(t)) return 'prices';
  if (/موقع|عنوان|دوام|اوقات/.test(t)) return 'location';
  if (/تحويل|موظف|استقبال/.test(t)) return 'handoff';
  if (/حجز|مواعيد|موعد/.test(t)) return 'book';
  if (/جوال|رقم العميل/.test(t)) return 'collect_phone';
  return null;
}

function abilityLabel(key) {
  const found = botconfig.ABILITIES.find((a) => a.key === key);
  return found ? found.label : key;
}

// The deterministic reader: covers the common commands without a model call, so
// the assistant still works with no key and its behaviour is testable.
function readLocally(db, businessId, raw) {
  const cfg = botconfig.getConfig(db, businessId);
  if (!cfg) return { ok: false, error: 'business_not_found', message: 'ما لقيت العيادة.' };
  const text = norm(raw);
  if (!text) return { ok: false, error: 'empty', message: 'اكتب طلبك أول.' };

  const outside = /(احذف|امسح|اطلع|ارسل|بيانات المرضى|كل المرضى|فواتير|صلاحيات|كلم|اتصل|راسل|دفع|فلوس)/;
  if (outside.test(text)) {
    return {
      ok: false,
      error: 'out_of_scope',
      message: 'هذا خارج إعدادات البوت. المساعد يعدل لهجة البوت وأسلوبه وصلاحياته والترحيب والخدمات، وما يقدر يحذف بيانات ولا يرسل رسائل.',
    };
  }

  // 1) dialect
  const dialect = dialektOf(text);
  if (dialect && /(خل|اجعل|غير|بدل|خلي|رد|يتكلم|لهجه)/.test(text)) {
    return {
      ok: true,
      action: 'set_dialect',
      params: { dialect },
      before: cfg.dialect,
      after: dialect,
      summary: 'لهجة البوت: من ' + cfg.dialect + ' إلى ' + dialect,
    };
  }

  // 2) abilities on / off
  const ability = abilityOf(text);
  if (ability) {
    const off = /(اقفل|قفل|اوقف|وقف|شيل|اخف|خفي|بدون|لا يذكر|لا يعرض|امنع)/.test(text);
    const on = /(افتح|شغل|فعل|رجع|خله يذكر|خليه يذكر|اسمح)/.test(text);
    if (off || on) {
      const value = Boolean(on && !off);
      return {
        ok: true,
        action: 'set_ability',
        params: { ability, value },
        before: cfg.abilities[ability] ? 'شغالة' : 'مقفلة',
        after: value ? 'شغالة' : 'مقفلة',
        summary: abilityLabel(ability) + ': ' + (value ? 'تشغيل' : 'إيقاف'),
      };
    }
  }

  // 3) reply length
  if (/(رد|اجوبه|اجابات)/.test(text) && /(قصير|مختصر|طويل|متوسط|مطول)/.test(text)) {
    const value = /(قصير|مختصر)/.test(text) ? 'قصير' : 'متوسط';
    return {
      ok: true,
      action: 'set_length',
      params: { length: value },
      before: cfg.replyLength,
      after: value,
      summary: 'طول الرد: من ' + cfg.replyLength + ' إلى ' + value,
    };
  }

  // 4) greeting
  if (/(الترحيب|ترحيب|الرساله الافتتاحيه|الرساله الاولي)/.test(text)) {
    const parts = String(raw).split(/[:：]/);
    let greeting = parts.length > 1 ? parts.slice(1).join(':').trim() : '';
    if (!greeting) {
      const match = String(raw).match(/(?:بأن|بـ|ب)\s*(.{4,300})$/);
      greeting = match ? match[1].trim() : '';
    }
    if (!greeting || norm(greeting).length < 4) {
      return { ok: false, error: 'unclear', message: 'فهمت إنك تبغى تغيّر الترحيب، لكن ما لقيت النص الجديد. اكتبه بعد نقطتين، مثال: خلّ الترحيب: هلا بك في عيادتنا.' };
    }
    return {
      ok: true,
      action: 'set_greeting',
      params: { greeting: greeting.slice(0, 300) },
      before: cfg.greeting || '(ما فيه ترحيب مخصص)',
      after: greeting.slice(0, 300),
      summary: 'رسالة الترحيب',
    };
  }

  // 5) add a service
  if (/(اضف|ضيف|اضافه|انشي|سو)/.test(text) && /(خدمه|خدمات)/.test(text)) {
    const priceMatch = String(raw).match(/(\d+(?:\.\d+)?)\s*(?:ريال|ر\.س|SAR|درهم)/i);
    const price = priceMatch ? Number(priceMatch[1]) : null;
    const durationMatch = String(raw).match(/(\d+)\s*(?:دقيقه|دقيقه|دقايق|دقيقة)/);
    const duration = durationMatch ? Number(durationMatch[1]) : null;
    let name = String(raw).replace(/^.*?(?:خدمة|خدمه|خدمات)\s*/, '');
    name = name.split(/بـ?\s*\d/)[0];
    name = name.replace(/(?:بـ|ب|بسعر|سعر|ريال|و|,|\.)+$/g, '').trim();
    if (!name || norm(name).length < 2) {
      return { ok: false, error: 'unclear', message: 'فهمت إنك تبغى تضيف خدمة، لكن ما عرفت اسمها. اكتب: أضف خدمة تنظيف الأسنان بـ250 ريال ومدتها 30 دقيقة.' };
    }
    if (price == null || duration == null) {
      return { ok: false, error: 'unclear', message: 'ناقص السعر أو المدة. اكتب: أضف خدمة ' + name + ' بـ250 ريال ومدتها 30 دقيقة.' };
    }
    if (price <= 0 || price > 100000 || duration <= 0 || duration > 480) {
      return { ok: false, error: 'unclear', message: 'السعر أو المدة مو منطقية. راجعها واكتب الطلب مرة ثانية.' };
    }
    return {
      ok: true,
      action: 'add_service',
      params: { name: name.slice(0, 80), price, duration },
      before: 'الخدمة مو موجودة',
      after: name.slice(0, 80) + ' — ' + price + ' ريال — ' + duration + ' دقيقة',
      summary: 'إضافة خدمة: ' + name.slice(0, 80),
    };
  }

  return null;
}

const MODEL_PROMPT = `أنت مساعد يعدل إعدادات بوت عيادة. حوّل طلب المستخدم إلى JSON فقط، بدون أي كلام ثاني:
{"action":"set_dialect|set_ability|set_length|set_greeting|add_service|out_of_scope|unclear","params":{...},"summary":"جملة عربية قصيرة"}
- set_dialect: params.dialect واحد من: خليجي، سعودي نجدي، إماراتي، فصحى
- set_ability: params.ability واحد من: book, prices, location, handoff, collect_phone, off_topic و params.value true/false
- set_length: params.length قصير أو متوسط
- set_greeting: params.greeting نص الترحيب
- add_service: params.name و params.price و params.duration (دقائق)
- out_of_scope: إذا الطلب يخص شي غير إعدادات البوت (بيانات، رسائل، فواتير، حذف)
- unclear: إذا الطلب مبهم أو ناقص`;

async function readWithModel(db, businessId, raw) {
  const cfg = llm.getConfig();
  if (!cfg || !cfg.configured) return null;
  // The same door as the bot, so the same daily cap: a model call from the
  // assistant costs the platform exactly what a reply costs it.
  const provider = model.providerForBusiness(db, businessId);
  if (!provider) return null;
  const current = botconfig.getConfig(db, businessId);
  try {
    const out = await provider.chat({
      system: MODEL_PROMPT,
      messages: [{ role: 'user', content: 'الطلب: ' + String(raw) + '\nالإعدادات الحالية: لهجة=' + current.dialect + '، طول الرد=' + current.replyLength + '، الأسعار=' + (current.abilities.prices ? 'شغالة' : 'مقفلة') + '، الترحيب=' + (current.greeting || 'فاضي') }],
      tools: [],
    });
    const text = String((out && (out.text || out.content)) || '').trim();
    const json = llm.safeJson(text);
    if (!json || !json.action) return null;
    if (json.action === 'unclear' || json.action === 'out_of_scope') {
      return {
        ok: false,
        error: json.action,
        message: json.action === 'unclear'
          ? 'ما فهمت الطلب. وضّح أكثر: لهجة؟ أسلوب؟ صلاحية؟ ترحيب؟ خدمة؟'
          : 'هذا خارج إعدادات البوت. المساعد يعدل لهجة البوت وأسلوبه وصلاحياته والترحيب والخدمات بس.',
      };
    }
    const params = json.params || {};
    const before = current.dialect;
    if (json.action === 'set_dialect' && botconfig.DIALECTS.includes(params.dialect)) {
      return { ok: true, action: 'set_dialect', params: { dialect: params.dialect }, before: current.dialect, after: params.dialect, summary: json.summary || ('لهجة البوت: ' + params.dialect) };
    }
    if (json.action === 'set_ability' && abilityLabel(params.ability)) {
      return {
        ok: true,
        action: 'set_ability',
        params: { ability: params.ability, value: Boolean(params.value) },
        before: current.abilities[params.ability] ? 'شغالة' : 'مقفلة',
        after: params.value ? 'شغالة' : 'مقفلة',
        summary: json.summary || (abilityLabel(params.ability) + ': ' + (params.value ? 'تشغيل' : 'إيقاف')),
      };
    }
    if (json.action === 'set_length' && botconfig.LENGTHS.includes(params.length)) {
      return { ok: true, action: 'set_length', params: { length: params.length }, before: current.replyLength, after: params.length, summary: json.summary || ('طول الرد: ' + params.length) };
    }
    if (json.action === 'set_greeting' && String(params.greeting || '').trim()) {
      return { ok: true, action: 'set_greeting', params: { greeting: String(params.greeting).slice(0, 300) }, before: current.greeting || '(ما فيه)', after: String(params.greeting).slice(0, 300), summary: 'رسالة الترحيب' };
    }
    if (json.action === 'add_service' && params.name && Number(params.price) > 0 && Number(params.duration) > 0) {
      return {
        ok: true,
        action: 'add_service',
        params: { name: String(params.name).slice(0, 80), price: Number(params.price), duration: Number(params.duration) },
        before: 'الخدمة مو موجودة',
        after: params.name + ' — ' + params.price + ' ريال — ' + params.duration + ' دقيقة',
        summary: 'إضافة خدمة: ' + params.name,
      };
    }
    return null;
  } catch (err) {
    console.error('[assistant] model failed:', err.message);
    return null;
  }
}

async function preview(db, businessId, raw) {
  const local = readLocally(db, businessId, raw);
  if (local) return local;
  const modelled = await readWithModel(db, businessId, raw);
  if (modelled) return modelled;
  const cfg = llm.getConfig();
  return {
    ok: false,
    error: 'unclear',
    message: cfg && cfg.configured
      ? 'ما فهمت الطلب. جرّب صيغة واضحة: «خلّ البوت يرد بالإماراتي» أو «اقفل ذكر الأسعار» أو «أضف خدمة تنظيف بـ250 ريال ومدتها 30 دقيقة».'
      : 'ما فهمت الطلب، والموديل مو مضبوط (ما فيه مفتاح). المساعد الحين يفهم أوامر الإعدادات المباشرة بس: اللهجة، الأسلوب، الصلاحيات، الترحيب، والخدمات.',
  };
}

// Applies a confirmed change and writes the version history entry.
function apply(db, businessId, change, actor) {
  if (!change || !change.ok || !change.action) return { ok: false, error: 'bad_change' };
  const by = actor || AUTHOR;
  const params = change.params || {};
  let undo = null;
  let versionId = null;
  let result = null;

  if (change.action === 'set_dialect') {
    const before = botconfig.getConfig(db, businessId).dialect;
    result = botconfig.saveConfig(db, businessId, { dialect: params.dialect }, by);
    undo = { type: 'setting', body: { dialect: before } };
  } else if (change.action === 'set_ability') {
    const cfg = botconfig.getConfig(db, businessId);
    const before = cfg.abilities[params.ability];
    const body = { abilities: '1' };
    for (const ability of botconfig.ABILITIES) {
      body['ability_' + ability.key] = ability.key === params.ability ? (params.value ? '1' : '0') : (cfg.abilities[ability.key] ? '1' : '0');
    }
    result = botconfig.saveConfig(db, businessId, body, by);
    const back = { abilities: '1' };
    for (const ability of botconfig.ABILITIES) {
      back['ability_' + ability.key] = ability.key === params.ability ? (before ? '1' : '0') : (cfg.abilities[ability.key] ? '1' : '0');
    }
    undo = { type: 'setting', body: back };
  } else if (change.action === 'set_length') {
    const before = botconfig.getConfig(db, businessId).replyLength;
    result = botconfig.saveConfig(db, businessId, { reply_length: params.length }, by);
    undo = { type: 'setting', body: { reply_length: before } };
  } else if (change.action === 'set_greeting') {
    const before = botconfig.getConfig(db, businessId).greeting;
    result = botconfig.saveConfig(db, businessId, { greeting: params.greeting }, by);
    undo = { type: 'setting', body: { greeting: before || '' } };
  } else if (change.action === 'add_service') {
    const info = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
      .run(businessId, params.name, Number(params.price), Number(params.duration));
    versionId = botconfig.addVersion(db, businessId, 'إضافة خدمة: ' + params.name + ' — ' + params.price + ' ريال / ' + params.duration + ' دقيقة', by);
    undo = { type: 'delete_service', id: info.lastInsertRowid };
    result = { ok: true, changes: ['خدمة جديدة'] };
  } else {
    return { ok: false, error: 'unknown_action' };
  }

  if (result && result.ok && change.action !== 'add_service') {
    const versions = botconfig.versions(db, businessId);
    versionId = versions.length ? versions[0].id : null;
  }

  const info = db.prepare(
    `INSERT INTO assistant_changes (business_id, request, action, summary, before_text, after_text, undo, version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(businessId, String(change.request || '').slice(0, 400), change.action, String(change.summary || '').slice(0, 200),
    String(change.before || '').slice(0, 300), String(change.after || '').slice(0, 300), JSON.stringify(undo || {}), versionId || null);

  return { ok: true, id: info.lastInsertRowid, versionId, summary: change.summary, changes: (result && result.changes) || [] };
}

function recent(db, businessId, limit) {
  return db.prepare('SELECT * FROM assistant_changes WHERE business_id = ? ORDER BY id DESC LIMIT ?').all(businessId, limit || 10);
}

function undoChange(db, businessId, changeId, actor) {
  const row = db.prepare('SELECT * FROM assistant_changes WHERE id = ? AND business_id = ?').get(changeId, businessId);
  if (!row || row.undone_at) return { ok: false, error: 'not_found' };
  let undo = {};
  try {
    undo = JSON.parse(row.undo || '{}');
  } catch (err) {
    undo = {};
  }
  if (undo.type === 'setting') {
    botconfig.saveConfig(db, businessId, undo.body || {}, (actor || AUTHOR) + ' (تراجع)');
  } else if (undo.type === 'delete_service' && undo.id) {
    db.prepare('DELETE FROM services WHERE id = ? AND business_id = ?').run(undo.id, businessId);
    botconfig.addVersion(db, businessId, 'تراجع عن إضافة خدمة', (actor || AUTHOR) + ' (تراجع)');
  } else {
    return { ok: false, error: 'no_undo' };
  }
  db.prepare("UPDATE assistant_changes SET undone_at = datetime('now') WHERE id = ?").run(row.id);
  return { ok: true };
}

module.exports = {
  EXAMPLES, AUTHOR, preview, apply, recent, undoChange, readLocally, norm };
