'use strict';
// One line, on the two pages where the question comes up: did a webhook land,
// when, and from whom. The data is webhook_hits, written before any decision
// about the POST is taken, so a rejected hit still shows here.

const { e, stamp, whenAr } = require('./layout');
const i18n = require('../lib/i18n');
const diag = require('../lib/wa-diag');

const OUTCOME = {
  received: { label: 'رسالة واردة', en: 'Incoming message', tone: 'ok' },
  empty: { label: 'فحص من ميتا', en: 'Check from Meta', tone: 'muted' },
  unknown_number: { label: 'رقم مش مسجّل عندنا', en: 'Unknown number', tone: 'danger' },
  bad_signature: { label: 'توقيع مرفوض', en: 'Signature rejected', tone: 'danger' },
};

function describe(hit, timezone, lang) {
  const kind = OUTCOME[hit.outcome] || OUTCOME.received;
  const en = lang === 'en';
  const when = en ? i18n.whenEn(hit.created_at, timezone) : whenAr(hit.created_at, timezone);
  const bits = [`<span class="mono">${e(when)}</span>`];
  if (hit.from_handle) bits.push((en ? 'from ' : 'من ') + '<span class="mono" dir="ltr">' + e(hit.from_handle) + '</span>');
  if (hit.sender_name) bits.push(e(hit.sender_name));
  if (hit.body) bits.push('<span class="muted">«' + e(String(hit.body).slice(0, 70)) + '»</span>');
  return { kind, text: bits.join(' · ') };
}

// businessId null (the admin view) falls back to the newest hit anywhere.
function inboundLine(db, businessId, timezone, lang) {
  const en = lang === 'en';
  const own = businessId ? diag.lastHit(db, businessId) : null;
  const orphan = diag.lastOrphanHit(db);
  const global = businessId ? own : diag.lastHitAny(db);
  const hit = global || null;
  const shown = hit ? describe(hit, timezone, lang) : null;

  const main = hit
    ? `<div class="inbound is-${shown.kind.tone}">
        <span class="inbound-dot"></span>
        <span class="inbound-label">${en ? 'Last message in' : 'آخر رسالة وصلت'}</span>
        <span class="inbound-chip">${e(en ? shown.kind.en : shown.kind.label)}</span>
        <span class="inbound-body">${shown.text}</span>
        <button type="button" class="inbound-x" aria-label="إغلاق" onclick="this.closest('.inbound-wrap').remove()"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`
    : `<div class="inbound is-off">
        <span class="inbound-dot"></span>
        <span class="inbound-label">${en ? 'Last message in' : 'آخر رسالة وصلت'}</span>
        <span class="inbound-body">${en ? 'No message has reached the clinic number yet.' : 'ما وصلت أي رسالة على رقم العيادة للحين.'}</span>
        <span class="muted tiny">${en ? 'If messages should be arriving, press "Check Meta" below.' : 'لو المفروض توصل رسائل، اضغط «افحص ميتا» تحت.'}</span>
        <button type="button" class="inbound-x" aria-label="إغلاق" onclick="this.closest('.inbound-wrap').remove()"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      </div>`;

  const orphanNewer = orphan && (!hit || orphan.id > hit.id);
  const orphanWhen = en ? i18n.whenEn(orphan ? orphan.created_at : '', timezone) : whenAr(orphan ? orphan.created_at : '', timezone);
  const warn = orphanNewer
    ? `<div class="inbound-warn">${en ? 'A message reached the number' : 'وصلت رسالة لرقم'} <span class="mono" dir="ltr">${e(orphan.phone_number_id || '—')}</span>
        ${en ? 'which is not one of ours' : 'مش مسجّل عندنا'} (<span class="mono">${e(orphanWhen)}</span>) —
        ${en ? 'messages are arriving, but the number saved in the settings is a different one.' : 'يعني الرسائل بتوصل، بس الرقم المحفوظ في الإعدادات مختلف.'}</div>`
    : '';

  return `<div class="inbound-wrap">${main}${warn}</div>`;
}

module.exports = { inboundLine };
