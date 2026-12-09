'use strict';
// Where a signed-in person's session lives.
//
// express-session's default store keeps sessions in the process's memory: a
// restart signs everyone out mid-shift, a second instance cannot see the first
// one's sessions, and nothing ever expires them, so memory grows for as long as
// the process lives. This store keeps them in the same SQLite file as the rest
// of the clinic's data, with an expiry stamp on each row.
//
// A session row is a login, so it holds no patient data by itself; what it holds
// is who is signed in and what they last looked at. It still expires, and expired
// rows are deleted rather than left to be found later.

const session = require('express-session');

const DEFAULT_TTL_MS = 1000 * 60 * 60 * 12;

function parse(value) {
  try {
    return JSON.parse(value);
  } catch (err) {
    return null;
  }
}

class SqliteStore extends session.Store {
  constructor(db, options) {
    super();
    this.db = db;
    this.ttlMs = Number((options && options.ttlMs) || DEFAULT_TTL_MS);
    this.writes = 0;
    this.db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      data TEXT NOT NULL
    )`).run();
    this.db.prepare('CREATE INDEX IF NOT EXISTS ix_sessions_expires ON sessions(expires_at)').run();
  }

  expiryOf(sess) {
    const cookie = sess && sess.cookie;
    if (cookie && cookie.expires) {
      const at = new Date(cookie.expires).getTime();
      if (Number.isFinite(at)) return at;
    }
    return Date.now() + this.ttlMs;
  }

  get(sid, cb) {
    let row;
    try {
      row = this.db.prepare('SELECT data, expires_at FROM sessions WHERE sid = ?').get(String(sid));
    } catch (err) {
      return cb(err);
    }
    if (!row) return cb(null, null);
    if (Number(row.expires_at) <= Date.now()) {
      // An expired session is not a session: delete it and answer as if it never
      // existed, so a stale row cannot be read back by a later request.
      try { this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(String(sid)); } catch (err) { /* read path */ }
      return cb(null, null);
    }
    return cb(null, parse(row.data));
  }

  set(sid, sess, cb) {
    try {
      this.db.prepare('INSERT INTO sessions (sid, expires_at, data) VALUES (?, ?, ?) ' +
        'ON CONFLICT(sid) DO UPDATE SET expires_at = excluded.expires_at, data = excluded.data')
        .run(String(sid), this.expiryOf(sess), JSON.stringify(sess));
    } catch (err) {
      return cb && cb(err);
    }
    this.sweep();
    return cb && cb(null);
  }

  touch(sid, sess, cb) {
    try {
      this.db.prepare('UPDATE sessions SET expires_at = ? WHERE sid = ?')
        .run(this.expiryOf(sess), String(sid));
    } catch (err) {
      return cb && cb(err);
    }
    return cb && cb(null);
  }

  destroy(sid, cb) {
    try {
      this.db.prepare('DELETE FROM sessions WHERE sid = ?').run(String(sid));
    } catch (err) {
      return cb && cb(err);
    }
    return cb && cb(null);
  }

  // One write in a hundred clears the expired rows. Sweeping on every write
  // would put a delete in front of every request that touches a session, and the
  // read path already refuses an expired row.
  sweep() {
    this.writes += 1;
    if (this.writes % 100 !== 0) return 0;
    try {
      return this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now()).changes;
    } catch (err) {
      return 0;
    }
  }

  length(cb) {
    try {
      const row = this.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').get(Date.now());
      return cb(null, Number(row && row.n) || 0);
    } catch (err) {
      return cb(err);
    }
  }

  clear(cb) {
    try {
      this.db.prepare('DELETE FROM sessions').run();
      return cb && cb(null);
    } catch (err) {
      return cb && cb(err);
    }
  }

  all(cb) {
    try {
      const rows = this.db.prepare('SELECT data FROM sessions WHERE expires_at > ?').all(Date.now());
      return cb(null, rows.map((r) => parse(r.data)).filter(Boolean));
    } catch (err) {
      return cb(err);
    }
  }
}

module.exports = { SqliteStore, DEFAULT_TTL_MS };
