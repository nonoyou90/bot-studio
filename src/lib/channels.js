'use strict';
// The channel registry: which channels exist, which one a clinic has connected,
// and the per-clinic settings behind each. Adding a channel later is one entry
// here plus its sender, not a rewrite.

const crypto = require('./crypto');

const KINDS = [
  {
    key: 'web',
    label: 'محادثة الموقع',
    icon: 'chat',
    live: true,
    builtin: true,
    note: 'شغالة دايم، ما تحتاج إعداد. نفس البوت يرد منها.',
  },
  {
    key: 'whatsapp',
    label: 'واتساب',
    icon: 'chat',
    live: true,
    builtin: false,
    note: 'واتساب أعمال رسمي (Cloud API). يحتاج رقم واتساب أعمال وحساب Meta.',
  },
  {
    key: 'instagram',
    label: 'إنستقرام',
    icon: 'chat',
    live: false,
    builtin: false,
    note: 'الواجهة جاهزة، والربط يحتاج حساب Instagram احترافي مربوط بتطبيق Meta الخاص بالعيادة.',
  },
  {
    key: 'messenger',
    label: 'ماسنجر',
    icon: 'chat',
    live: false,
    builtin: false,
    note: 'الواجهة جاهزة، والربط يحتاج صفحة فيسبوك بتطبيق Meta الخاص بالعيادة وصلاحية pages_messaging.',
  },
  {
    key: 'snapchat',
    label: 'سناب شات',
    icon: 'chat',
    live: false,
    builtin: false,
    note: 'ما فيه API للرسائل للعيادات حاليًا. جاهزة في السجل، والربط في مرحلة جاية.',
  },
];

const KIND_MAP = KINDS.reduce((out, kind) => Object.assign(out, { [kind.key]: kind }), {});

function labelOf(key) {
  return (KIND_MAP[key] || {}).label || key || 'قناة';
}

// What a Graph send actually needs: the number id and the token. The stored
// status flag only records that a connection check succeeded once, so it can
// never gate sending: a clinic that saved its credentials and never pressed
// the check has a working line, and refusing to send on it was the live bug
// (inbound worked, outbound said "not connected").
function hasCredentials(row) {
  return Boolean(row && row.phone_number_id && row.token);
}

// Every channel of a clinic, whether or not a row exists yet.
function list(db, businessId) {
  const rows = db.prepare('SELECT * FROM channels WHERE business_id = ?').all(businessId);
  const byKind = rows.reduce((out, row) => Object.assign(out, { [row.kind]: row }), {});
  return KINDS.map((kind) => {
    const raw = byKind[kind.key] || null;
    // Never hand the encrypted secrets to a page: the UI only needs to know
    // that they exist.
    const row = raw ? Object.assign({}, raw) : null;
    if (row) {
      delete row.token_enc;
      delete row.app_secret_enc;
    }
    return Object.assign({}, kind, row || {}, {
      kind: kind.key,
      provider: (row && row.provider) || 'meta',
      api_base: (row && row.api_base) || '',
      auth_style: (row && row.auth_style) || ((row && row.provider) === 'kapso' ? 'x-api-key' : 'bearer'),
      verify_signature: row && row.verify_signature != null ? Number(row.verify_signature) : 1,
      connected: kind.builtin ? true : Boolean(row && row.status === 'connected'),
      // sendable is the honest question the sender asks; connected only says a
      // check was run and passed, which is a display fact.
      sendable: kind.builtin ? true : Boolean(raw && raw.phone_number_id && raw.token_enc),
      hasToken: Boolean(raw && raw.token_enc),
      hasSecret: Boolean(raw && raw.app_secret_enc),
    });
  });
}

function get(db, businessId, kind) {
  const row = db.prepare('SELECT * FROM channels WHERE business_id = ? AND kind = ?').get(businessId, kind);
  if (!row) return null;
  // A stored secret that will not open is not the same thing as no secret. It
  // used to read as "not connected", which sent the owner looking at Meta for a
  // problem that is here. Read it once, heal a row written under the old key,
  // and otherwise say plainly that the token could not be read.
  let token = crypto.decrypt(row.token_enc);
  let secret = crypto.decrypt(row.app_secret_enc);
  let unreadable = false;
  if (row.token_enc && !token) {
    const legacy = crypto.decryptLegacy(row.token_enc);
    if (legacy) {
      token = legacy;
      db.prepare('UPDATE channels SET token_enc = ? WHERE id = ?').run(crypto.encrypt(legacy), row.id);
    } else {
      unreadable = true;
    }
  }
  if (row.app_secret_enc && !secret) {
    const legacy = crypto.decryptLegacy(row.app_secret_enc);
    if (legacy) {
      secret = legacy;
      db.prepare('UPDATE channels SET app_secret_enc = ? WHERE id = ?').run(crypto.encrypt(legacy), row.id);
    }
  }
  const full = Object.assign({}, row, {
    connected: row.status === 'connected',
    hasToken: Boolean(row.token_enc),
    hasSecret: Boolean(row.app_secret_enc),
    token,
    appSecret: secret,
    tokenUnreadable: unreadable,
  });
  full.sendable = hasCredentials(full);
  full.provider = full.provider || 'meta';
  full.api_base = full.api_base || '';
  full.auth_style = full.auth_style || (full.provider === 'kapso' ? 'x-api-key' : 'bearer');
  full.verify_signature = full.verify_signature == null ? 1 : Number(full.verify_signature);
  return full;
}

// A blank token or secret keeps the saved one: we never show it back, so the
// form cannot send it either.
function save(db, businessId, kind, body) {
  const data = body || {};
  const before = get(db, businessId, kind);
  const tokenEnc = String(data.access_token || '').trim()
    ? crypto.encrypt(String(data.access_token).trim())
    : (before ? before.token_enc : null);
  const secretEnc = String(data.app_secret || '').trim()
    ? crypto.encrypt(String(data.app_secret).trim())
    : (before ? before.app_secret_enc : null);
  const status = String(data.status || (before ? before.status : 'off')) === 'connected' ? 'connected' : 'off';
  // A field the form left blank keeps its saved value: the page never shows the
  // secrets back, and a partial save must not wipe the rest.
  const keep = (value, previous) => {
    const text = String(value == null ? '' : value).trim();
    if (text) return text;
    return previous == null || previous === '' ? null : previous;
  };
  // Which host and how to authenticate to it. A blank base keeps the saved one
  // and an empty base means "the provider's default".
  const provider = String(data.provider || (before && before.provider) || 'meta') === 'kapso' ? 'kapso' : 'meta';
  const apiBase = String(data.api_base || (before && before.api_base) || '').trim();
  const authStyle = String(data.auth_style || (before && before.auth_style) || (provider === 'kapso' ? 'x-api-key' : 'bearer')) === 'x-api-key' ? 'x-api-key' : 'bearer';
  const verifySignature = String(data.verify_signature == null ? (before && before.verify_signature != null ? before.verify_signature : 1) : data.verify_signature) === '0' ? 0 : 1;
  const values = [
    keep(data.phone_number_id, before && before.phone_number_id),
    keep(data.waba_id, before && before.waba_id),
    tokenEnc,
    keep(data.verify_token, before && before.verify_token),
    secretEnc,
    status,
    keep(data.display_phone, before && before.display_phone),
    keep(data.display_name, before && before.display_name),
    provider,
    apiBase || null,
    authStyle,
    verifySignature,
  ];

  if (before) {
    db.prepare(
      `UPDATE channels SET phone_number_id = ?, waba_id = ?, token_enc = ?, verify_token = ?, app_secret_enc = ?,
         status = ?, display_phone = ?, display_name = ?, provider = ?, api_base = ?, auth_style = ?, verify_signature = ? WHERE id = ?`
    ).run(...values, before.id);
  } else {
    db.prepare(
      `INSERT INTO channels (business_id, kind, phone_number_id, waba_id, token_enc, verify_token, app_secret_enc,
         status, display_phone, display_name, provider, api_base, auth_style, verify_signature) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(businessId, kind, ...values);
  }
  return get(db, businessId, kind);
}

function setCheck(db, businessId, kind, result) {
  const row = get(db, businessId, kind);
  if (!row) return null;
  db.prepare(
    'UPDATE channels SET display_name = ?, display_phone = ?, quality = ?, status = ?, checked_at = datetime(\'now\') WHERE id = ?'
  ).run(
    (result && result.name) || row.display_name || null,
    (result && result.phone) || row.display_phone || null,
    (result && result.quality) || row.quality || null,
    result && result.ok ? 'connected' : row.status,
    row.id
  );
  return get(db, businessId, kind);
}

// The operator's public address for this platform, kept next to the channel so
// the webhook registration survives a restart.
function setPublicBase(db, businessId, kind, base) {
  const row = get(db, businessId, kind);
  if (!row) return null;
  const clean = String(base || '').trim().replace(/\/+$/, '');
  db.prepare('UPDATE channels SET public_base = ? WHERE id = ?').run(clean || null, row.id);
  return get(db, businessId, kind);
}

// A message Meta accepted is proof the number id and the token work. The badge
// should stop saying "saved, not verified" once a real message has left, and
// the stored flag is the same one the connection check sets.
function markWorking(db, id) {
  if (!id) return;
  db.prepare("UPDATE channels SET status = 'connected' WHERE id = ?").run(id);
}

function findByPhoneNumberId(db, phoneNumberId) {
  const row = db.prepare('SELECT * FROM channels WHERE phone_number_id = ? AND kind = ? LIMIT 1')
    .get(String(phoneNumberId || ''), 'whatsapp');
  if (!row) return null;
  return Object.assign({}, row, {
    connected: row.status === 'connected',
    token: crypto.decrypt(row.token_enc),
    appSecret: crypto.decrypt(row.app_secret_enc),
    sendable: Boolean(row.phone_number_id && row.token_enc),
  });
}

function findByVerifyToken(db, verifyToken) {
  const row = db.prepare('SELECT * FROM channels WHERE verify_token = ? AND kind = ? LIMIT 1')
    .get(String(verifyToken || ''), 'whatsapp');
  if (!row) return null;
  return Object.assign({}, row, {
    connected: row.status === 'connected',
    token: crypto.decrypt(row.token_enc),
    appSecret: crypto.decrypt(row.app_secret_enc),
  });
}

function logEvent(db, businessId, kind, detail) {
  db.prepare('INSERT INTO channel_events (business_id, kind, detail) VALUES (?, ?, ?)')
    .run(businessId, kind, String(detail || '').slice(0, 500));
}

function events(db, businessId, limit) {
  return db.prepare('SELECT * FROM channel_events WHERE business_id = ? ORDER BY id DESC LIMIT ?')
    .all(businessId, limit || 8);
}

module.exports = {
  KINDS,
  KIND_MAP,
  labelOf,
  hasCredentials,
  markWorking,
  setPublicBase,
  list,
  get,
  save,
  setCheck,
  findByPhoneNumberId,
  findByVerifyToken,
  logEvent,
  events,
};
