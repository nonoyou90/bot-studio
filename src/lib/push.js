'use strict';
// Web Push: real notifications on the device, not only inside the tab.
//
// Two things have to be right for a browser to show one:
//   1. VAPID — the app proves it is the app. The key pair is minted on first
//      boot and kept in the clinic's own database, never in the repo.
//   2. The payload — RFC 8291 encrypts it to the device's own keys, so the
//      push service only ever sees ciphertext.
// Both are built on node's crypto, so the project stays dependency-free.

const crypto = require('crypto');

const SUBJECT = process.env.VAPID_SUBJECT || 'mailto:notifications@botstudio.local';
const b64u = (buf) => Buffer.from(buf).toString('base64url');

// The VAPID pair, created once and then read back forever.
function keys(db) {
  const row = db.prepare("SELECT value FROM app_keys WHERE name = 'vapid'").get();
  if (row) {
    try {
      const parsed = JSON.parse(row.value);
      if (parsed && parsed.publicKey && parsed.privateKey) return parsed;
    } catch (err) { /* a broken row is replaced below */ }
  }
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' });
  const point = spki.subarray(spki.length - 65);
  const out = {
    publicKey: b64u(point),
    privateKey: String(pair.privateKey.export({ type: 'pkcs8', format: 'pem' })),
    created: new Date().toISOString(),
  };
  db.prepare("INSERT OR REPLACE INTO app_keys (name, value) VALUES ('vapid', ?)").run(JSON.stringify(out));
  return out;
}

function publicKey(db) {
  return keys(db).publicKey;
}

// The signed token that names this app to the push service.
function vapidToken(endpoint, keyPair, nowMs) {
  const now = Number(nowMs) || Date.now();
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: SUBJECT,
  }));
  const data = header + '.' + payload;
  const signature = crypto.sign('sha256', Buffer.from(data), {
    key: keyPair.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return data + '.' + b64u(signature);
}

// RFC 8291 in one function: ECDH with the device, HKDF for the key and nonce,
// then AES-128-GCM over the payload with the last-record marker.
function encrypt(payload, p256dh, auth) {
  const uaPublic = Buffer.from(String(p256dh), 'base64url');
  const authSecret = Buffer.from(String(auth), 'base64url');
  if (uaPublic.length !== 65) throw new Error('bad_p256dh');

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);

  const prkKey = crypto.createHmac('sha256', authSecret).update(shared).digest();
  // HKDF-Expand: the info block is followed by the block counter, here 0x01.
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = crypto.createHmac('sha256', prkKey).update(info).digest();

  const salt = crypto.randomBytes(16);
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const cek = crypto.createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])]))
    .digest().subarray(0, 16);
  const nonce = crypto.createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])]))
    .digest().subarray(0, 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);
  const body = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

// The other side of the same spec, used by the tests to prove the device can
// read what we send.
function decrypt(body, uaPrivate, p256dh, auth) {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const shared = uaPrivate.computeSecret(asPublic);
  const prkKey = crypto.createHmac('sha256', Buffer.from(auth, 'base64url')).update(shared).digest();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(p256dh, 'base64url'), asPublic, Buffer.from([1])]);
  const ikm = crypto.createHmac('sha256', prkKey).update(info).digest();
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const cek = crypto.createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])]))
    .digest().subarray(0, 16);
  const nonce = crypto.createHmac('sha256', prk)
    .update(Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])]))
    .digest().subarray(0, 12);
  const tag = data.subarray(data.length - 16);
  const ciphertext = data.subarray(0, data.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // The record ends with the 0x02 marker, then zero padding up to the record size.
  let end = plain.length - 1;
  while (end > 0 && plain[end] === 0) end -= 1;
  if (plain[end] !== 2) throw new Error('bad_record');
  return plain.subarray(0, end).toString('utf8');
}

/* ---------------- devices ---------------- */

function save(db, businessId, staffId, subscription, ua) {
  const sub = subscription || {};
  const endpoint = String(sub.endpoint || '').trim();
  const p256dh = String((sub.keys && sub.keys.p256dh) || '').trim();
  const auth = String((sub.keys && sub.keys.auth) || '').trim();
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) return { ok: false, error: 'bad_subscription' };
  db.prepare(
    `INSERT INTO push_subscriptions (business_id, staff_id, endpoint, p256dh, auth, ua, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(endpoint) DO UPDATE SET business_id = excluded.business_id, staff_id = excluded.staff_id,
       p256dh = excluded.p256dh, auth = excluded.auth, ua = excluded.ua, failures = 0, last_seen_at = datetime('now')`
  ).run(businessId, staffId == null ? null : Number(staffId), endpoint, p256dh, auth, String(ua || '').slice(0, 200) || null);
  return { ok: true, endpoint };
}

function remove(db, endpoint) {
  const info = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(String(endpoint || ''));
  return { ok: true, removed: info.changes };
}

// Everyone who should hear about this clinic's event: the named staff member's
// devices, or every device in the clinic when nobody specific owns it.
function devices(db, businessId, staffId) {
  if (staffId) {
    const own = db.prepare('SELECT * FROM push_subscriptions WHERE business_id = ? AND staff_id = ?').all(businessId, Number(staffId));
    if (own.length) return own;
  }
  return db.prepare('SELECT * FROM push_subscriptions WHERE business_id = ?').all(businessId);
}

async function sendOne(db, sub, payload, keyPair) {
  const body = encrypt(JSON.stringify(payload), sub.p256dh, sub.auth);
  const token = vapidToken(sub.endpoint, keyPair);
  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'vapid t=' + token + ', k=' + keyPair.publicKey,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: '86400',
        Urgency: payload.urgency || 'normal',
      },
      body,
    });
    if (res.status === 404 || res.status === 410) {
      db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(sub.endpoint);
      return { ok: false, status: res.status, error: 'gone' };
    }
    if (!res.ok) {
      db.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = ?').run(sub.endpoint);
      const text = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: String(text || res.statusText || 'push_failed').slice(0, 120) };
    }
    db.prepare("UPDATE push_subscriptions SET last_seen_at = datetime('now'), failures = 0 WHERE endpoint = ?").run(sub.endpoint);
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: String(err && err.message || 'push_failed').slice(0, 120) };
  }
}

async function send(db, businessId, staffId, payload, options) {
  const opts = options || {};
  const list = opts.subscriptions || devices(db, businessId, staffId);
  if (!list.length) return { ok: false, reason: 'no_devices', sent: 0, failed: 0 };
  const keyPair = keys(db);
  const results = [];
  for (const sub of list) {
    results.push(Object.assign({ endpoint: sub.endpoint }, await sendOne(db, sub, payload, keyPair)));
  }
  const sent = results.filter((r) => r.ok).length;
  return { ok: sent > 0, sent, failed: results.length - sent, results };
}

module.exports = {
  keys, publicKey, vapidToken, encrypt, decrypt,
  save, remove, devices, send,
};
