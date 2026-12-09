'use strict';
// The nightly copy of the database leaves the building: it goes to a folder or a
// remote endpoint, and it is a full copy of every patient the clinic has. On disk
// it must be unreadable to anyone who finds it.
//
// The key is one value from the environment, BACKUP_KEY, and it lives nowhere
// else: not in the repo, not in a log line, not in a file name, not in the
// database. No key means no backup — a copy that quietly falls back to plaintext
// is worse than a copy that refuses to run, because nobody finds out.

const crypto = require('crypto');
const fs = require('fs');

const MAGIC = Buffer.from('BSBK1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;
// A fixed salt is enough here: the key is a long random secret, not a password,
// and the salt only has to keep two deployments from deriving the same key.
const SALT = Buffer.from('bot-studio-backup-v1', 'utf8');

function secret() {
  return String(process.env.BACKUP_KEY || '').trim();
}

function available() {
  return secret().length > 0;
}

function key() {
  const value = secret();
  if (!value) {
    const err = new Error('no_backup_key');
    err.code = 'NO_BACKUP_KEY';
    throw err;
  }
  return crypto.scryptSync(value, SALT, 32);
}

// The file on disk is: magic | iv | tag | ciphertext. Nothing in the header says
// what the key is; it says only which format this is, so an older copy can still
// be read after the format changes.
function encryptFile(plainPath, outPath) {
  const keyBytes = key();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes, iv);
  const plain = fs.readFileSync(plainPath);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(outPath, Buffer.concat([MAGIC, iv, tag, body]), { mode: 0o600 });
  return { bytes: fs.statSync(outPath).size };
}

function isEncrypted(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(MAGIC.length);
    const read = fs.readSync(fd, head, 0, MAGIC.length, 0);
    fs.closeSync(fd);
    return read === MAGIC.length && head.equals(MAGIC);
  } catch (err) {
    return false;
  }
}

// A wrong key and a damaged file look the same to GCM, and both are fatal: this
// throws and writes nothing, so a half-restored database cannot happen.
function decryptToFile(encPath, outPath) {
  const keyBytes = key();
  const all = fs.readFileSync(encPath);
  if (all.length < MAGIC.length + IV_BYTES + TAG_BYTES || !all.slice(0, MAGIC.length).equals(MAGIC)) {
    const err = new Error('not_a_backup_file');
    err.code = 'NOT_A_BACKUP';
    throw err;
  }
  const iv = all.slice(MAGIC.length, MAGIC.length + IV_BYTES);
  const tag = all.slice(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
  const body = all.slice(MAGIC.length + IV_BYTES + TAG_BYTES);
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes, iv);
  decipher.setAuthTag(tag);
  let plain;
  try {
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch (err) {
    const wrong = new Error('wrong_backup_key');
    wrong.code = 'WRONG_KEY';
    throw wrong;
  }
  // Written to a temporary name and renamed, so a crash mid-write leaves no file
  // that looks like a database.
  const temp = outPath + '.part';
  fs.writeFileSync(temp, plain, { mode: 0o600 });
  fs.renameSync(temp, outPath);
  return { bytes: plain.length };
}

module.exports = { available, encryptFile, decryptToFile, isEncrypted, MAGIC };
