'use strict';
// /webhook/whatsapp — Meta's side of the channel: the subscribe handshake, the
// signature check when an app secret is saved, and the inbound messages that go
// through the same brain as the web chat.

const express = require('express');
const { getDb } = require('../store');
const whatsapp = require('../lib/whatsapp');
const channels = require('../lib/channels');
const waDiag = require('../lib/wa-diag');

const router = express.Router();

// GET: Meta asks us to prove we own the verify token.
router.get('/', (req, res) => {
  const db = getDb();
  const result = whatsapp.verifyChallenge(db, req.query);
  if (!result.ok) return res.status(403).type('text/plain').send(result.error);
  res.type('text/plain').send(result.challenge);
});

router.post('/', async (req, res) => {
  const db = getDb();
  const payload = req.body || {};
  const parsed = whatsapp.parseWebhook(payload);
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
  const secret = row.appSecret || process.env.WHATSAPP_APP_SECRET || '';
  const signature = req.get('x-hub-signature-256') || '';
  const raw = req.rawBody || '';

  if (secret) {
    if (!whatsapp.verifySignature(secret, raw, signature)) {
      note('bad_signature');
      channels.logEvent(db, row.business_id, 'whatsapp', 'توقيع ويب هوك مرفوض — ما نستلم الرسالة');
      return res.status(403).json({ error: 'invalid_signature' });
    }
  } else {
    channels.logEvent(db, row.business_id, 'whatsapp', 'ويب هوك بدون app secret — التحقق من التوقيع متوقف');
  }

  note('received');
  const result = await whatsapp.handleInbound(db, payload);
  res.json({ received: true, messages: result.messages, handled: result.handled.length });
});

module.exports = router;
