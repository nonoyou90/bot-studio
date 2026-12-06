'use strict';
// The one place that talks to Google over HTTPS.
//
// Both Google routes - the service account a clinic shares its calendar with,
// and the per-clinic OAuth grant - end up making the same REST calls with a
// bearer token. They differ only in how they get that token, so the calls live
// here once, and tests replace request() to see exactly what went out.

const https = require('https');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

let requestImpl = null;

function setRequest(fn) {
  requestImpl = fn;
}

function httpsRequest(options) {
  return new Promise((resolve) => {
    const url = new URL(options.url);
    const payload = options.body == null ? null : String(options.body);
    const req = https.request({
      method: options.method || 'GET',
      hostname: url.hostname,
      path: url.pathname + url.search,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        payload ? { 'Content-Length': Buffer.byteLength(payload) } : {},
        options.headers || {}
      ),
      timeout: options.timeout || 12000,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err) => resolve({ status: 0, text: String(err.message || err) }));
    if (payload) req.write(payload);
    req.end();
  });
}

function request(options) {
  return (requestImpl || httpsRequest)(options);
}

function form(values) {
  return Object.keys(values).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(values[k])).join('&');
}

function eventBody(booking, business) {
  const tz = (business && business.timezone) || 'UTC';
  const wall = String(booking.start_at).replace(' ', 'T');
  const end = String(booking.end_at).replace(' ', 'T');
  return {
    summary: `${booking.service_name || 'موعد'} — ${booking.patient_name || ''}`.trim(),
    description: [
      'رقم الحجز: ' + booking.id,
      'الجوال: ' + (booking.patient_phone || ''),
      'السعر: ' + (booking.price_label || ''),
    ].join('\n'),
    start: { dateTime: wall + ':00', timeZone: tz },
    end: { dateTime: end + ':00', timeZone: tz },
    extendedProperties: { private: { botstudio_booking: String(booking.id) } },
  };
}

// One authenticated call. Returns {ok, json, status, error} and never throws.
async function call({ token, method, path, body }) {
  const res = await request({
    method,
    url: API + path,
    headers: { Authorization: 'Bearer ' + token },
    body: body ? JSON.stringify(body) : null,
  });
  if (res.status === 401) return { ok: false, status: 401, error: 'google_unauthorized' };
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, status: res.status, error: 'google_' + res.status + ': ' + String(res.text || '').slice(0, 160) };
  }
  let json = {};
  try {
    json = res.text ? JSON.parse(res.text) : {};
  } catch (err) {
    json = {};
  }
  return { ok: true, status: res.status, json };
}

module.exports = { setRequest, request, form, eventBody, call, TOKEN_URL, API };
