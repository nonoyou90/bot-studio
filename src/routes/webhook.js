'use strict';
// /webhook/whatsapp — Meta's side of the channel: the subscribe handshake, the
// signature check when an app secret is saved, and the inbound messages that go
// through the same brain as the web chat.

const express = require('express');
const { getDb } = require('../store');
const whatsapp = require('../lib/whatsapp');
const channels = require('../lib/channels');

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
  const phoneNumberId = (parsed.messages[0] && parsed.messages[0].phoneNumberId)
    || (parsed.statuses[0] && parsed.statuses[0].phoneNumberId)
    || '';
  const row = channels.findByPhoneNumberId(db, phoneNumberId);
  if (!row) {
    // No clinic owns this number: nothing to do, and nothing to verify against.
    return res.status(404).json({ error: 'unknown_phone_number_id' });
  }
  const secret = row.appSecret || process.env.WHATSAPP_APP_SECRET || '';
  const signature = req.get('x-hub-signature-256') || '';
  const raw = req.rawBody || '';

  if (secret) {
    if (!whatsapp.verifySignature(secret, raw, signature)) {
      channels.logEvent(db, row.business_id, 'whatsapp', 'توقيع ويب هوك مرفوض — ما نستلم الرسالة');
      return res.status(403).json({ error: 'invalid_signature' });
    }
  } else {
    channels.logEvent(db, row.business_id, 'whatsapp', 'ويب هوك بدون app secret — التحقق من التوقيع متوقف');
  }

  const result = await whatsapp.handleInbound(db, payload);
  res.json({ received: true, messages: result.messages, handled: result.handled.length });
});

module.exports = router;
