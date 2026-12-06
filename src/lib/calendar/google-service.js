'use strict';
// Google Calendar through a service account: the pilot route.
//
// A service account needs no consent screen, no app review and no user cap. The
// clinic shares the calendar it wants bookings on with one address, and we keep
// that calendar id per clinic. The token is a signed JWT that the account mints
// for itself, so there is no user to be present and nothing that expires after
// seven days.

const crypto = require('crypto');
const http = require('./google-http');

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function pem(value) {
  return String(value || '').replace(/\\n/g, '\n');
}

// The assertion Google accepts in place of a user: who is asking, for what, and
// a signature only the holder of the key could have made.
function assertion(secret, nowSeconds) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: secret.client_email,
    scope: SCOPE,
    aud: http.TOKEN_URL,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }));
  const input = header + '.' + claims;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(input);
  const signature = signer.sign(pem(secret.private_key), 'base64url');
  return input + '.' + signature;
}

async function ensureToken(secret) {
  const s = secret || {};
  if (s.access_token && Number(s.expires_at || 0) - 60000 > Date.now()) {
    return { ok: true, secret: s, token: s.access_token };
  }
  if (!s.client_email || !s.private_key) return { ok: false, error: 'service_account_missing_key' };
  let jwt;
  try {
    jwt = assertion(s, Math.floor(Date.now() / 1000));
  } catch (err) {
    return { ok: false, error: 'service_account_key_unreadable: ' + String(err.message || err).slice(0, 120) };
  }
  const res = await http.request({
    method: 'POST',
    url: http.TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: http.form({ grant_type: GRANT, assertion: jwt }),
  });
  if (res.status !== 200) {
    return { ok: false, error: 'google_token_' + res.status + ': ' + String(res.text || '').slice(0, 160) };
  }
  let json = {};
  try {
    json = JSON.parse(res.text);
  } catch (err) {
    return { ok: false, error: 'google_token_unreadable' };
  }
  const next = Object.assign({}, s, {
    access_token: json.access_token || null,
    expires_at: Date.now() + Number(json.expires_in || 0) * 1000,
  });
  return { ok: true, secret: next, token: next.access_token };
}

async function apply({ secret, booking, business, action }) {
  const token = await ensureToken(secret);
  if (!token.ok) return token;
  const calendarId = encodeURIComponent((secret && secret.calendar_id) || 'primary');
  if (action === 'delete') {
    if (!booking.calendar_event_id) return { ok: true, secret: token.secret, skipped: true };
    const out = await http.call({
      token: token.token,
      method: 'DELETE',
      path: `/calendars/${calendarId}/events/${encodeURIComponent(booking.calendar_event_id)}`,
    });
    if (!out.ok && out.status === 404) return { ok: true, secret: token.secret, skipped: true };
    return { ok: out.ok, secret: token.secret, error: out.error };
  }
  const body = http.eventBody(booking, business);
  if (booking.calendar_event_id) {
    const patched = await http.call({
      token: token.token,
      method: 'PATCH',
      path: `/calendars/${calendarId}/events/${encodeURIComponent(booking.calendar_event_id)}`,
      body,
    });
    if (patched.ok) return { ok: true, secret: token.secret, event_id: booking.calendar_event_id };
    if (patched.status !== 404) return { ok: false, secret: token.secret, error: patched.error };
  }
  const created = await http.call({ token: token.token, method: 'POST', path: `/calendars/${calendarId}/events`, body });
  if (!created.ok) return { ok: false, secret: token.secret, error: created.error };
  return { ok: true, secret: token.secret, event_id: created.json && created.json.id ? created.json.id : null };
}

async function probe({ secret }) {
  const token = await ensureToken(secret);
  if (!token.ok) return token;
  const calendarId = encodeURIComponent((secret && secret.calendar_id) || 'primary');
  const out = await http.call({ token: token.token, method: 'GET', path: `/calendars/${calendarId}` });
  if (!out.ok) return { ok: false, error: out.error, secret: token.secret };
  return { ok: true, secret: token.secret, account: out.json && out.json.summary ? out.json.summary : null };
}

module.exports = {
  id: 'google-service',
  label: 'Google Calendar (service account)',
  mode: 'service',
  scope: SCOPE,
  setRequest: http.setRequest,
  assertion, ensureToken, apply, probe,
};
