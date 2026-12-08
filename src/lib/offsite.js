'use strict';
// The copy that leaves the building. A backup on the same disk as the database
// survives a mistake, not a dead server, so the nightly copy is also sent out.
//
// Two destinations, both without a dependency:
//   OFFSITE_DIR  a path that is not this machine's disk - a mounted drive, a NAS,
//                a bucket mounted as a folder.
//   OFFSITE_URL  an HTTP endpoint that accepts a PUT of the file (a pre-signed
//                URL from a cloud bucket, or a small receiver of the clinic's
//                own), with OFFSITE_TOKEN sent as the bearer token.
//
// A failed send is recorded and never throws: the local backup has already
// succeeded by then, and the platform owner sees the failure as a row.

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

function config() {
  return {
    dir: String(process.env.OFFSITE_DIR || '').trim(),
    url: String(process.env.OFFSITE_URL || '').trim(),
    token: String(process.env.OFFSITE_TOKEN || '').trim(),
  };
}

function configured() {
  const c = config();
  return Boolean(c.dir || c.url);
}

function targets() {
  const c = config();
  const out = [];
  if (c.dir) out.push({ kind: 'folder', to: c.dir });
  if (c.url) out.push({ kind: 'http', to: c.url });
  return out;
}

function record(db, row) {
  try {
    db.prepare(
      `INSERT INTO offsite_copies (kind, destination, file, bytes, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
    ).run(row.kind, String(row.to || '').slice(0, 300), path.basename(row.file), row.bytes || null, row.status, row.error || null);
  } catch (err) { /* a log that fails must not fail the backup */ }
}

function put(url, token, file, timeoutMs) {
  return new Promise((resolve) => {
    let parsed;
    try { parsed = new URL(url); } catch (err) { resolve({ ok: false, error: 'bad_url' }); return; }
    let size;
    try { size = fs.statSync(file).size; } catch (err) { resolve({ ok: false, error: 'missing_file' }); return; }
    const lib = parsed.protocol === 'https:' ? https : http;
    const headers = { 'Content-Type': 'application/octet-stream', 'Content-Length': size };
    if (token) headers.Authorization = 'Bearer ' + token;
    const req = lib.request({
      method: 'PUT', hostname: parsed.hostname, port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search, headers, timeout: timeoutMs,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({ ok: false, error: err.message || 'error' }));
    fs.createReadStream(file).on('error', (err) => { req.destroy(err); }).pipe(req);
  });
}

function copyToFolder(dir, file) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, path.basename(file));
    fs.copyFileSync(file, dest);
    return { ok: true, dest, bytes: fs.statSync(dest).size };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// Send the finished backup to every configured destination. Resolves with one
// result per destination, so a caller (or a test) can wait for the truth.
async function send(db, file) {
  const list = targets();
  if (!list.length) return [];
  const out = [];
  for (const target of list) {
    if (target.kind === 'folder') {
      const res = copyToFolder(target.to, file);
      record(db, { kind: 'folder', to: target.to, file, bytes: res.bytes, status: res.ok ? 'ok' : 'failed', error: res.error });
      out.push({ kind: 'folder', to: target.to, ok: res.ok, error: res.error });
      continue;
    }
    const res = await put(target.to, config().token, file, 15000);
    let bytes = null;
    try { bytes = fs.statSync(file).size; } catch (err) { bytes = null; }
    record(db, { kind: 'http', to: target.to, file, bytes, status: res.ok ? 'ok' : 'failed', error: res.error || (res.status ? 'HTTP ' + res.status : null) });
    out.push({ kind: 'http', to: target.to, ok: res.ok, status: res.status, error: res.error });
  }
  return out;
}

function recent(db, limit) {
  return db.prepare('SELECT * FROM offsite_copies ORDER BY id DESC LIMIT ?').all(Number(limit) || 5);
}

function lastOk(db) {
  return db.prepare("SELECT * FROM offsite_copies WHERE status = 'ok' ORDER BY id DESC LIMIT 1").get() || null;
}

function lastFailed(db) {
  return db.prepare("SELECT * FROM offsite_copies WHERE status = 'failed' ORDER BY id DESC LIMIT 1").get() || null;
}

module.exports = { config, configured, targets, send, recent, lastOk, lastFailed };
