'use strict';
// One home for the things that keep one clinic's data away from another's and
// keep the app from being turned against its own users: request origin checks,
// login rate limits, constant-time secret comparison, session cookie settings,
// response headers, and the list of weak settings the owner must fix before this
// is exposed to the internet.
//
// Nothing here is a feature a clinic sees; it is the floor the whole app stands
// on, so every route gets it from server.js rather than each route remembering.

const crypto = require('crypto');

// Comparing a password with === leaks its length and its matching prefix through
// timing. This compares in constant time over equal-length buffers.
function safeEqual(a, b) {
  const left = Buffer.from(String(a == null ? '' : a), 'utf8');
  const right = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (left.length !== right.length) {
    // Still spend the comparison so the early return is not the only signal.
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

// A browser sends Origin on every cross-site POST. If it names another host, the
// request did not come from a page we served: that is a CSRF attempt, whatever
// the session cookie says. A request with no Origin at all (a form post from an
// old browser, curl, a webhook) is allowed through and then has to pass the
// signature or session checks that already guard those routes.
function originAllowed(req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = String(req.get('origin') || '').trim();
  const referer = String(req.get('referer') || '').trim();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  const check = (value) => {
    if (!value) return true;
    try {
      const parsed = new URL(value);
      const target = parsed.host;
      if (!host) return true;
      return target === host;
    } catch (err) {
      return false;
    }
  };
  return check(origin) && check(referer);
}

function requireSameOrigin(req, res, next) {
  if (originAllowed(req)) return next();
  res.status(403).type('text/plain').send('cross-origin request refused');
}

// A small fixed-window limiter, per key. Enough to make a password guess cost
// real time without adding a dependency or a shared store: the app runs as one
// process next to its own SQLite file.
function limiter(options) {
  const opts = options || {};
  const windowMs = Number(opts.windowMs) || 15 * 60 * 1000;
  const max = Number(opts.max) || 10;
  const hits = new Map();
  const keyOf = opts.keyOf || ((req) => String((req.ip || (req.socket && req.socket.remoteAddress) || 'unknown')));

  const prune = () => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
  };

  const middleware = (req, res, next) => {
    if (hits.size > 5000) prune();
    const key = keyOf(req);
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const seconds = Math.max(1, Math.ceil((entry.reset - now) / 1000));
      res.set('Retry-After', String(seconds));
      return res.status(429).type('text/plain').send('too many attempts, try again in ' + seconds + 's');
    }
    return next();
  };
  middleware.reset = () => hits.clear();
  middleware.hits = hits;
  return middleware;
}

// The session cookie: not readable by scripts, not sent on cross-site requests,
// and marked secure whenever the app is actually reached over HTTPS.
function sessionCookie(req) {
  const forwarded = String((req && req.get && req.get('x-forwarded-proto')) || '').split(',')[0].trim();
  const https = forwarded === 'https' || (req && req.protocol === 'https');
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: https,
    maxAge: 1000 * 60 * 60 * 12,
  };
}

// Headers that cost nothing and close whole classes of bug: a page cannot be
// framed, content types are not sniffed, and no script from another origin can
// run. Inline scripts are still allowed because the app ships its own small
// inline theme bootstrap; escaping stays the primary XSS control.
function headers(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'same-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
}

// What is still unsafe about this installation. Said at boot, in the console,
// in English and without printing any secret value.
function weakSettings(env) {
  const e = env || process.env;
  const out = [];
  if (!e.SESSION_SECRET || e.SESSION_SECRET === 'bot-studio-dev-secret') {
    out.push('SESSION_SECRET is the development default: set a long random value in .env before real use.');
  }
  if (!e.ADMIN_PASSWORD || e.ADMIN_PASSWORD === 'admin123') {
    out.push('ADMIN_PASSWORD is the default: change it in .env before real use.');
  }
  if (!e.CHANNEL_KEY) {
    out.push('CHANNEL_KEY is not set: channel tokens are encrypted with a key derived from SESSION_SECRET. Set CHANNEL_KEY.');
  }
  if (!e.PUBLIC_BASE) {
    out.push('PUBLIC_BASE is not set: the webhook URL is read from each request instead of a fixed https address.');
  }
  return out;
}

module.exports = { safeEqual, originAllowed, requireSameOrigin, limiter, sessionCookie, headers, weakSettings };
