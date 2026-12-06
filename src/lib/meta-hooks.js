'use strict';
// The callback URL treadmill. A cloudflare quick tunnel gets a new hostname on
// every restart, and Meta keeps posting to the dead one, so the operator has to
// edit the Meta dashboard by hand after every restart and a beginner gets lost
// there. The platform can hand Meta its own URL instead.
//
// The mechanism is NOT the app-level /{app-id}/subscriptions edge: Meta's own
// reference for that edge says "Webhooks for WhatsApp is not supported. WhatsApp
// webhooks must be configured using the App Dashboard." The supported way is the
// WABA's subscribed_apps edge with an override:
//   POST /{waba-id}/subscribed_apps
//   { "override_callback_uri": "<https callback>", "verify_token": "<token>" }
// and Meta then verifies the endpoint itself with a GET carrying hub.challenge.
// Its answers are the codes 100, 200, 2200 (subscription validation failed),
// 2201 (invalid hub.challenge), 190 (bad token) and 80008 (rate limited).

const whatsapp = require('./whatsapp');
const channels = require('./channels');

const CODE_LABEL = {
  100: 'معرّف أو معامل غير صحيح',
  190: 'التوكن منتهي أو غير صحيح',
  200: 'التوكن ما عنده صلاحية whatsapp_business_management',
  2200: 'Meta جرّبت الرابط وما تحقق — لازم يرجع hub.challenge بجواب 200',
  2201: 'الرابط رجّع hub.challenge غلط',
  80008: 'طلبات كثيرة على حساب واتساب — انتظر شوي وجرّب',
};

function labelOf(code) {
  return CODE_LABEL[Number(code)] || '';
}

// Meta only accepts a public HTTPS endpoint. A localhost URL, a LAN address or
// plain http would be registered and then fail verification, so they never leave
// the platform.
function isPublicHttps(url) {
  let parsed;
  try {
    parsed = new URL(String(url || '').trim());
  } catch (err) {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host === '::1' || host === '127.0.0.1') return false;
  if (host.endsWith('.local') || host.endsWith('.localhost')) return false;
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
  if (/^169\.254\./.test(host)) return false;
  return true;
}

function trimBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

function callbackOf(base) {
  const clean = trimBase(base);
  return clean ? clean + '/webhook/whatsapp' : '';
}

// The public address as the browser sees it. A tunnel ends TLS in front of the
// process, so the forwarded headers are the truth when they are there.
function detectedBase(req) {
  if (!req) return '';
  const header = (name) => String((req.get ? req.get(name) : '') || '').split(',')[0].trim();
  const proto = header('x-forwarded-proto') || String(req.protocol || '');
  const host = header('x-forwarded-host') || header('host');
  if (!host) return '';
  return trimBase((proto || 'http') + '://' + host);
}

function describe(result) {
  if (!result) return '';
  if (result.ok) return 'Meta قبلت الرابط: ' + result.callback;
  const bits = [];
  if (result.http) bits.push('HTTP ' + result.http);
  if (result.code != null) bits.push('خطأ ' + result.code + (result.subcode != null ? ' / ' + result.subcode : ''));
  if (result.error) bits.push(String(result.error));
  return bits.join(' · ') || 'ما رجع رد من Meta';
}

// Hand Meta our callback URL for this WABA.
async function override(row, base, options) {
  const opts = options || {};
  const callback = callbackOf(base);
  // The registration belongs to Meta's own app configuration. A Cloud-API host
  // like Kapso takes the webhook in its own dashboard, so this never runs there.
  if (row && row.provider && row.provider !== 'meta') {
    return { ok: false, error: 'هذي القناة مو على ميتا مباشرة — سجّل الرابط في لوحة المزوّد.', callback, reason: 'not_meta' };
  }
  if (!channels.hasCredentials(row)) {
    return { ok: false, error: 'ما فيه توكن أو Phone number ID محفوظ.', callback, reason: 'no_credentials' };
  }
  if (!row.waba_id) return { ok: false, error: 'ما فيه WABA ID محفوظ.', callback, reason: 'no_waba' };
  if (!row.verify_token) return { ok: false, error: 'ما فيه Verify token محفوظ.', callback, reason: 'no_verify_token' };
  if (!isPublicHttps(callback)) {
    return { ok: false, error: 'الرابط لازم يكون HTTPS عام، وlocalhost وhttp ما ينفعون مع ميتا.', callback, reason: 'not_public_https' };
  }
  const res = await whatsapp.graph('/' + encodeURIComponent(row.waba_id) + '/subscribed_apps', {
    method: 'POST',
    token: row.token,
    fetchImpl: opts.fetchImpl,
    body: { override_callback_uri: callback, verify_token: row.verify_token },
  });
  return {
    ok: Boolean(res.ok),
    http: res.status || 0,
    callback,
    data: res.data || null,
    error: res.ok ? '' : res.error,
    code: res.code == null ? null : res.code,
    subcode: res.subcode == null ? null : res.subcode,
    label: res.ok ? '' : labelOf(res.code),
  };
}

// What Meta does when it verifies an endpoint: GET the callback with the hub
// parameters and require the challenge back. Running it from the server proves
// the public URL actually reaches this process, which is the failure a dead
// tunnel produces.
async function selfCheck(base, verifyToken, options) {
  const opts = options || {};
  const callback = callbackOf(base);
  if (!isPublicHttps(callback)) {
    return { ok: false, callback, error: 'الرابط لازم يكون HTTPS عام.', reason: 'not_public_https' };
  }
  if (!verifyToken) return { ok: false, callback, error: 'ما فيه Verify token محفوظ.', reason: 'no_verify_token' };
  const challenge = 'bs' + Date.now().toString(36);
  const url = callback + '?hub.mode=subscribe&hub.verify_token=' + encodeURIComponent(verifyToken)
    + '&hub.challenge=' + encodeURIComponent(challenge);
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, callback, error: 'ما فيه اتصال شبكة في هذي البيئة.' };
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET' });
  } catch (err) {
    return { ok: false, callback, http: 0, error: 'تعذر الوصول للرابط: ' + err.message };
  }
  let body = '';
  try {
    body = String(await res.text()).trim();
  } catch (err) {
    body = '';
  }
  const echoed = body === challenge;
  return {
    ok: Boolean(res.ok) && echoed,
    callback,
    http: res.status || 0,
    echoed,
    body: body.slice(0, 200),
    error: res.ok
      ? (echoed ? '' : 'الرابط رد، بس ما رجّع نفس الـchallenge (رد: ' + body.slice(0, 80) + ')')
      : 'الرابط رد HTTP ' + res.status,
  };
}

const ACTION_LABEL = { hook_override: 'تسجيل رابط الويب هوك', hook_check: 'فحص الرابط من برة', kapso_register: 'تسجيل الويب هوك عند Kapso' };

function record(db, businessId, action, result) {
  const out = result || {};
  const detail = [
    ACTION_LABEL[action] || action,
    out.ok ? 'نجح' : 'فشل',
    out.http ? 'HTTP ' + out.http : '',
    out.code != null ? 'خطأ ' + out.code + (out.label ? ' (' + out.label + ')' : '') : '',
    out.error || '',
    out.callback || '',
  ].filter(Boolean).join(' · ');
  db.prepare(
    `INSERT INTO channel_events (business_id, kind, detail, action, http_status, error_code, error_message, raw, recipient)
     VALUES (?, 'whatsapp', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    businessId,
    detail.slice(0, 500),
    action,
    out.http || null,
    out.code == null ? null : Number(out.code),
    out.error ? String(out.error).slice(0, 400) : null,
    JSON.stringify({
      callback: out.callback || null, http: out.http || null, code: out.code == null ? null : out.code,
      data: out.data || null, echoed: out.echoed == null ? null : out.echoed, body: out.body || null,
    }).slice(0, 4000),
    out.callback || null
  );
  return detail;
}

function last(db, businessId, action) {
  return db.prepare('SELECT * FROM channel_events WHERE business_id = ? AND action = ? ORDER BY id DESC LIMIT 1')
    .get(businessId, action) || null;
}

// The channels that can be registered on boot: a saved public HTTPS base, the
// WABA, a token and a verify token. Nothing else is attempted.
function bootCandidates(db) {
  const rows = db.prepare("SELECT id, business_id, public_base FROM channels WHERE kind = 'whatsapp' AND public_base IS NOT NULL")
    .all();
  return rows
    .filter((row) => isPublicHttps(callbackOf(row.public_base)))
    .map((row) => channels.get(db, row.business_id, 'whatsapp'))
    .filter((row) => row && (row.provider || 'meta') === 'meta')
    .filter((row) => row && channels.hasCredentials(row) && row.waba_id && row.verify_token);
}

module.exports = {
  CODE_LABEL, labelOf, isPublicHttps, callbackOf, detectedBase, trimBase,
  describe, override, selfCheck, record, last, bootCandidates,
};
