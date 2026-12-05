'use strict';
const { open } = require('./db');

let db = null;

function getDb() {
  if (!db) db = open(process.env.DB_PATH);
  return db;
}

module.exports = { getDb };
