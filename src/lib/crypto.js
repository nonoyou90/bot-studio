'use strict';
// Channel secrets (WhatsApp tokens, app secrets) are stored encrypted with
// AES-256-GCM and are never shown again after saving. The key comes from the
// environment; without one we fall back to the session secret so a local demo
// still works, and we never print the value anywhere.

const crypto = require('crypto');

function key() {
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

function decrypt(payload) {
  const text = String(payload == null ? '' : payload);
  if (!text) return null;
  const parts = text.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const body = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch (err) {
    return null;
  }
}

// For logs and screens: a hint that a secret exists, never the secret itself.
function hint(payload) {
  const value = decrypt(payload);
  if (!value) return '';
  return 'محفوظ (ينتهي بـ' + value.slice(-4) + ')';
}

module.exports = { encrypt, decrypt, hint };
