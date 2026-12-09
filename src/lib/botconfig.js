'use strict';
// The bot's settings for one clinic: what it knows, what it is allowed to do,
// how it talks, when it answers, and the version history behind all of it.

const { nowParts, AR_WEEKDAYS } = require('./time');
const tools = require('./tools');

const ABILITIES = [
  {
    key: 'book', label: 'يحجز مواعيد', tools: ['get_availability', 'book_slot'],
    desc: 'لو قفلتها، البوت ما يعرض مواعيد ولا يحجز، ويقول للمريض إن الاستقبال يحجز له.',
  },
  {
    key: 'prices', label: 'يذكر الأسعار', tools: ['list_services', 'get_price'],
    desc: 'لو قفلتها، البوت ما يذكر أي سعر ولا خدمة، ويحوّل السؤال للاستقبال.',
  },
  {
    key: 'location', label: 'يرسل الموقع والدوام', tools: ['get_location', 'get_hours'],
    desc: 'لو قفلتها، ما يعطي عنوان ولا أوقات دوام، ويقول للمريض يتواصل مع الاستقبال.',
  },
  {
    key: 'handoff', label: 'يحوّل لموظف', tools: ['handoff_to_human'],
    desc: 'لو قفلتها، ما يقدر يحوّل المحادثة، وبيحاول يجاوب أو يعتذر بنفسه.',
  },
  {
    key: 'collect_phone', label: 'يطلب رقم الجوال', tools: [],
    desc: 'لو قفلتها، ما يطلب رقم جوال المريض في المحادثة.',
  },
  {
    key: 'off_topic', label: 'يرد على المواضيع العامة', tools: [],
    desc: 'لو قفلتها، أي سؤال خارج خدمات العيادة يعتذر عنه بسطر واحد ويحوّله للاستقبال.',
  },
];

const DEFAULT_ABILITIES = {
  book: true, prices: true, location: true, handoff: true, collect_phone: true, off_topic: true,
};

const DIALECTS = ['خليجي', 'سعودي نجدي', 'إماراتي', 'فصحى'];
const TONES = ['ودود', 'رسمي', 'مرح', 'مباشر'];
const LENGTHS = ['قصير', 'متوسط'];
const AFTER_HOURS = [
  { value: 'reply', label: 'يرد عادي ويقول إن التأكيد أول الدوام' },
  { value: 'handoff', label: 'يحوّل كل رسالة لفريق الاستقبال' },
  { value: 'closed_message', label: 'يرد برسالة مقفلة ويتوقف' },
];

const DIALECT_LINES = {
  'خليجي': 'تكلم بلهجة خليجية بسيطة ومهذبة.',
  'سعودي نجدي': 'تكلم بلهجة سعودية نجدية بسيطة (وش، أبشر، حياك).',
  'إماراتي': 'تكلم بلهجة إماراتية بسيطة (شو، فديتك، حياك).',
  'فصحى': 'تكلم بالفصحى المبسطة بدون عامية.',
};
const TONE_LINES = {
  'ودود': 'نبرتك ودودة ومطمنة.',
  'رسمي': 'نبرتك رسمية ومختصرة بدون مزح.',
  'مرح': 'نبرتك خفيفة ومرحة بدون مبالغة.',
  'مباشر': 'نبرتك مباشرة وبدون مقدمات.',
};
const LENGTH_LINES = {
  'قصير': 'ردودك قصيرة: سطر إلى سطرين.',
  'متوسط': 'ردودك متوسطة: سطرين إلى أربعة أسطر.',
};

function flag(value) {
  const raw = Array.isArray(value) ? value[value.length - 1] : value;
  if (raw === undefined || raw === null || raw === '' || raw === 0 || raw === '0' || raw === false) return false;
  return true;
}

function parseAbilities(value) {
  if (!value) return Object.assign({}, DEFAULT_ABILITIES);
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return Object.assign({}, DEFAULT_ABILITIES);
    const out = Object.assign({}, DEFAULT_ABILITIES);
    for (const key of Object.keys(DEFAULT_ABILITIES)) {
      if (typeof parsed[key] === 'boolean') out[key] = parsed[key];
    }
    return out;
  } catch (err) {
    return Object.assign({}, DEFAULT_ABILITIES);
  }
}

function knowledgeOf(db, businessId) {
  return db.prepare(
    `SELECT kb.*, (SELECT COUNT(*) FROM knowledge_entries e WHERE e.knowledge_base_id = kb.id) AS entries
       FROM knowledge_bases kb
       JOIN bot_knowledge bk ON bk.knowledge_base_id = kb.id
      WHERE bk.business_id = ? ORDER BY kb.id`
  ).all(businessId);
}

// The text the model reads: every entry of every linked knowledge base.
function knowledgeText(db, businessId, limitChars) {
  const bases = knowledgeOf(db, businessId);
  if (!bases.length) return { text: '', bases, entries: 0 };
  const lines = [];
  let entries = 0;
  for (const base of bases) {
    const rows = db.prepare('SELECT * FROM knowledge_entries WHERE knowledge_base_id = ? ORDER BY id').all(base.id);
    if (!rows.length) continue;
    lines.push(`### ${base.name}`);
    for (const row of rows) {
      entries += 1;
      if (row.kind === 'qa') {
        lines.push(`س: ${row.question || row.title || ''}\nج: ${row.answer || row.body || ''}`);
      } else {
        lines.push(`${row.title ? row.title + ': ' : ''}${row.body || ''}`);
      }
    }
  }
  const max = limitChars || 6000;
  let text = lines.join('\n');
  if (text.length > max) text = text.slice(0, max) + '\n…(باقي القاعدة طويلة)';
  return { text, bases, entries };
}

// The settings part of a config, straight from a businesses row (no queries).
function configFromRow(biz) {
  if (!biz) return null;
  return {
    businessId: biz.id,
    name: biz.name,
    slug: biz.slug,
    botName: biz.bot_name || 'سارة',
    greeting: biz.greeting || '',
    botEnabled: Boolean(biz.bot_enabled),
    notes: biz.bot_notes || '',
    abilities: parseAbilities(biz.abilities),
    tone: TONES.includes(biz.tone) ? biz.tone : 'ودود',
    dialect: DIALECTS.includes(biz.dialect) ? biz.dialect : 'خليجي',
    replyLength: LENGTHS.includes(biz.reply_length) ? biz.reply_length : 'قصير',
    useEmoji: Boolean(biz.use_emoji),
    afterHours: (AFTER_HOURS.find((a) => a.value === biz.after_hours) || AFTER_HOURS[0]).value,
    silenceMinutes: Number(biz.silence_minutes || 0),
    handoffAfter: Math.min(5, Math.max(1, Number(biz.handoff_after || 2))),
    personaId: biz.persona_id || null,
    arriveMinutes: Number(biz.arrive_minutes || 0) || 0,
    bringNote: biz.bring_note || '',
    changeCutoffMinutes: Number(biz.change_cutoff_minutes || 0) || 0,
    knowledge: [],
    knowledgeEntries: 0,
  };
}

function getConfig(db, businessId) {
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return null;
  const cfg = configFromRow(biz);
  const kb = knowledgeText(db, businessId);
  cfg.knowledge = knowledgeOf(db, businessId);
  cfg.knowledgeEntries = kb.entries;
  cfg.knowledgeBody = kb.text;
  return cfg;
}

function snapshotOf(cfg) {
  return {
    botName: cfg.botName,
    greeting: cfg.greeting,
    notes: cfg.notes,
    abilities: cfg.abilities,
    tone: cfg.tone,
    dialect: cfg.dialect,
    replyLength: cfg.replyLength,
    useEmoji: cfg.useEmoji,
    afterHours: cfg.afterHours,
    silenceMinutes: cfg.silenceMinutes,
    handoffAfter: cfg.handoffAfter,
    personaId: cfg.personaId,
    arriveMinutes: cfg.arriveMinutes,
    bringNote: cfg.bringNote,
    changeCutoffMinutes: cfg.changeCutoffMinutes,
    botEnabled: cfg.botEnabled,
    knowledge: cfg.knowledge.map((k) => k.id),
  };
}

function addVersion(db, businessId, summary, createdBy) {
  const cfg = getConfig(db, businessId);
  if (!cfg) return null;
  const info = db.prepare(
    'INSERT INTO bot_versions (business_id, summary, snapshot, created_by) VALUES (?, ?, ?, ?)'
  ).run(businessId, String(summary || 'تحديث إعدادات').slice(0, 200), JSON.stringify(snapshotOf(cfg)), createdBy || 'المالك');
  // keep the last 50
  db.prepare(
    `DELETE FROM bot_versions WHERE business_id = ? AND id NOT IN
      (SELECT id FROM bot_versions WHERE business_id = ? ORDER BY id DESC LIMIT 50)`
  ).run(businessId, businessId);
  return info.lastInsertRowid;
}

const TEXT_FIELDS = {
  bot_name: 'botName', greeting: 'greeting', bot_notes: 'notes', tone: 'tone',
  dialect: 'dialect', reply_length: 'replyLength', after_hours: 'afterHours',
};


// What the bot editor's own fields are called in the audit trail.
const BOT_LABELS = {
  botName: 'اسم البوت', greeting: 'رسالة الترحيب', notes: 'ملاحظات البوت', abilities: 'القدرات',
  tone: 'الأسلوب', dialect: 'اللهجة', replyLength: 'طول الرد', useEmoji: 'الإيموجي',
  afterHours: 'خارج الدوام', silenceMinutes: 'مدة الصمت', handoffAfter: 'التحويل بعد',
  personaId: 'الشخصية', botEnabled: 'تشغيل البوت',
  arriveMinutes: 'الحضور قبل الموعد', bringNote: 'اللي يجهزه المريض',
  changeCutoffMinutes: 'آخر وقت لتغيير الموعد من لينك المريض',
};

// Every save goes through here, so every change to the bot's settings is
// recorded with who made it, field by field, old next to new.
function saveConfig(db, businessId, body, createdBy) {
  const audit = require('./audit');
  const before = getConfig(db, businessId);
  const result = saveConfigInner(db, businessId, body, createdBy);
  if (!result || !before) return result;
  const after = getConfig(db, businessId);
  audit.record(db, businessId, 'bot', audit.diff(snapshotOf(before), snapshotOf(after), BOT_LABELS), createdBy || 'الفريق');
  return result;
}

function saveConfigInner(db, businessId, body, createdBy) {
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return null;
  const before = getConfig(db, businessId);
  const changes = [];

  const sets = [];
  const values = [];

  if (Object.prototype.hasOwnProperty.call(body, 'bot_name')) {
    const value = String(body.bot_name || '').trim().slice(0, 40) || 'سارة';
    if (value !== before.botName) changes.push('اسم البوت');
    sets.push('bot_name = ?'); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'greeting')) {
    const value = String(body.greeting || '').trim().slice(0, 300);
    if (value !== before.greeting) changes.push('رسالة الترحيب');
    sets.push('greeting = ?'); values.push(value || null);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'bot_notes')) {
    const value = String(body.bot_notes || '').trim().slice(0, 4000);
    if (value !== before.notes) changes.push('ملاحظات العيادة');
    sets.push('bot_notes = ?'); values.push(value || null);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'insurance_info')) {
    const value = String(body.insurance_info || '').trim().slice(0, 600);
    const current = String(biz.insurance_info || '');
    if (value !== current) changes.push('التأمين');
    sets.push('insurance_info = ?'); values.push(value || null);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'arrive_minutes')) {
    // Empty means "no policy", and no policy means the confirmation says
    // nothing about arriving early. There is no default number.
    const raw = String(body.arrive_minutes == null ? '' : body.arrive_minutes).trim();
    const minutes = raw === '' ? null : Math.round(Number(raw));
    const value = minutes == null || !Number.isFinite(minutes) || minutes < 0 ? null : Math.min(180, minutes);
    if (value !== (before.arriveMinutes || null)) changes.push('الحضور قبل الموعد');
    sets.push('arrive_minutes = ?'); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'bring_note')) {
    const value = String(body.bring_note || '').trim().slice(0, 200);
    if (value !== before.bringNote) changes.push('اللي يجهزه المريض');
    sets.push('bring_note = ?'); values.push(value || null);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'change_cutoff_minutes')) {
    // Empty means the link keeps working until the appointment starts, which is
    // the default: the clinic only gets a cut-off if it asks for one.
    const raw = String(body.change_cutoff_minutes == null ? '' : body.change_cutoff_minutes).trim();
    const minutes = raw === '' ? 0 : Math.round(Number(raw));
    const value = Number.isFinite(minutes) && minutes > 0 ? Math.min(10080, minutes) : 0;
    if (value !== (before.changeCutoffMinutes || 0)) changes.push('آخر وقت لتغيير الموعد');
    sets.push('change_cutoff_minutes = ?'); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'tone') && TONES.includes(body.tone)) {
    if (body.tone !== before.tone) changes.push('النبرة');
    sets.push('tone = ?'); values.push(body.tone);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'dialect') && DIALECTS.includes(body.dialect)) {
    if (body.dialect !== before.dialect) changes.push('اللهجة');
    sets.push('dialect = ?'); values.push(body.dialect);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'reply_length') && LENGTHS.includes(body.reply_length)) {
    if (body.reply_length !== before.replyLength) changes.push('طول الرد');
    sets.push('reply_length = ?'); values.push(body.reply_length);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'use_emoji')) {
    const value = body.use_emoji === '1' || body.use_emoji === 1 || body.use_emoji === true ? 1 : 0;
    if (Boolean(value) !== before.useEmoji) changes.push('الإيموجي');
    sets.push('use_emoji = ?'); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'after_hours') && AFTER_HOURS.some((a) => a.value === body.after_hours)) {
    if (body.after_hours !== before.afterHours) changes.push('بعد الدوام');
    sets.push('after_hours = ?'); values.push(body.after_hours);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'silence_minutes')) {
    const value = Math.min(1440, Math.max(0, Number(body.silence_minutes) || 0));
    if (value !== before.silenceMinutes) changes.push('قاعدة الصمت');
    sets.push('silence_minutes = ?'); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'handoff_after')) {
    const value = Math.min(5, Math.max(1, Number(body.handoff_after) || 2));
    if (value !== before.handoffAfter) changes.push('حد التحويل');
    sets.push('handoff_after = ?'); values.push(value);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'abilities')) {
    // The abilities form always sends the whole set: an unchecked box arrives
    // as nothing at all, and that means "off".
    const next = {};
    for (const ability of ABILITIES) {
      next[ability.key] = flag(body[`ability_${ability.key}`]);
    }
    for (const ability of ABILITIES) {
      if (next[ability.key] !== before.abilities[ability.key]) {
        changes.push(`${next[ability.key] ? 'تشغيل' : 'إيقاف'}: ${ability.label}`);
      }
    }
    sets.push('abilities = ?'); values.push(JSON.stringify(next));
  }
  if (Object.prototype.hasOwnProperty.call(body, 'bot_enabled')) {
    const value = body.bot_enabled === '1' || body.bot_enabled === 1 || body.bot_enabled === true ? 1 : 0;
    if (Boolean(value) !== before.botEnabled) changes.push(value ? 'تشغيل البوت' : 'إيقاف البوت');
    sets.push('bot_enabled = ?'); values.push(value);
  }

  if (sets.length) {
    values.push(businessId);
    db.prepare(`UPDATE businesses SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  }

  if (Object.prototype.hasOwnProperty.call(body, 'knowledge_ids')) {
    const ids = [].concat(body.knowledge_ids || []).map((v) => Number(v)).filter(Boolean);
    const allowed = db.prepare('SELECT id FROM knowledge_bases WHERE business_id = ?').all(businessId).map((r) => r.id);
    const keep = ids.filter((id) => allowed.includes(id));
    db.prepare('DELETE FROM bot_knowledge WHERE business_id = ?').run(businessId);
    const link = db.prepare('INSERT OR IGNORE INTO bot_knowledge (business_id, knowledge_base_id) VALUES (?, ?)');
    for (const id of keep) link.run(businessId, id);
    const beforeIds = before.knowledge.map((k) => k.id).sort().join(',');
    if (keep.sort().join(',') !== beforeIds) changes.push('قواعد المعرفة');
  }

  const summary = changes.length ? changes.join(' · ') : 'حفظ بدون تغيير';
  addVersion(db, businessId, summary, createdBy);
  return { ok: true, changes, summary };
}

function versions(db, businessId) {
  return db.prepare('SELECT * FROM bot_versions WHERE business_id = ? ORDER BY id DESC LIMIT 50').all(businessId);
}

function getVersion(db, versionId, businessId) {
  const row = db.prepare('SELECT * FROM bot_versions WHERE id = ?').get(versionId);
  if (!row) return null;
  if (businessId && row.business_id !== businessId) return null;
  return row;
}

function restoreVersion(db, versionId, businessId, createdBy) {
  const row = getVersion(db, versionId, businessId);
  if (!row) return null;
  let snap;
  try {
    snap = JSON.parse(row.snapshot);
  } catch (err) {
    return null;
  }
  const biz = db.prepare('SELECT id FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return null;

  db.prepare(
    `UPDATE businesses SET bot_name = ?, greeting = ?, bot_notes = ?, abilities = ?, tone = ?, dialect = ?,
       reply_length = ?, use_emoji = ?, after_hours = ?, silence_minutes = ?, handoff_after = ?,
       persona_id = ?, bot_enabled = ? WHERE id = ?`
  ).run(
    snap.botName || 'سارة', snap.greeting || null, snap.notes || null, JSON.stringify(snap.abilities || DEFAULT_ABILITIES),
    snap.tone || 'ودود', snap.dialect || 'خليجي', snap.replyLength || 'قصير', snap.useEmoji ? 1 : 0,
    snap.afterHours || 'reply', Number(snap.silenceMinutes || 0), Number(snap.handoffAfter || 2),
    snap.personaId || null, snap.botEnabled ? 1 : 0, row.business_id
  );

  const allowed = db.prepare('SELECT id FROM knowledge_bases WHERE business_id = ?').all(row.business_id).map((r) => r.id);
  const keep = (snap.knowledge || []).filter((id) => allowed.includes(id));
  db.prepare('DELETE FROM bot_knowledge WHERE business_id = ?').run(row.business_id);
  const link = db.prepare('INSERT OR IGNORE INTO bot_knowledge (business_id, knowledge_base_id) VALUES (?, ?)');
  for (const id of keep) link.run(row.business_id, id);

  addVersion(db, row.business_id, `استرجاع نسخة #${row.id}`, createdBy);
  return { ok: true };
}

function allowedTools(cfg) {
  const blocked = new Set();
  for (const ability of ABILITIES) {
    if (cfg.abilities[ability.key]) continue;
    for (const name of ability.tools) blocked.add(name);
  }
  return (tools.TOOL_DEFS || []).filter((def) => !blocked.has(def.name));
}

function isOpenNow(db, businessId, timezone) {
  const hours = tools.weeklyHours(db, businessId);
  const now = nowParts(timezone || 'Asia/Riyadh');
  if (!hours.length) return { open: true, known: false, hours, now };
  const today = hours.find((h) => h.day === AR_WEEKDAYS[now.weekday]);
  if (!today) return { open: false, known: true, hours, now };
  return { open: now.time >= today.open && now.time < today.close, known: true, hours, today, now };
}

// The extra system-prompt lines that come from the editor (not from the data).
function promptLines(cfg, options) {
  const opts = options || {};
  const lines = [];
  lines.push(DIALECT_LINES[cfg.dialect] || DIALECT_LINES['خليجي']);
  lines.push(TONE_LINES[cfg.tone] || TONE_LINES['ودود']);
  lines.push(LENGTH_LINES[cfg.replyLength] || LENGTH_LINES['قصير']);
  if (!cfg.useEmoji) lines.push('لا تستخدم أي إيموجي في ردودك.');

  if (!cfg.abilities.prices) lines.push('الأسعار مو من صلاحياتك: لا تذكر أي سعر ولا خدمة، وقل للمريض إن الاستقبال يفيده بالأسعار.');
  if (!cfg.abilities.book) lines.push('الحجز مو من صلاحياتك: لا تعرض مواعيد ولا تحجز، وقل للمريض إن الاستقبال يحجز له.');
  if (!cfg.abilities.location) lines.push('العنوان وأوقات الدوام مو من صلاحياتك: لا تذكرها، وقل للمريض يتواصل مع الاستقبال.');
  if (!cfg.abilities.handoff) lines.push('ما عندك صلاحية تحويل المحادثة لموظف: اعتذر بلطف واطلب من المريض يتصل بالعيادة.');
  if (!cfg.abilities.collect_phone) lines.push('لا تطلب رقم جوال المريض في المحادثة.');
  if (!cfg.abilities.off_topic) lines.push('أي سؤال خارج خدمات العيادة: اعتذر بسطر واحد وقل له الاستقبال يفيده، بدون شرح ولا معلومات عامة.');

  if (opts.closed) {
    if (cfg.afterHours === 'handoff') lines.push('العيادة مقفلة الآن: اعتذر وقل إنك حوّلت الاستفسار لفريق الاستقبال، وهم يردون أول الدوام.');
    else if (cfg.afterHours === 'closed_message') lines.push('العيادة مقفلة الآن: رد بجملة واحدة إن العيادة مقفلة وبنرد عليك أول الدوام، بدون تفاصيل.');
    else lines.push('العيادة مقفلة الآن: جاوب عادي ووضّح إن أي حجز يتأكد أول الدوام.');
  }

  if (cfg.notes) lines.push(`ملاحظات العيادة اللي لازم تعرفها:\n${cfg.notes}`);
  return lines;
}

module.exports = {
  ABILITIES,
  DEFAULT_ABILITIES,
  DIALECTS,
  TONES,
  LENGTHS,
  AFTER_HOURS,
  getConfig,
  configFromRow,
  saveConfig,
  addVersion,
  versions,
  getVersion,
  restoreVersion,
  allowedTools,
  isOpenNow,
  promptLines,
  knowledgeOf,
  knowledgeText,
  parseAbilities,
  flag,
  snapshotOf,
};
