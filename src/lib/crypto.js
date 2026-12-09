'use strict';
// Channel secrets (WhatsApp tokens, app secrets) are stored encrypted with
// AES-256-GCM and are never shown again after saving. The key comes from the
// environment; without one we fall back to the session secret so a local demo
// still works, and we never print the value anywhere.

const crypto = require('crypto');
const secrets = require('./secrets');

// The key that encrypts channel tokens. It is deliberately NOT the session
// secret: rotating the cookie secret is routine, and it must never make every
// clinic's saved WhatsApp token unreadable. CHANNEL_KEY wins when the operator
// sets one; otherwise the key is derived from the platform's own persisted key
// file, which is created once and never changes under the app's feet.
function key() {
  const explicit = String(process.env.CHANNEL_KEY || '').trim();
  if (explicit) return crypto.createHash('sha256').update('bot-studio-channel:' + explicit).digest();
  return crypto.createHash('sha256').update('bot-studio-channel-file:' + secrets.sign('channel-key')).digest();
}

// What earlier versions used: the session secret, or a constant when there was
// none. Kept only to read rows written before the change, so a clinic that
// already pasted its token does not have to paste it again.
function legacyKey() {
  const secret = process.env.CHANNEL_KEY || process.env.SESSION_SECRET || 'bot-studio-dev-secret';
  return crypto.createHash('sha256').update('bot-studio-channel:' + secret).digest();
}

function encrypt(plain) {
  const text = String(plain == null ? '' : plain).trim();
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
}

function open(payload, withKey) {
  const text = String(payload == null ? '' : payload);
  if (!text) return null;
  const parts = text.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const body = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', withKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch (err) {
    return null;
  }
}

function decrypt(payload) {
  return open(payload, key());
}

// A row written before the key changed still opens here, so it can be re-saved
// with the current key instead of asking the clinic to paste its token again.
function decryptLegacy(payload) {
  const old = legacyKey();
  if (old.equals(key())) return null;
  return open(payload, old);
}

// For logs and screens: a hint that a secret exists, never the secret itself.
function hint(payload) {
  const value = decrypt(payload);
  if (!value) return '';
  return 'محفوظ (ينتهي بـ' + value.slice(-4) + ')';
}

module.exports = { encrypt, decrypt, decryptLegacy, hint };
