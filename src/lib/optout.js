'use strict';
// Marketing opt-out, in one place so the inbound channels and the campaign
// sender agree on what "stop" means.

const STOP_WORDS = ['إلغاء', 'الغاء', 'توقف', 'وقف الرسائل', 'الغاء الاشتراك', 'إلغاء الاشتراك', 'لا ترسل', 'مو مهتم'];

function digits(value) {
  return String(value || '').replace(/[^\d]/g, '');
}

// One key per phone, whatever shape it arrived in: +966550000061, 00966550000061
// and 0550000061 all end up the same, so an opt-out from WhatsApp covers the
// customer we already have.
const COUNTRY = ['966', '971', '965', '974', '973', '968', '20'];
function key(value) {
  let d = digits(value);
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  for (const code of COUNTRY) {
    if (d.startsWith(code) && d.length > code.length + 6) {
      d = d.slice(code.length);
      break;
    }
  }
  d = d.replace(/^0+/, '');
  return d.length > 9 ? d.slice(-9) : d;
}

function isStopMessage(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return STOP_WORDS.some((word) => clean === word || clean.includes(word));
}

function isOptedOut(db, businessId, phone) {
  const k = key(phone);
  if (!k) return false;
  return Boolean(db.prepare('SELECT 1 AS ok FROM opt_outs WHERE business_id = ? AND phone = ?').get(businessId, k));
}

function optOut(db, businessId, phone, reason) {
  const k = key(phone);
  if (!k) return false;
  db.prepare('INSERT OR IGNORE INTO opt_outs (business_id, phone, reason) VALUES (?, ?, ?)')
    .run(businessId, k, String(reason || '').slice(0, 200) || null);
  return true;
}

function optIn(db, businessId, phone) {
  const k = key(phone);
  if (!k) return false;
  db.prepare('DELETE FROM opt_outs WHERE business_id = ? AND phone = ?').run(businessId, k);
  return true;
}

function optOuts(db, businessId) {
  return db.prepare('SELECT * FROM opt_outs WHERE business_id = ? ORDER BY id DESC').all(businessId);
}

module.exports = { STOP_WORDS, digits, key, isStopMessage, isOptedOut, optOut, optIn, optOuts };
