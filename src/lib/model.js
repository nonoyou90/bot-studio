'use strict';
// Which mind answers the patient, per clinic: the platform's model, the
// clinic's own key, or the rules alone. The choice is one row in bot_models,
// and it is read on every message, so a clinic that switches to its own key
// does not need a restart and a clinic that loses its key keeps answering.
const llm = require('./llm');
const secrets = require('./secrets');

const MODES = [
  { value: 'rules', label: 'قواعد بس' },
  { value: 'platform', label: 'موديل المنصة' },
  { value: 'own', label: 'مفتاح العيادة' },
];

// The providers the adapters in llm.js actually speak.
const PROVIDERS = [
  {
    value: 'openai',
    label: 'OpenAI — GPT',
    models: [
      { value: 'gpt-4o-mini', label: 'GPT-4o mini (أرخص وأسرع)' },
      { value: 'gpt-4o', label: 'GPT-4o' },
    ],
  },
  {
    value: 'gemini',
    label: 'Google — Gemini',
    models: [
      { value: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite (أرخص وأسرع)' },
      { value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ],
  },
  {
    value: 'groq',
    label: 'Groq',
    models: [{ value: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B' }],
  },
];

function modeLabel(value) {
  return (MODES.find((m) => m.value === value) || MODES[1]).label;
}

function providerSpec(value) {
  return PROVIDERS.find((p) => p.value === value) || null;
}

function rowOf(db, businessId) {
  return db.prepare('SELECT * FROM bot_models WHERE business_id = ?').get(businessId) || null;
}

// Everything the screen needs, in the shape the screen reads it.
function state(db, businessId) {
  const row = rowOf(db, businessId) || {};
  const platform = llm.getConfig();
  const mode = MODES.some((m) => m.value === row.mode) ? row.mode : 'platform';
  const provider = providerSpec(row.provider) ? row.provider : PROVIDERS[0].value;
  const spec = providerSpec(provider);
  const model = String(row.model || '').trim() || spec.models[0].value;
  return {
    mode,
    modeLabel: modeLabel(mode),
    provider,
    providerLabel: spec.label,
    model,
    models: spec.models,
    hasKey: Boolean(row.key_cipher),
    last4: row.key_last4 || '',
    checkAt: row.check_at || null,
    checkStatus: row.check_status || null,
    checkNote: row.check_note || null,
    lastOkAt: row.last_ok_at || null,
    fallbackAt: row.fallback_at || null,
    platform,
  };
}

function upsert(db, businessId, fields) {
  const existing = rowOf(db, businessId);
  if (!existing) {
    db.prepare(
      `INSERT INTO bot_models (business_id, mode, provider, model, key_cipher, key_last4, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
    ).run(businessId, fields.mode, fields.provider, fields.model, fields.keyCipher || null, fields.keyLast4 || null);
    return;
  }
  db.prepare(
    `UPDATE bot_models SET mode = ?, provider = ?, model = ?,
       key_cipher = COALESCE(?, key_cipher), key_last4 = COALESCE(?, key_last4),
       updated_at = datetime('now')
     WHERE business_id = ?`
  ).run(fields.mode, fields.provider, fields.model, fields.keyCipher || null, fields.keyLast4 || null, businessId);
}

// body comes straight from the form. A field the form did not send keeps its
// stored value, and an unknown choice is refused instead of silently stored.
function save(db, businessId, body) {
  const current = state(db, businessId);
  const b = body || {};
  const mode = b.mode === undefined ? current.mode : String(b.mode);
  if (!MODES.some((m) => m.value === mode)) {
    return { ok: false, error: 'ما عرفنا الاختيار. اختر واحد من الثلاثة.' };
  }
  const provider = b.provider === undefined ? current.provider : String(b.provider);
  if (!providerSpec(provider)) {
    return { ok: false, error: 'المزوّد غير مدعوم.' };
  }
  const spec = providerSpec(provider);
  const model = String(b.model || '').trim() || spec.models[0].value;
  const pasted = String(b.api_key || '').trim();

  if (mode === 'own' && !pasted && !current.hasKey) {
    return { ok: false, error: 'مفتاح العيادة يحتاج مفتاح: ألصقه، أو اختر «قواعد بس» أو «موديل المنصة».' };
  }

  let keyCipher = null;
  let keyLast4 = null;
  if (pasted) {
    keyCipher = secrets.encrypt(pasted);
    keyLast4 = secrets.last4(pasted);
  }
  upsert(db, businessId, { mode, provider, model, keyCipher, keyLast4 });

  // A new key is unproven until it is checked, so an old verdict must not carry over.
  if (pasted) {
    db.prepare(
      "UPDATE bot_models SET check_at = NULL, check_status = NULL, check_note = NULL WHERE business_id = ?"
    ).run(businessId);
  }
  const summary = 'صار الرد من ' + modeLabel(mode) + (pasted ? ' · مفتاح جديد بانتظار الفحص' : '');
  return { ok: true, summary, mode, provider, model };
}

function providerFromRow(row) {
  if (!row || !row.key_cipher) return null;
  let key = '';
  try {
    key = secrets.decrypt(row.key_cipher);
  } catch (err) {
    return null;
  }
  const cfg = llm.configFor(row.provider, key, row.model);
  if (!cfg.configured) return null;
  return llm.getProvider(cfg);
}

// Every reply is counted in tokens as soon as the provider says how many it used,
// so the day's figure on the screen is the day's real figure and not a tally of
// attempts.
function metered(provider, db, businessId) {
  if (!provider || typeof provider.chat !== 'function') return provider;
  const wrapped = Object.create(provider);
  wrapped.chat = async (args) => {
    const res = await provider.chat(args);
    try {
      require('./aiCap').record(db, businessId, res && res.usage);
    } catch (err) {
      console.error('[model] could not record usage:', err.message);
    }
    return res;
  };
  return wrapped;
}

// The provider for this clinic right now, or null when the rules answer.
function providerFor(db, biz) {
  if (!biz) return null;
  const st = state(db, biz.id);
  if (st.mode === 'rules') return null;
  // A clinic on its own key pays its own bill, so the platform's cap does not
  // apply to it. The platform's key is the platform's money, and that is what the
  // daily cap protects: over the allowance the model is not handed out and the
  // rules answer, so the clinic loses the polish of the reply, not the reply.
  if (st.mode === 'own') return metered(providerFromRow(rowOf(db, biz.id)), db, biz.id);
  const aiCap = require('./aiCap');
  if (!aiCap.allow(db, biz.id)) return null;
  return metered(llm.getProvider(), db, biz.id);
}

// The bot answered from the rules because the model failed. The screen shows
// this time, because a clinic should see "the bot answered by the rules since
// 12:40" and not an API error it cannot read.
function recordFallback(db, businessId) {
  db.prepare(
    "UPDATE bot_models SET fallback_at = datetime('now') WHERE business_id = ?"
  ).run(businessId);
}

// A live check of the clinic's key: one real turn against the provider, and
// the verdict is stored so the screen can show a time next to it.
async function check(db, businessId, opts) {
  const o = opts || {};
  const row = rowOf(db, businessId);
  if (!row || !row.key_cipher) return { ok: false, error: 'no_key' };
  const provider = o.provider || providerFromRow(row);
  if (!provider) return { ok: false, error: 'bad_key' };

  let ok = false;
  let note = '';
  try {
    const res = await provider.chat({ system: 'أجب بكلمة واحدة.', messages: [{ role: 'user', content: 'اختبار' }], tools: [] });
    ok = Boolean(res && (res.text || (res.toolCalls && res.toolCalls.length)));
    if (!ok) note = 'empty_reply';
  } catch (err) {
    note = String((err && err.message) || err).slice(0, 120);
  }
  const status = ok ? 'ok' : 'bad';
  db.prepare(
    `UPDATE bot_models SET check_at = datetime('now'), check_status = ?, check_note = ?,
       last_ok_at = CASE WHEN ? = 'ok' THEN datetime('now') ELSE last_ok_at END
     WHERE business_id = ?`
  ).run(status, note || null, status, businessId);
  return { ok, status, note };
}

// The two ways anything in the app asks for a model, both of them counting the
// call against a cap. A caller that reaches for llm.getProvider() itself would be
// free, so nothing outside this file does.
function providerForBusiness(db, businessId) {
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(businessId));
  return providerFor(db, biz);
}

// Before a clinic exists (the onboarding scan) there is no clinic to charge, so
// the call lands in the platform's own bucket, key 0.
function providerForPlatform(db) {
  const aiCap = require('./aiCap');
  if (!aiCap.allow(db, 0)) return null;
  return metered(llm.getProvider(), db, 0);
}

module.exports = { MODES, PROVIDERS, modeLabel, state, save, providerFor, providerForBusiness, providerForPlatform, recordFallback, check };
