'use strict';
// A clinic's own key is encrypted before it touches the database, so a copy of
// the file is not a copy of the keys. The master key comes from BS_SECRET_KEY
// when the deployment sets one, and otherwise from a file next to the database
// that only this process can read. Losing that file loses the stored keys, not
// the clinic's account: the clinic pastes the key again.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function keyFile() {
  if (process.env.BS_SECRET_FILE) return process.env.BS_SECRET_FILE;
  const dbPath = process.env.DB_PATH || path.join(process.cwd(), 'data', 'app.db');
  return path.join(path.dirname(dbPath), 'secret.key');
}

let cached = null;

function masterKey() {
  if (cached) return cached;
  const fromEnv = String(process.env.BS_SECRET_KEY || '').trim();
  if (fromEnv) {
    cached = crypto.createHash('sha256').update(fromEnv).digest();
    return cached;
  }
  const file = keyFile();
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (raw.length === 64) {
      cached = Buffer.from(raw, 'hex');
      return cached;
    }
  } catch (err) {
    // First run on this deployment: make one.
  }
  const made = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, made.toString('hex'), { mode: 0o600 });
  cached = made;
  return cached;
}

function encrypt(plain) {
  const text = String(plain == null ? '' : plain);
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), body.toString('base64')].join('.');
}

function decrypt(blob) {
  const parts = String(blob || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('secret_format');
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const body = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

// A signature over a value the platform hands out, such as a patient's link.
// Same key as the stored secrets, a different label, so a signature can never
// be replayed as an encrypted secret or the other way round.
function sign(text) {
  return crypto.createHmac('sha256', masterKey()).update('sig:' + String(text)).digest('base64url');
}

function signedEqual(a, b) {
  const x = Buffer.from(String(a == null ? '' : a));
  const y = Buffer.from(String(b == null ? '' : b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function last4(plain) {
  const text = String(plain == null ? '' : plain).trim();
  return text.length >= 4 ? text.slice(-4) : '';
}

module.exports = { encrypt, decrypt, last4, keyFile, sign, signedEqual };
