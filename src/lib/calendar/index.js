'use strict';
// The calendar interface.
//
// The booking code calls three verbs and knows nothing else: synced, moved,
// removed. Which provider answers, what it speaks, and how it authenticates is
// entirely behind this file, so a second provider is a new module and a line in
// the registry - no booking code changes.
//
// Two rules hold here, the same two as mail: a calendar failure never touches the
// booking, and a clinic can only ever reach its own calendar, because the row is
// looked up by (business, kind) and the provider is handed nothing else.

const integrations = require('../integrations');

const providers = {};

function register(provider) {
  if (provider && provider.id) providers[provider.id] = provider;
}

function setProvider(id, impl) {
  if (impl) providers[id] = impl;
  else delete providers[id];
}

function provider(id) {
  return providers[id] || null;
}

// Which routes exist, and whether each one needs Google's review before a real
// clinic can use it. The settings screen reads this instead of hard-coding names.
function catalogue() {
  return Object.keys(providers).map((id) => ({
    id,
    label: providers[id].label || id,
    mode: providers[id].mode || 'custom',
  }));
}

function credentials() {
  return {
    clientId: String(process.env.GOOGLE_CLIENT_ID || ''),
    clientSecret: String(process.env.GOOGLE_CLIENT_SECRET || ''),
  };
}

function configured() {
  const c = credentials();
  return !!(c.clientId && c.clientSecret);
}

const inflight = new Set();

function track(promise) {
  inflight.add(promise);
  const done = () => inflight.delete(promise);
  promise.then(done, done);
  return promise;
}

async function settled() {
  while (inflight.size) {
    await Promise.all(Array.from(inflight).map((p) => p.catch(() => {})));
  }
}

function shape(db, businessId, booking) {
  const svc = db.prepare('SELECT name, price FROM services WHERE id = ?').get(booking.service_id) || {};
  const doc = db.prepare('SELECT name FROM doctors WHERE id = ?').get(booking.doctor_id) || {};
  const business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId) || {};
  return Object.assign({}, booking, {
    service_name: svc.name || '',
    doctor_name: doc.name || '',
    price_label: svc.price ? require('../money').fmt(svc.price, business.currency, 'ar') : '',
    business,
  });
}

function setState(db, bookingId, state, error, eventId, touched) {
  try {
    if (eventId === undefined && touched === undefined) {
      db.prepare('UPDATE bookings SET calendar_state = ?, calendar_error = ? WHERE id = ?')
        .run(String(state), error == null ? null : String(error).slice(0, 300), Number(bookingId));
      return;
    }
    db.prepare(
      `UPDATE bookings
          SET calendar_state = ?, calendar_error = ?, calendar_event_id = COALESCE(?, calendar_event_id),
              calendar_synced_at = CASE WHEN ? IS NULL THEN calendar_synced_at ELSE datetime('now') END
        WHERE id = ?`
    ).run(String(state), error == null ? null : String(error).slice(0, 300),
      eventId == null ? null : String(eventId), touched ? 1 : null, Number(bookingId));
  } catch (err) {
    // The booking is already saved; a state we cannot write is not its problem.
  }
}

async function apply(db, businessId, booking, action) {
  const row = integrations.current(db, businessId, 'calendar');
  if (!row) {
    setState(db, booking.id, 'off', null);
    return { ok: false, state: 'off', error: 'not_connected' };
  }
  const impl = provider(row.provider);
  if (!impl) {
    setState(db, booking.id, 'failed', 'provider_unknown:' + row.provider);
    return { ok: false, state: 'failed', error: 'provider_unknown:' + row.provider };
  }
  setState(db, booking.id, 'pending', null);
  const business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId) || {};
  try {
    const out = await impl.apply({
      secret: row.secret || {},
      credentials: credentials(),
      booking: shape(db, businessId, booking),
      business,
      action,
    });
    // A refreshed token is written back the moment it exists, so the next call
    // does not need a user present either.
    if (out && out.secret) {
      integrations.save(db, businessId, 'calendar', row.provider, { secret: out.secret });
    }
    if (!out || !out.ok) {
      const error = (out && out.error) || 'unknown';
      setState(db, booking.id, 'failed', error);
      return { ok: false, state: 'failed', error };
    }
    if (action === 'delete') {
      setState(db, booking.id, 'off', null, null, true);
      return { ok: true, state: 'off' };
    }
    setState(db, booking.id, 'synced', null, out.event_id || null, true);
    return { ok: true, state: 'synced', event_id: out.event_id || null };
  } catch (err) {
    const error = err && err.message ? err.message : String(err);
    setState(db, booking.id, 'failed', error);
    return { ok: false, state: 'failed', error };
  }
}

// The "test calendar" button: reach the calendar itself and report what came
// back, so a clinic can prove the connection in ten seconds instead of waiting
// for a booking to fail.
async function test(db, businessId) {
  const row = integrations.current(db, businessId, 'calendar');
  if (!row) return { ok: false, error: 'not_connected' };
  const impl = provider(row.provider);
  if (!impl || !impl.probe) return { ok: false, error: 'provider_unknown:' + row.provider };
  try {
    const out = await impl.probe({ secret: row.secret || {}, credentials: credentials() });
    if (out && out.secret) integrations.save(db, businessId, 'calendar', row.provider, { secret: out.secret });
    integrations.setStatus(db, businessId, 'calendar', row.provider, out && out.ok ? 'connected' : 'error', out && out.ok ? null : out.error);
    return out || { ok: false, error: 'unknown' };
  } catch (err) {
    const error = err && err.message ? err.message : String(err);
    integrations.setStatus(db, businessId, 'calendar', row.provider, 'error', error);
    return { ok: false, error };
  }
}

// Called by the booking code, which does not wait for the answer.
function bookingCreated(db, businessId, booking) {
  return track(apply(db, businessId, booking, 'upsert'));
}

function bookingMoved(db, businessId, booking) {
  return track(apply(db, businessId, booking, 'upsert'));
}

function bookingCancelled(db, businessId, booking) {
  return track(apply(db, businessId, booking, 'delete'));
}

module.exports = {
  register, setProvider, provider, catalogue, configured, credentials, apply,
  bookingCreated, bookingMoved, bookingCancelled, settled, shape, test,
};

register(require('./google'));
register(require('./google-service'));
