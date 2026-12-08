'use strict';
// /webhook/whatsapp — Meta's side of the channel: the subscribe handshake, the
// signature check when an app secret is saved, and the inbound messages that go
// through the same brain as the web chat.

const express = require('express');
const { getDb } = require('../store');
const whatsapp = require('../lib/whatsapp');
const channels = require('../lib/channels');
const waDiag = require('../lib/wa-diag');

const security = require('../lib/security');

const router = express.Router();

// The webhook is public by design, so it is also the one endpoint an attacker
// can hammer for free. Meta bursts a retry storm after an outage, so the ceiling
// is generous: past it, the request is refused before any work is done.
const hookLimit = security.limiter({ windowMs: 60 * 1000, max: 300 });

// GET: Meta asks us to prove we own the verify token.
router.get('/', (req, res) => {
  const db = getDb();
  // Kapso's meta-kind webhook has no verify-token handshake, so a plain GET from
  // a browser or a health check must not read as a failure. Meta's handshake is
  // unchanged and still decides when the hub parameters are present.
  const mode = String((req.query && req.query['hub.mode']) || '');
  if (!mode) {
    const kapso = db.prepare("SELECT id FROM channels WHERE kind = 'whatsapp' AND provider = 'kapso' LIMIT 1").get();
    if (kapso) return res.type('text/plain').send('Bot Studio webhook is up');
  }
  const result = whatsapp.verifyChallenge(db, req.query);
  if (!result.ok) return res.status(403).type('text/plain').send(result.error);
  res.type('text/plain').send(result.challenge);
});

router.post('/', hookLimit, async (req, res) => {
  const db = getDb();
  const payload = req.body || {};
  // Either shape is accepted on this one endpoint: Meta's own payload, or a
  // Kapso v2 event (which is what their dashboard dialog registers).
  const parsed = whatsapp.parseAny(payload, req.headers);
  const first = parsed.messages[0] || null;
  const status = parsed.statuses[0] || null;
  const phoneNumberId = (first && first.phoneNumberId) || (status && status.phoneNumberId) || '';
  const row = channels.findByPhoneNumberId(db, phoneNumberId);

  // Every POST is written down here, whatever we decide about it below: a hit
  // we then reject still proves Meta is posting, and says from which number.
  let recorded = false;
  const note = (outcome) => {
    if (recorded) return;
    recorded = true;
    try {
      waDiag.recordHit(db, {
        businessId: row ? row.business_id : null,
        phoneNumberId,
        from: first ? first.from : (status ? status.to : ''),
        name: first ? first.name : '',
        messageId: first ? first.messageId : (status ? status.messageId : ''),
        body: first ? (first.text || '[' + first.type + ']') : (status ? '[' + status.status + ']' : ''),
        raw: JSON.stringify(payload),
        outcome,
      });
    } catch (err) {
      console.log('[webhook] could not record the hit: ' + err.message);
    }
  };

  if (!first && !status) {
    // Meta's own "test" ping: nothing to handle, but it must answer 200 or Meta
    // marks the callback unhealthy.
    note('empty');
    return res.json({ received: true, messages: 0, handled: 0 });
  }

  if (!row) {
    // No clinic owns this number: nothing to do, and nothing to verify against.
    note('unknown_number');
    return res.status(404).json({ error: 'unknown_phone_number_id' });
  }
  const provider = String(row.provider || 'meta');
  const verifyOn = row.verify_signature == null ? 1 : Number(row.verify_signature);
  const secret = row.appSecret || (provider === 'meta' ? (process.env.WHATSAPP_APP_SECRET || '') : '');
  const raw = req.rawBody || '';
  // The header on the request decides how it is checked, not the provider: a
  // meta-kind webhook on a Kapso channel arrives with X-Webhook-Signature (hex,
  // no prefix) while a payload straight from Meta carries X-Hub-Signature-256
  // (sha256= prefix). Both are HMAC-SHA256 over the exact body, with the secret
  // saved in this channel.
  const hubSignature = req.get('x-hub-signature-256') || '';
  const kapsoSignature = req.get('x-webhook-signature') || '';

  if (!verifyOn) {
    // Off on purpose, for a sandbox that does not sign. Said on every POST so it
    // cannot be forgotten in production.
    channels.logEvent(db, row.business_id, 'whatsapp', 'التحقق من التوقيع متوقف لهذي القناة — لا تتركه كذا في الإنتاج');
  } else if (secret && hubSignature) {
    // Meta's own header, sha256= prefixed.
    if (!whatsapp.verifySignature(secret, raw, hubSignature)) {
      note('bad_signature');
      channels.logEvent(db, row.business_id, 'whatsapp', 'توقيع ويب هوك مرفوض — ما نستلم الرسالة');
      return res.status(403).json({ error: 'invalid_signature' });
    }
  } else if (secret && kapsoSignature) {
    // Kapso's header, hex with no prefix, whatever shape the body carries.
    if (!whatsapp.verifyKapsoSignature(secret, raw, kapsoSignature)) {
      note('bad_signature');
      channels.logEvent(db, row.business_id, 'whatsapp', 'توقيع Kapso مرفوض — ما نستلم الرسالة');
      return res.status(403).json({ error: 'invalid_signature' });
    }
  } else if (secret) {
    // Verification is on and a secret is saved, but the POST carried neither
    // header, so there is nothing to check it against.
    note('bad_signature');
    channels.logEvent(db, row.business_id, 'whatsapp', 'ويب هوك بدون توقيع في الهيدر — ما نستلم الرسالة');
    return res.status(403).json({ error: 'missing_signature' });
  } else {
    channels.logEvent(db, row.business_id, 'whatsapp', 'ويب هوك بدون secret محفوظ — التحقق من التوقيع متوقف');
  }

  note('received');
  const result = await whatsapp.handleInbound(db, payload, {
    headers: req.headers,
    idempotencyKey: req.get('x-idempotency-key') || '',
  });
  res.json({ received: true, shape: parsed.shape, messages: result.messages, handled: result.handled.length });
});

module.exports = router;
