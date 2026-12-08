'use strict';
const { open } = require('./db');

let db = null;

function getDb() {
  if (!db) db = open(process.env.DB_PATH);
  return db;
}

// A restore replaces the file under the app, so the handle has to be dropped
// first and reopened after. Nothing else closes it.
function close() {
  if (!db) return false;
  try { db.close(); } catch (err) { /* already closed */ }
  db = null;
  return true;
}

function reopen() {
  return getDb();
}

function filePath() {
  return process.env.DB_PATH;
}

module.exports = { getDb, close, reopen, filePath };
