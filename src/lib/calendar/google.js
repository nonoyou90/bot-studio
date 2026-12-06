'use strict';
// Google Calendar through a per-clinic OAuth grant: the sanctioned route, ready
// and gated on Google's review rather than on our code.
//
// No SDK, no dependency. The OAuth endpoints and the REST calls are here; the
// HTTP layer is shared with the service-account route in google-http.js, and
// tests replace it, so every request shape is proven without a Google account.

const http = require('./google-http');

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events openid email';

function authorizeUrl({ clientId, redirectUri, state }) {
  const params = http.form({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: state || '',
  });
  return AUTH_URL + '?' + params;
}

async function tokenRequest(values) {
  const res = await http.request({
    method: 'POST',
    url: http.TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: http.form(values),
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
  return {
    ok: true,
    access_token: json.access_token || null,
    refresh_token: json.refresh_token || null,
    expires_in: Number(json.expires_in || 0),
    scope: json.scope || '',
  };
}

function exchangeCode({ clientId, clientSecret, redirectUri, code }) {
  return tokenRequest({
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    code,
  });
}

function refresh({ clientId, clientSecret, refreshToken }) {
  return tokenRequest({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
}

async function revoke(token) {
  const res = await http.request({ method: 'POST', url: REVOKE_URL + '?token=' + encodeURIComponent(token) });
  return { ok: res.status === 200 || res.status === 400, status: res.status };
}

// The access token is short-lived and nobody is sitting in front of the screen
// when a reminder fires, so it is refreshed here, before the call that needs it.
async function ensureToken(secret, credentials) {
  const s = secret || {};
  if (s.access_token && Number(s.expires_at || 0) - 60000 > Date.now()) {
    return { ok: true, secret: s, token: s.access_token };
  }
  if (!s.refresh_token) return { ok: false, error: 'google_no_refresh_token' };
  const out = await refresh({
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    refreshToken: s.refresh_token,
  });
  if (!out.ok) return out;
  const next = Object.assign({}, s, {
    access_token: out.access_token,
    expires_at: Date.now() + out.expires_in * 1000,
  });
  return { ok: true, secret: next, token: next.access_token };
}

async function apply({ secret, credentials, booking, business, action }) {
  const token = await ensureToken(secret, credentials);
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

async function probe({ secret, credentials }) {
  const token = await ensureToken(secret, credentials);
  if (!token.ok) return token;
  const calendarId = encodeURIComponent((secret && secret.calendar_id) || 'primary');
  const out = await http.call({ token: token.token, method: 'GET', path: `/calendars/${calendarId}` });
  if (!out.ok) return { ok: false, error: out.error, secret: token.secret };
  return { ok: true, secret: token.secret, account: out.json && out.json.summary ? out.json.summary : null };
}

module.exports = {
  id: 'google',
  label: 'Google Calendar (OAuth)',
  mode: 'oauth',
  scope: SCOPE,
  setRequest: http.setRequest,
  authorizeUrl, exchangeCode, refresh, revoke, ensureToken, apply, probe,
};
