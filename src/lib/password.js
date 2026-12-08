'use strict';
// Clinic passwords. The same scrypt shape the platform owner's password uses, in
// its own module so the two cannot drift: a random salt per password, a 32-byte
// derived key, and a constant-time compare. Nothing here ever stores or logs the
// password itself.

const crypto = require('crypto');
const security = require('./security');

const MIN_LENGTH = 8;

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

// Why a password is not good enough yet, in the words the screen shows. Empty
// means it passes. The rules are deliberately few and stated: length, and not
// being the clinic's own number or serial, which are public.
function weak(password, context) {
  const value = String(password || '');
  const ctx = context || {};
  if (value.length < MIN_LENGTH) return 'كلمة السر قصيرة: ' + MIN_LENGTH + ' حروف على الأقل.';
  if (value.length > 200) return 'كلمة السر طويلة زيادة.';
  const digitsOnly = /^\d+$/.test(value);
  if (digitsOnly) return 'كلمة السر أرقام بس. خلّط حروف مع الأرقام.';
  const plain = [ctx.phone, ctx.serial].map((bit) => String(bit || '').replace(/\D/g, '')).filter((bit) => bit.length >= 6);
  const squeezed = value.replace(/\D/g, '');
  if (squeezed && plain.some((bit) => squeezed === bit)) return 'ما تنفعش كلمة سر تكون رقم العيادة أو رقم الدخول.';
  return '';
}

module.exports = { hash, matches, weak, MIN_LENGTH };
