'use strict';
// A copy of the database, taken every night, checked, kept, and restorable.
//
// The database is the clinic's whole business: bookings, patients, prices, the
// conversation history. A copy nobody has ever restored is a hope, not a
// backup, so this file does both jobs and proves both: it writes a snapshot with
// SQLite's own VACUUM INTO, opens the result and runs SQLite's integrity check on
// it, and it can put one back and show the rows that came back.
//
// A failure is never silent: it lands as a row the platform owner sees, with the
// reason, and nothing half-written is left on disk.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const backupCrypto = require('./backupCrypto');

const KEEP = 14;
const TABLES = ['businesses', 'bookings', 'chat_sessions', 'customers'];

function stamp(date) {
  const d = date instanceof Date ? date : new Date();
  return d.toISOString().slice(0, 19).replace(/[:T]/g, '-');
}

function dirFor(dbPath) {
  return path.join(path.dirname(dbPath), 'backups');
}

function dbPathOf(db) {
  const name = db && db.name;
  if (name && name !== ':memory:') return name;
  return process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'botstudio.db');
}

// Open the file and ask SQLite itself whether it is intact, then count the rows
// that would be missed if it were not.
function verify(file) {
  if (!file || !fs.existsSync(file)) return { ok: false, error: 'missing' };
  // The copy on disk is encrypted, so the check decrypts it to a temporary file
  // first: what is on disk is what gets checked, not some plaintext beside it.
  let plain = file;
  let temp = null;
  if (backupCrypto.isEncrypted(file)) {
    temp = file + '.check';
    try {
      backupCrypto.decryptToFile(file, temp);
      plain = temp;
    } catch (err) {
      try { if (fs.existsSync(temp)) fs.rmSync(temp); } catch (e) { /* nothing to clean */ }
      return { ok: false, error: err.code === 'WRONG_KEY' ? 'wrong_backup_key' : 'not_a_backup_file' };
    }
  }
  let copy = null;
  try {
    copy = new Database(plain, { readonly: true, fileMustExist: true });
    const check = copy.pragma('integrity_check', { simple: true });
    if (String(check) !== 'ok') return { ok: false, error: 'integrity: ' + check };
    const counts = {};
    for (const table of TABLES) {
      try { counts[table] = copy.prepare('SELECT COUNT(*) c FROM ' + table).get().c; } catch (err) { counts[table] = null; }
    }
    return { ok: true, counts, bytes: fs.statSync(file).size };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (copy) copy.close();
    try { if (temp && fs.existsSync(temp)) fs.rmSync(temp); } catch (e) { /* nothing to clean */ }
  }
}

// The owner reads Arabic, so a failure says what happened in Arabic. The raw
// system message stays available, but not as the sentence he has to read.
function reasonAr(err) {
  const text = String(err || '');
  if (!text) return 'تعذّر أخذ النسخة بدون سبب مسجل';
  if (/ENOSPC|disk is full|database or disk is full/i.test(text)) return 'القرص ممتلئ، ما فيه مساحة للنسخة';
  if (/EACCES|EPERM|permission denied/i.test(text)) return 'ما عندنا صلاحية نكتب في مجلد النسخ';
  if (/ENOTDIR|ENOENT|no such file/i.test(text)) return 'مجلد النسخ غير موجود أو غير صالح';
  if (/integrity/i.test(text)) return 'النسخة ما نجحت في فحص السلامة';
  if (/exists/i.test(text)) return 'فيه نسخة بنفس الاسم، أعد المحاولة';
  if (/missing/i.test(text)) return 'ملف النسخة غير موجود';
  if (/no_backup_key|BACKUP_KEY/i.test(text)) return 'مفتاح تشفير النسخ (BACKUP_KEY) غير مضبوط، فما أخذنا نسخة';
  if (/wrong_backup_key|WRONG_KEY/i.test(text)) return 'مفتاح التشفير ما يفتح هذي النسخة، أو الملف تالف';
  if (/not_a_backup_file|NOT_A_BACKUP/i.test(text)) return 'الملف ليس نسخة مشفّرة من هذه المنصة';
  return 'تعذّر أخذ النسخة';
}

function record(db, row) {
  try {
    db.prepare(
      `INSERT INTO backups (started_at, finished_at, status, path, bytes, businesses, bookings, error, trigger_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.started, new Date().toISOString(), row.status, row.path || null, row.bytes || null,
      row.counts ? row.counts.businesses : null, row.counts ? row.counts.bookings : null,
      row.error || null, row.trigger || 'manual'
    );
  } catch (err) {
    console.error('[backup] could not record the run: ' + err.message);
  }
}

// Copies written before the backup was encrypted are still a readable copy of the
// database, and a prune only removes them once there are more than fourteen. They
// are deleted on the next run instead, so "encrypted from now on" is not a claim
// about a folder that still holds plaintext.
function purgePlaintext(dir, keepFile) {
  const removed = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (err) { return removed; }
  const keep = keepFile ? path.resolve(keepFile) : null;
  for (const name of names) {
    if (!/^botstudio-.*\.db$/.test(name)) continue;
    const full = path.join(dir, name);
    if (keep && path.resolve(full) === keep) continue;
    try { fs.rmSync(full); removed.push(name); } catch (err) { /* keep going */ }
  }
  return removed;
}

function prune(dir, keep) {
  const limit = Number(keep || KEEP);
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((name) => /^botstudio-.*\.db(\.enc)?$/.test(name)).sort();
  } catch (err) {
    return [];
  }
  const extra = files.slice(0, Math.max(0, files.length - limit));
  for (const name of extra) {
    try { fs.rmSync(path.join(dir, name)); } catch (err) { /* keep going */ }
  }
  return extra;
}

// A copy that failed is the clinics' data, not only the platform's problem, so
// every clinic hears about it once a day through the notification centre.
function failureNotice(db, error) {
  try {
    const notifications = require('./notifications');
    const rows = db.prepare('SELECT id FROM businesses ORDER BY id').all();
    for (const row of rows) notifications.noticeBackupFailure(db, row.id, { error, reason: reasonAr(error) });
  } catch (err) {
    console.error('[backup] failure notice failed: ' + err.message);
  }
}

function run(db, opts) {
  const o = opts || {};
  const target = o.dbPath || dbPathOf(db);
  const dir = o.dir || dirFor(target);
  const started = new Date().toISOString();
  // No key, no copy. A plaintext copy that nobody asked for is worse than a
  // missing one: it sits on disk looking exactly like a good backup.
  if (!backupCrypto.available()) {
    const error = 'BACKUP_KEY is not set: the copy is not written unencrypted';
    record(db, { started, status: 'failed', path: null, error, trigger: o.trigger });
    console.error('[backup] failed: ' + error);
    failureNotice(db, error);
    return { ok: false, error, file: null };
  }
  // Two copies in the same second must not fight over one name.
  let file = path.join(dir, 'botstudio-' + stamp() + '.db');
  for (let n = 2; fs.existsSync(file); n += 1) file = path.join(dir, 'botstudio-' + stamp() + '-' + n + '.db');
  try {
    fs.mkdirSync(dir, { recursive: true });
    db.prepare('VACUUM INTO ?').run(file);
    const check = verify(file);
    // The plaintext exists for the length of the check and no longer: the file
    // that stays on disk, and the one that leaves the building, is encrypted.
    let encFile = null;
    let encBytes = null;
    if (check.ok) {
      encFile = file + '.enc';
      const enc = backupCrypto.encryptFile(file, encFile);
      encBytes = enc.bytes;
      fs.rmSync(file);
      file = encFile;
    }
    record(db, { started, status: check.ok ? 'ok' : 'failed', path: check.ok ? file : null, bytes: check.ok ? (encBytes || check.bytes) : check.bytes, counts: check.counts, error: check.ok ? null : check.error, trigger: o.trigger });
    if (!check.ok) {
      try { fs.rmSync(file); } catch (err) { /* nothing to clean */ }
      console.error('[backup] failed the check: ' + check.error);
      failureNotice(db, check.error);
      return { ok: false, error: check.error, file: null };
    }
    prune(dir, o.keep);
    const plain = purgePlaintext(dir, file);
    if (plain.length) console.log('[backup] removed ' + plain.length + ' unencrypted copy(ies) left from before encryption');
    // The copy that leaves the building. It never blocks the backup that just
    // succeeded, and its failure is a row the owner sees, not an exception.
    try {
      const offsite = require('./offsite');
      if (offsite.configured()) {
        const job = offsite.send(db, file);
        if (job && job.catch) job.catch(() => {});
      }
    } catch (err) { /* nothing about the offsite copy may undo a good backup */ }
    return { ok: true, file, bytes: check.bytes, counts: check.counts, error: null };
  } catch (err) {
    try { if (fs.existsSync(file)) fs.rmSync(file); } catch (e) { /* nothing to clean */ }
    record(db, { started, status: 'failed', path: null, error: err.message, trigger: o.trigger });
    console.error('[backup] failed: ' + err.message);
    failureNotice(db, err.message);
    return { ok: false, error: err.message, file: null };
  }
}

// Put a copy back. The live file is copied aside first, so a restore that goes
// wrong can itself be undone, and the restored file is checked before anybody is
// told it worked.
function restoreTo(dbPath, file, opts) {
  const o = opts || {};
  // The file name comes from a form, so it is checked against the folder this
  // app writes copies into: nothing outside it can be copied over the database.
  const dir = dirFor(dbPath);
  const rel = path.relative(dir, path.resolve(String(file || '')));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: 'outside_backups' };
  }
  // An encrypted copy is decrypted to a temporary file first, and the temporary
  // file is what gets checked: a wrong key stops here, before the live database
  // is touched.
  let plain = file;
  let temp = null;
  if (backupCrypto.isEncrypted(file)) {
    temp = path.join(dir, '.restore-' + stamp() + '.db');
    try {
      backupCrypto.decryptToFile(file, temp);
    } catch (err) {
      try { if (fs.existsSync(temp)) fs.rmSync(temp); } catch (e) { /* nothing to clean */ }
      return { ok: false, error: err.code === 'WRONG_KEY' ? 'wrong_backup_key' : (err.message || 'not_a_backup_file') };
    }
    plain = temp;
  }
  const check = verify(plain);
  if (!check.ok) {
    try { if (temp && fs.existsSync(temp)) fs.rmSync(temp); } catch (e) { /* nothing to clean */ }
    return { ok: false, error: 'the copy is not usable: ' + check.error };
  }
  const safetyDir = o.safetyDir || dirFor(dbPath);
  let safety = null;
  try {
    fs.mkdirSync(safetyDir, { recursive: true });
    if (fs.existsSync(dbPath)) {
      safety = path.join(safetyDir, 'before-restore-' + stamp() + '.db');
      fs.copyFileSync(dbPath, safety);
    }
    for (const suffix of ['-wal', '-shm']) {
      const side = dbPath + suffix;
      if (fs.existsSync(side)) fs.rmSync(side);
    }
    fs.copyFileSync(plain, dbPath);
    const after = verify(dbPath);
    if (!after.ok) return { ok: false, error: 'the restored file failed the check: ' + after.error, safety };
    return { ok: true, safety, counts: after.counts, bytes: after.bytes };
  } catch (err) {
    return { ok: false, error: err.message, safety };
  } finally {
    try { if (temp && fs.existsSync(temp)) fs.rmSync(temp); } catch (e) { /* nothing to clean */ }
  }
}

function recent(db, limit) {
  return db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT ?').all(Number(limit || 10));
}

function lastOk(db) {
  return db.prepare("SELECT * FROM backups WHERE status = 'ok' ORDER BY id DESC LIMIT 1").get() || null;
}

function lastFailed(db) {
  return db.prepare("SELECT * FROM backups WHERE status = 'failed' ORDER BY id DESC LIMIT 1").get() || null;
}

// The nightly run: once in every stretch of `hours`, and only while the platform
// is awake to do it.
function due(db, opts) {
  const hours = Number((opts && opts.hours) || 20);
  const last = lastOk(db);
  if (!last) return true;
  const at = Date.parse(last.finished_at || last.started_at || '');
  if (!at) return true;
  return Date.now() - at > hours * 3600 * 1000;
}

module.exports = { run, verify, restoreTo, recent, lastOk, lastFailed, due, prune, purgePlaintext, dirFor, dbPathOf, reasonAr, KEEP, TABLES };
