'use strict';
// The owner's password, stored as a scrypt hash in the clinic's own database so
// it can be changed from the app instead of an environment variable and a
// restart. If no hash is stored yet, the environment value still works, which
// is what keeps an existing install logging in after this ships.

const crypto = require('crypto');
const security = require('./security');

const KEY = 'admin_password_hash';

function stored(db) {
  const row = db.prepare('SELECT value FROM app_keys WHERE name = ?').get(KEY);
  return row ? String(row.value) : '';
}

function hash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return 'scrypt:' + salt + ':' + derived;
}

function matches(record, password) {
  const parts = String(record || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const derived = crypto.scryptSync(String(password), parts[1], 32).toString('hex');
  return security.safeEqual(derived, parts[2]);
}

// What the login checks: a stored hash when there is one, the environment
// otherwise. Never both, so changing the password from the app actually takes
// effect.
function verify(db, password) {
  const record = stored(db);
  if (record) return matches(record, password);
  return security.safeEqual(String(password || ''), process.env.ADMIN_PASSWORD || 'admin123');
}

// True while nobody has chosen a console password: no hash stored and the
// environment still holds the built-in default. The login page prints the
// default only in that state, and stops the moment it stops being true.
function isDefault(db) {
  if (stored(db)) return false;
  const env = String(process.env.ADMIN_PASSWORD || '').trim();
  return !env || env === 'admin123';
}

function set(db, password) {
  const value = hash(password);
  db.prepare('INSERT INTO app_keys (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value')
    .run(KEY, value);
  return true;
}

function isCustom(db) {
  return Boolean(stored(db));
}

module.exports = { isDefault, verify, set, isCustom, hash, matches };
