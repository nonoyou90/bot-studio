'use strict';
// One-time codes for the owner account, in the standard shape every
// authenticator app already speaks: RFC 6238, 6 digits, 30 seconds, SHA-1.
//
// Nothing here stores or logs a code. The secret lives on the staff row, the code
// is checked and thrown away, and a step that has already been used cannot be
// used again, so a code seen over someone's shoulder is worth one login at most.

const crypto = require('crypto');

const DIGITS = 6;
const PERIOD = 30; // seconds
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// 20 bytes is what every authenticator app expects to be handed.
function secret(bytes) {
  return base32(crypto.randomBytes(Number(bytes) || 20));
}

function stepAt(atMs) {
  return Math.floor((Number.isFinite(atMs) ? atMs : Date.now()) / (PERIOD * 1000));
}

function code(secretBase32, atMs) {
  const step = stepAt(atMs);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  buf.writeUInt32BE(step >>> 0, 4);
  const mac = crypto.createHmac('sha1', fromBase32(secretBase32)).update(buf).digest();
  const offset = mac[mac.length - 1] & 15;
  const num = ((mac[offset] & 127) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(num % 10 ** DIGITS).padStart(DIGITS, '0');
}

// The clock on the phone and the clock here drift, so the step before and after
// are accepted too. A step that was already used is refused, which is what stops
// a code being replayed.
function verify(secretBase32, given, atMs, lastUsedStep) {
  const clean = String(given || '').replace(/[^\d]/g, '');
  if (clean.length !== DIGITS || !secretBase32) return { ok: false, reason: 'bad_code' };
  const now = stepAt(atMs);
  for (const drift of [0, -1, 1]) {
    const step = now + drift;
    if (Number.isFinite(lastUsedStep) && lastUsedStep && step <= lastUsedStep) continue;
    const expected = code(secretBase32, step * PERIOD * 1000);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) return { ok: true, step };
  }
  return { ok: false, reason: 'bad_code' };
}

// What an authenticator app scans, and what someone can type in by hand when the
// camera will not read it.
function otpauthUri(secretBase32, account, issuer) {
  const label = encodeURIComponent(String(issuer || 'Bot Studio') + ':' + String(account || ''));
  const params = new URLSearchParams({
    secret: String(secretBase32 || ''),
    issuer: String(issuer || 'Bot Studio'),
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(PERIOD),
  });
  return 'otpauth://totp/' + label + '?' + params.toString();
}

// Recovery codes are shown once and stored only as hashes: the clinic keeps the
// paper, and a copy of the database cannot be used to sign in with them.
function recoveryCodes(count) {
  const out = [];
  for (let i = 0; i < (Number(count) || 8); i += 1) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    out.push(raw.slice(0, 5) + '-' + raw.slice(5));
  }
  return out;
}

function hashRecovery(value) {
  return crypto.createHash('sha256').update(String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
}

module.exports = { DIGITS, PERIOD, base32, fromBase32, secret, code, verify, otpauthUri, recoveryCodes, hashRecovery, stepAt };
