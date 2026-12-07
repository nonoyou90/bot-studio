'use strict';
// Knowledge bases: what a clinic's bot knows beyond its services and hours.
// Every read and write is scoped to one clinic (businessId), so two clinics on
// the same install never see each other's bases.

const MAX_ENTRY_CHARS = 20000;

function clean(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 500);
}

function listBases(db, businessId) {
  return db.prepare(
    `SELECT kb.*, (SELECT COUNT(*) FROM knowledge_entries e WHERE e.knowledge_base_id = kb.id) AS entries,
            (SELECT COUNT(*) FROM bot_knowledge bk WHERE bk.knowledge_base_id = kb.id AND bk.business_id = kb.business_id) AS linked
       FROM knowledge_bases kb WHERE kb.business_id = ? ORDER BY kb.id`
  ).all(businessId).map((row) => Object.assign(row, { linked: Boolean(row.linked) }));
}

function getBase(db, id, businessId) {
  const row = db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(id);
  if (!row || row.business_id !== businessId) return null;
  return row;
}

function createBase(db, businessId, body) {
  const name = clean(body.name, 80);
  if (!name) return null;
  const info = db.prepare('INSERT INTO knowledge_bases (business_id, name, description) VALUES (?, ?, ?)')
    .run(businessId, name, clean(body.description, 300) || null);
  return getBase(db, info.lastInsertRowid, businessId);
}

function updateBase(db, id, businessId, body) {
  const base = getBase(db, id, businessId);
  if (!base) return null;
  const name = clean(body.name, 80) || base.name;
  db.prepare('UPDATE knowledge_bases SET name = ?, description = ? WHERE id = ?')
    .run(name, clean(body.description, 300) || null, base.id);
  return getBase(db, base.id, businessId);
}

function deleteBase(db, id, businessId) {
  const base = getBase(db, id, businessId);
  if (!base) return false;
  db.prepare('DELETE FROM bot_knowledge WHERE knowledge_base_id = ?').run(base.id);
  db.prepare('DELETE FROM knowledge_entries WHERE knowledge_base_id = ?').run(base.id);
  db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(base.id);
  return true;
}

function entriesOf(db, kbId, businessId, query) {
  const base = getBase(db, kbId, businessId);
  if (!base) return [];
  const q = clean(query, 100);
  if (!q) {
    return db.prepare('SELECT * FROM knowledge_entries WHERE knowledge_base_id = ? ORDER BY id').all(base.id);
  }
  const like = `%${q}%`;
  return db.prepare(
    `SELECT * FROM knowledge_entries WHERE knowledge_base_id = ?
       AND (title LIKE ? OR body LIKE ? OR question LIKE ? OR answer LIKE ?) ORDER BY id`
  ).all(base.id, like, like, like, like);
}

// kind: note | qa | text | file
function addEntry(db, kbId, businessId, body) {
  const base = getBase(db, kbId, businessId);
  if (!base) return null;
  const kind = ['note', 'qa', 'text', 'file'].includes(body.kind) ? body.kind : 'note';
  let title = clean(body.title, 120);
  let text = clean(body.body, MAX_ENTRY_CHARS);
  let question = clean(body.question, 300);
  let answer = clean(body.answer, 4000);
  let source = clean(body.source, 200);

  if (kind === 'qa') {
    if (!question || !answer) return null;
    title = title || question.slice(0, 120);
    text = null;
  } else {
    if (!text) return null;
    question = null;
    answer = null;
  }

  const info = db.prepare(
    'INSERT INTO knowledge_entries (knowledge_base_id, kind, title, body, question, answer, source) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(base.id, kind, title || null, text || null, question || null, answer || null, source || null);
  return db.prepare('SELECT * FROM knowledge_entries WHERE id = ?').get(info.lastInsertRowid);
}

function deleteEntry(db, entryId, businessId) {
  const row = db.prepare(
    `SELECT e.id FROM knowledge_entries e JOIN knowledge_bases kb ON kb.id = e.knowledge_base_id
      WHERE e.id = ? AND kb.business_id = ?`
  ).get(entryId, businessId);
  if (!row) return false;
  db.prepare('DELETE FROM knowledge_entries WHERE id = ?').run(row.id);
  return true;
}

// Search every base the clinic owns, not only the ones linked to the bot.
function searchEntries(db, businessId, query) {
  const q = clean(query, 100);
  if (!q) return [];
  const like = `%${q}%`;
  return db.prepare(
    `SELECT e.*, kb.name AS base_name,
            EXISTS (SELECT 1 FROM bot_knowledge bk WHERE bk.knowledge_base_id = kb.id AND bk.business_id = kb.business_id) AS linked
       FROM knowledge_entries e JOIN knowledge_bases kb ON kb.id = e.knowledge_base_id
      WHERE kb.business_id = ?
        AND (e.title LIKE ? OR e.body LIKE ? OR e.question LIKE ? OR e.answer LIKE ?)
      ORDER BY e.id DESC LIMIT 100`
  ).all(businessId, like, like, like, like);
}

/* ---------------- what the bot may quote back ----------------
   The rules engine has no model to reason with. Without this, a clinic that
   filled its knowledge base got nothing back from a rules-only bot: prices and
   hours came from the clinic's fields, and every policy it had typed was
   invisible. So one entry, from a base linked to the bot, is quoted verbatim
   when the patient's own words clearly match it, and nothing is quoted when the
   match is weak or two entries are close. A wrong policy quoted confidently is
   worse than a handoff. */

const STOP = new Set((
  'انا انت هو هي هم احنا نحن من في على عن الى مع هل ما ماذا وش ايش كيف متى وين اي اذا كان كانت هذا هذه ذلك التي الذي ' +
  'ولا لكن او ثم قد كل بعد قبل عند عندي عندكم ابغى ابي تبغى تقدر تقدرون ممكن لو سمحت يعني شي شيء فيه فيها عليه عليها ' +
  'لها له يا و ان قال تقول اقول بس كذا هنا هناك الان الحين'
).split(/\s+/).filter(Boolean));

function fold(text) {
  return String(text == null ? '' : text)
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function words(text) {
  return fold(text).split(' ')
    .map((word) => (word.length >= 4 && word.startsWith('ال') ? word.slice(2) : word))
    .filter((word) => word.length > 2 && !STOP.has(word));
}

// Arabic inflects: ألغي / تلغي / الإلغاء are one word to a reader. Exact token
// equality would miss all three, so a match is a shared stem in either
// direction, never shorter than three letters.
function shares(field, token) {
  for (const word of field) {
    if (word === token) return true;
    if (word.length >= 3 && token.length >= 3 && (word.includes(token) || token.includes(word))) return true;
  }
  return false;
}

// The single entry worth quoting, or null. opts.min (default 4) is the score a
// match must reach; the runner-up has to be clearly behind it.
function answerFor(db, businessId, query, opts) {
  const o = opts || {};
  const min = Number.isFinite(o.min) ? Number(o.min) : 4;
  const rows = db.prepare(
    `SELECT e.*, kb.name AS base_name
       FROM knowledge_entries e
       JOIN knowledge_bases kb ON kb.id = e.knowledge_base_id
       JOIN bot_knowledge bk ON bk.knowledge_base_id = kb.id AND bk.business_id = kb.business_id
      WHERE kb.business_id = ?`
  ).all(Number(businessId));
  if (!rows.length) return null;
  const asked = words(query);
  if (!asked.length) return null;

  const scored = [];
  for (const row of rows) {
    const question = words(row.question || '');
    const title = words(row.title || '');
    const body = words((row.body || '') + ' ' + (row.answer || ''));
    let score = 0;
    const hits = [];
    for (const token of asked) {
      const inQuestion = shares(question, token);
      const inTitle = shares(title, token);
      const inBody = shares(body, token);
      if (!inQuestion && !inTitle && !inBody) continue;
      hits.push(token);
      score += inQuestion ? 4 : inTitle ? 3 : 1;
    }
    if (score >= min) scored.push({ row, score, hits });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  const second = scored[1];
  // A near tie is not an answer: two policies score the same, so the bot would
  // be picking one at random. Hand off instead.
  if (second && best.score < second.score + 3) return null;
  const text = String(best.row.answer || best.row.body || '').trim();
  if (!text) return null;
  return {
    id: best.row.id,
    base: best.row.base_name,
    title: best.row.title || best.row.question || best.row.base_name,
    text: text.slice(0, 1200),
    score: best.score,
    hits: best.hits,
  };
}

// The newest things the bot learned, across every base. The screen shows what
// is inside the bases, not only how many bases there are.
function recentEntries(db, businessId, limit) {
  const take = Math.min(20, Math.max(1, Number(limit) || 6));
  return db.prepare(
    `SELECT e.*, kb.name AS base_name, kb.id AS base_id
       FROM knowledge_entries e JOIN knowledge_bases kb ON kb.id = e.knowledge_base_id
      WHERE kb.business_id = ?
      ORDER BY e.id DESC LIMIT ?`
  ).all(businessId, take);
}

function setLinked(db, kbId, businessId, on) {
  const base = getBase(db, kbId, businessId);
  if (!base) return false;
  if (on) {
    db.prepare('INSERT OR IGNORE INTO bot_knowledge (business_id, knowledge_base_id) VALUES (?, ?)')
      .run(businessId, base.id);
  } else {
    db.prepare('DELETE FROM bot_knowledge WHERE business_id = ? AND knowledge_base_id = ?').run(businessId, base.id);
  }
  return true;
}

function isLinked(db, kbId, businessId) {
  return Boolean(db.prepare('SELECT 1 AS ok FROM bot_knowledge WHERE business_id = ? AND knowledge_base_id = ?')
    .get(businessId, kbId));
}

function stats(db, businessId) {
  const bases = listBases(db, businessId);
  const entries = bases.reduce((sum, b) => sum + b.entries, 0);
  const linked = bases.filter((b) => b.linked);
  return {
    bases: bases.length,
    entries,
    linkedBases: linked.length,
    linkedEntries: linked.reduce((sum, b) => sum + b.entries, 0),
  };
}

module.exports = {
  MAX_ENTRY_CHARS,
  recentEntries,
  listBases,
  getBase,
  createBase,
  updateBase,
  deleteBase,
  entriesOf,
  addEntry,
  deleteEntry,
  searchEntries,
  answerFor,
  setLinked,
  isLinked,
  stats,
};
