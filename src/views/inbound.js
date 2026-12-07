'use strict';
// One line, on the two pages where the question comes up: did a webhook land,
// when, and from whom. The data is webhook_hits, written before any decision
// about the POST is taken, so a rejected hit still shows here.

const { e, stamp, whenAr } = require('./layout');
const diag = require('../lib/wa-diag');

const OUTCOME = {
  received: { label: 'رسالة واردة', tone: 'ok' },
  empty: { label: 'POST فاضي (فحص من Meta)', tone: 'muted' },
  unknown_number: { label: 'POST على رقم مو مسجل', tone: 'danger' },
  bad_signature: { label: 'POST بتوقيع مرفوض', tone: 'danger' },
};

function describe(hit, timezone) {
  const kind = OUTCOME[hit.outcome] || OUTCOME.received;
  const bits = [`<span class="mono">${e(whenAr(hit.created_at, timezone))}</span>`];
  if (hit.from_handle) bits.push('من <span class="mono" dir="ltr">' + e(hit.from_handle) + '</span>');
  if (hit.sender_name) bits.push(e(hit.sender_name));
  if (hit.body) bits.push('<span class="muted">«' + e(String(hit.body).slice(0, 70)) + '»</span>');
  return { kind, text: bits.join(' · ') };
}

// businessId null (the admin view) falls back to the newest hit anywhere.
function inboundLine(db, businessId, timezone) {
  const own = businessId ? diag.lastHit(db, businessId) : null;
  const orphan = diag.lastOrphanHit(db);
  const global = businessId ? own : diag.lastHitAny(db);
  const hit = global || null;
  const shown = hit ? describe(hit, timezone) : null;

  const main = hit
    ? `<div class="inbound is-${shown.kind.tone}">
        <span class="inbound-dot"></span>
        <span class="inbound-label">آخر رسالة واردة</span>
        <span class="inbound-chip">${e(shown.kind.label)}</span>
        <span class="inbound-body">${shown.text}</span>
        <button type="button" class="inbound-x" aria-label="إغلاق" onclick="this.closest('.inbound-wrap').remove()"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`
    : `<div class="inbound is-off">
        <span class="inbound-dot"></span>
        <span class="inbound-label">آخر رسالة واردة</span>
        <span class="inbound-body">ما وصل ولا POST للويب هوك من وقت تركيب النسخة</span>
        <span class="muted tiny">لو المتوقع وصول رسائل، اضغط «فحص ميتا» تحت.</span>
        <button type="button" class="inbound-x" aria-label="إغلاق" onclick="this.closest('.inbound-wrap').remove()"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`;

  const orphanNewer = orphan && (!hit || orphan.id > hit.id);
  const warn = orphanNewer
    ? `<div class="inbound-warn">وصل POST على رقم <span class="mono" dir="ltr">${e(orphan.phone_number_id || '—')}</span>
        مو مسجل في العيادة (<span class="mono">${e(whenAr(orphan.created_at, timezone))}</span>) —
        يعني Meta بتوصل، لكن الـPhone number ID المحفوظ مختلف.</div>`
    : '';

  return `<div class="inbound-wrap">${main}${warn}</div>`;
}

module.exports = { inboundLine };
