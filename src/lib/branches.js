'use strict';
// Branches: one clinic account, several places. Every branch is a business row
// of its own, with its own address, phone, doctors, hours and bookings. The row
// the others hang from is the main branch and carries parent_id = NULL.
//
// Nothing about booking changes: a booking already belongs to exactly one
// business_id, so two branches can take the same slot at the same minute and
// neither one sees the other's patients.

function row(db, id) {
  const n = Number(id);
  if (!n) return null;
  return db.prepare('SELECT id, parent_id FROM businesses WHERE id = ?').get(n) || null;
}

function rootOf(db, businessId) {
  const r = row(db, businessId);
  if (!r) return null;
  return r.parent_id || r.id;
}

function isMain(db, businessId) {
  const r = row(db, businessId);
  return Boolean(r && !r.parent_id);
}

// The main branch first, then the branches that hang from it.
function list(db, businessId) {
  const root = rootOf(db, businessId);
  if (!root) return [];
  return db.prepare(
    `SELECT b.id, b.name, b.city, b.address, b.phone, b.whatsapp, b.slug, b.serial, b.parent_id,
            (SELECT COUNT(*) FROM bookings k WHERE k.business_id = b.id AND k.status = 'confirmed') AS bookings,
            (SELECT COUNT(*) FROM doctors d WHERE d.business_id = b.id AND d.active = 1) AS doctors,
            (SELECT COUNT(*) FROM services s WHERE s.business_id = b.id AND s.active = 1) AS services
       FROM businesses b
      WHERE b.id = ? OR b.parent_id = ?
      ORDER BY (b.parent_id IS NOT NULL), b.id`
  ).all(root, root);
}

function ids(db, businessId) {
  return list(db, businessId).map((b) => b.id);
}

// Whether the account that owns businessId may open candidateId.
function inGroup(db, businessId, candidateId) {
  const want = Number(candidateId);
  if (!want) return false;
  return ids(db, businessId).indexOf(want) !== -1;
}

function freeSlug(db, base) {
  const clean = String(base || 'branch').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'branch';
  const taken = (s) => Boolean(db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(s));
  if (!taken(clean)) return clean;
  for (let n = 2; n < 500; n += 1) {
    const next = clean + '-' + n;
    if (!taken(next)) return next;
  }
  return clean + '-' + Date.now();
}

function freeSerial(db, base) {
  const clean = String(base || 'BS').trim() || 'BS';
  const taken = (s) => Boolean(db.prepare('SELECT 1 FROM businesses WHERE serial = ?').get(s));
  for (let n = 2; n < 500; n += 1) {
    const next = clean + '-' + n;
    if (!taken(next)) return next;
  }
  return clean + '-' + Date.now();
}

// A new branch starts with the same services, the same doctors and the same
// hours as the branch it was opened from, so the desk can take a booking there
// the same minute. Prices and names stay editable branch by branch.
function create(db, parentId, input) {
  const parent = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(parentId));
  if (!parent) return { ok: false, error: 'no_parent' };
  const name = String((input && input.name) || '').trim();
  if (!name) return { ok: false, error: 'no_name' };
  const root = parent.parent_id || parent.id;
  const slug = freeSlug(db, (input && input.slug) || parent.slug + '-branch');
  const serial = freeSerial(db, parent.serial);
  const id = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, vertical,
                             serial, bot_enabled, bot_name, greeting, parent_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    name, slug,
    String((input && input.city) || parent.city || '').trim() || null,
    String((input && input.address) || '').trim() || null,
    String((input && input.phone) || '').trim() || null,
    String((input && input.whatsapp) || '').trim() || null,
    parent.timezone, parent.currency, parent.vertical,
    serial, parent.bot_enabled, parent.bot_name, parent.greeting, root
  ).lastInsertRowid;

  const insService = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes, description, active, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const s of db.prepare('SELECT * FROM services WHERE business_id = ? ORDER BY sort, id').all(parent.id)) {
    insService.run(id, s.name, s.price, s.duration_minutes, s.description, s.active, s.sort);
  }
  const insDoctor = db.prepare('INSERT INTO doctors (business_id, name, specialty, active) VALUES (?, ?, ?, ?)');
  const insHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (const d of db.prepare('SELECT * FROM doctors WHERE business_id = ? ORDER BY id').all(parent.id)) {
    const newId = insDoctor.run(id, d.name, d.specialty, d.active).lastInsertRowid;
    for (const h of db.prepare('SELECT weekday, start_time, end_time FROM doctor_hours WHERE doctor_id = ?').all(d.id)) {
      insHours.run(newId, h.weekday, h.start_time, h.end_time);
    }
  }
  return { ok: true, id, slug, serial, parentId: root };
}

// How a clinic with branches answers the phone: every branch on its own number
// and page (the default), or one number where the bot asks which branch first.
const MODES = ['separate', 'one_number'];

function modeOf(db, businessId) {
  const root = rootOf(db, businessId);
  if (!root) return 'separate';
  const row = db.prepare('SELECT branch_mode FROM businesses WHERE id = ?').get(root);
  return row && MODES.indexOf(row.branch_mode) !== -1 ? row.branch_mode : 'separate';
}

function setMode(db, businessId, mode) {
  const root = rootOf(db, businessId);
  if (!root) return { ok: false, error: 'no_business' };
  if (MODES.indexOf(String(mode)) === -1) return { ok: false, error: 'bad_mode' };
  db.prepare('UPDATE businesses SET branch_mode = ? WHERE id = ?').run(String(mode), root);
  return { ok: true, mode: String(mode) };
}

// True only when the patient has to be asked: one number, and more than one place.
function needsChoice(db, biz) {
  if (!biz) return false;
  if (modeOf(db, biz.id) !== 'one_number') return false;
  return list(db, biz.id).length > 1;
}

module.exports = { row, rootOf, isMain, list, ids, inGroup, create, freeSlug, freeSerial, MODES, modeOf, setMode, needsChoice };
