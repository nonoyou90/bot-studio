'use strict';
// The numbers the screens show, served as JSON for the live refresh. The page
// renders them once on the server; this endpoint hands back the same strings so
// the browser only has to swap text. One computation, one formatter.

const express = require('express');
const { getDb } = require('../store');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const metrics = require('../lib/metrics');
const reports = require('../lib/reports');
const notifications = require('../lib/notifications');

const router = express.Router();
router.use(staff.requireStaff);

const DAY = /^\d{4}-\d{2}-\d{2}$/;

router.get('/metrics', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.status(401).json({ error: 'no_clinic' });

  const fallback = reports.defaultRange(30);
  const from = DAY.test(String(req.query.from || '')) ? String(req.query.from) : fallback.from;
  const to = DAY.test(String(req.query.to || '')) ? String(req.query.to) : fallback.to;

  const model = metrics.summary(db, scope.businessId, { from, to });
  if (!model) return res.status(404).json({ error: 'no_clinic' });
  const state = metrics.now(db, scope.businessId);

  res.set('Cache-Control', 'no-store');
  res.json({
    at: new Date().toISOString(),
    from,
    to,
    display: metrics.display(model, {
      needs: String(state.needs),
      open_sessions: String(state.open_sessions),
      waiting: String(state.waiting),
      open_handoffs: String(state.open_handoffs),
    }),
  });
});

// The bell: the unread count for the header, and the feed itself when the panel
// opens. The digest and the plan-limit check ride along, at most once a minute.
const ticked = new Map();
function maybeTick(db, businessId) {
  const now = Date.now();
  if ((ticked.get(businessId) || 0) > now - 60000) return;
  ticked.set(businessId, now);
  try {
    notifications.tick(db, businessId);
  } catch (err) {
    console.error('[notifications] tick failed:', err.message);
  }
}

router.get('/notifications', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.status(401).json({ error: 'no_clinic' });
  const businessId = scope.businessId;
  maybeTick(db, businessId);
  const count = notifications.unread(db, businessId);
  res.set('Cache-Control', 'no-store');
  if (String(req.query.count) === '1') return res.json({ count, at: new Date().toISOString() });

  const shape = (row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    at: row.at_local,
    unread: !row.read_at,
    patient: row.patient_name,
    service: row.service_name,
    href: row.href ? pages.link(row.href, scope) : null,
  });
  const feed = notifications.groups(db, businessId, { limit: 40 });
  res.json({
    count,
    at: new Date().toISOString(),
    groups: {
      today: feed.today.map(shape),
      yesterday: feed.yesterday.map(shape),
      older: feed.older.map(shape),
    },
  });
});

module.exports = router;
