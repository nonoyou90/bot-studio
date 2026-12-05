'use strict';
// Saved personalities: a preset of name, tone, dialect, greeting and reply
// style that can be applied to a clinic in one click. A preset is either
// private to its clinic or shared, which makes it visible to the owner's other
// clinics too.

const botconfig = require('./botconfig');

function clean(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 120);
}

function normalize(body, base) {
  const prev = base || {};
  const tone = botconfig.TONES.includes(body.tone) ? body.tone : (prev.tone || 'ودود');
  const dialect = botconfig.DIALECTS.includes(body.dialect) ? body.dialect : (prev.dialect || 'خليجي');
  const replyLength = botconfig.LENGTHS.includes(body.reply_length) ? body.reply_length : (prev.reply_length || 'قصير');
  const emojiRaw = Object.prototype.hasOwnProperty.call(body, 'use_emoji') ? body.use_emoji : prev.use_emoji;
  const useEmoji = emojiRaw === undefined
    ? 1
    : (emojiRaw === '1' || emojiRaw === 1 || emojiRaw === true ? 1 : 0);
  const sharedRaw = Object.prototype.hasOwnProperty.call(body, 'shared') ? body.shared : prev.shared;
  const shared = sharedRaw === '1' || sharedRaw === 1 || sharedRaw === true ? 1 : 0;
  return {
    name: clean(body.name, 60) || prev.name || 'شخصية جديدة',
    bot_name: clean(body.bot_name, 40) || prev.bot_name || null,
    tone,
    dialect,
    greeting: clean(body.greeting, 300) || prev.greeting || null,
    reply_length: replyLength,
    use_emoji: useEmoji,
    shared,
  };
}

function list(db, businessId) {
  return db.prepare(
    `SELECT p.*, CASE WHEN p.business_id = ? THEN 1 ELSE 0 END AS mine,
            b.name AS owner_clinic
       FROM personas p LEFT JOIN businesses b ON b.id = p.business_id
      WHERE p.business_id = ? OR p.shared = 1
      ORDER BY mine DESC, p.id`
  ).all(businessId, businessId);
}

function get(db, id, businessId) {
  const row = db.prepare('SELECT * FROM personas WHERE id = ?').get(id);
  if (!row) return null;
  if (row.business_id !== businessId && !row.shared) return null;
  return row;
}

function create(db, businessId, body) {
  const data = normalize(body, {});
  const info = db.prepare(
    `INSERT INTO personas (business_id, name, bot_name, tone, dialect, greeting, reply_length, use_emoji, shared)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(businessId, data.name, data.bot_name, data.tone, data.dialect, data.greeting, data.reply_length, data.use_emoji, data.shared);
  return db.prepare('SELECT * FROM personas WHERE id = ?').get(info.lastInsertRowid);
}

// Only the owning clinic can edit or delete a preset.
function update(db, id, businessId, body) {
  const row = db.prepare('SELECT * FROM personas WHERE id = ?').get(id);
  if (!row || row.business_id !== businessId) return null;
  const data = normalize(body, row);
  db.prepare(
    `UPDATE personas SET name = ?, bot_name = ?, tone = ?, dialect = ?, greeting = ?, reply_length = ?, use_emoji = ?, shared = ?
      WHERE id = ?`
  ).run(data.name, data.bot_name, data.tone, data.dialect, data.greeting, data.reply_length, data.use_emoji, data.shared, row.id);
  return db.prepare('SELECT * FROM personas WHERE id = ?').get(row.id);
}

function remove(db, id, businessId) {
  const row = db.prepare('SELECT * FROM personas WHERE id = ?').get(id);
  if (!row || row.business_id !== businessId) return false;
  db.prepare('UPDATE businesses SET persona_id = NULL WHERE persona_id = ?').run(row.id);
  db.prepare('DELETE FROM personas WHERE id = ?').run(row.id);
  return true;
}

// Copy the preset onto the clinic, then record a version so the change can be undone.
function apply(db, businessId, personaId, createdBy) {
  const persona = get(db, personaId, businessId);
  if (!persona) return null;
  const before = botconfig.getConfig(db, businessId);
  if (!before) return null;

  db.prepare(
    `UPDATE businesses SET bot_name = ?, tone = ?, dialect = ?, greeting = ?, reply_length = ?, use_emoji = ?, persona_id = ?
      WHERE id = ?`
  ).run(
    persona.bot_name || before.botName,
    persona.tone || before.tone,
    persona.dialect || before.dialect,
    persona.greeting || before.greeting,
    persona.reply_length || before.replyLength,
    persona.use_emoji ? 1 : 0,
    persona.id,
    businessId
  );
  botconfig.addVersion(db, businessId, `تطبيق شخصية: ${persona.name}`, createdBy || 'المالك');
  return { ok: true, persona, config: botconfig.getConfig(db, businessId) };
}

module.exports = { list, get, create, update, remove, apply, normalize };
