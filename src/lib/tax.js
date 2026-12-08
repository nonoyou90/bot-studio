'use strict';
// الفاتورة الضريبية: مين البايع، وضريبة القيمة المضافة، والـQR اللي بيتحط على
// الفاتورة المبسّطة.
//
// المبلغ المخزّن في الفاتورة هو اللي العيادة بتدفعه فعلاً (شامل الضريبة)، عشان
// ما يتغيرش أي حساب قديم. الصافي والضريبة بيتفكّوا منه، مش العكس.

const qr = require('./qr');

const KEYS = ['seller_name', 'vat_number', 'seller_address', 'vat_rate'];
const DEFAULTS = { seller_name: '', vat_number: '', seller_address: '', vat_rate: '15' };

function settings(db) {
  const rows = db.prepare('SELECT key, value FROM platform_settings').all();
  const map = rows.reduce((out, row) => Object.assign(out, { [row.key]: row.value }), {});
  const rate = Number(String(map.vat_rate == null ? DEFAULTS.vat_rate : map.vat_rate).replace(',', '.'));
  return {
    sellerName: String(map.seller_name || '').trim(),
    vatNumber: String(map.vat_number || '').trim(),
    address: String(map.seller_address || '').trim(),
    vatRate: Number.isFinite(rate) && rate >= 0 && rate <= 100 ? rate : 15,
  };
}

// Blank stays blank: a VAT number nobody entered reads «ما تحدد» on the invoice
// instead of an invented one.
function save(db, input) {
  const body = input || {};
  const put = db.prepare(
    `INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  );
  for (const key of KEYS) {
    if (!(key in body)) continue;
    put.run(key, String(body[key] == null ? '' : body[key]).trim().slice(0, 240));
  }
  return settings(db);
}

// The stored amount is what the clinic pays. Splitting it needs no rounding
// surprises: the net is rounded to the halala and the VAT is the rest.
function breakdown(total, ratePercent) {
  const amount = Number(total) || 0;
  const rate = Number(ratePercent) || 0;
  if (!rate) return { total: amount, net: amount, vat: 0, rate: 0 };
  const net = Math.round((amount / (1 + rate / 100)) * 100) / 100;
  return { total: amount, net, vat: Math.round((amount - net) * 100) / 100, rate };
}

// ZATCA's simplified-invoice QR: five tagged fields, each a length-prefixed
// UTF-8 value, then base64. Tag 3 is the timestamp, 4 the total with VAT, 5 the
// VAT amount.
function tlv(fields) {
  const f = fields || {};
  const entries = [
    [1, f.sellerName || ''],
    [2, f.vatNumber || ''],
    [3, f.issuedAt || ''],
    [4, f.total == null ? '' : Number(f.total).toFixed(2)],
    [5, f.vat == null ? '' : Number(f.vat).toFixed(2)],
  ];
  const parts = [];
  for (const [tag, value] of entries) {
    const bytes = Buffer.from(String(value), 'utf8');
    parts.push(Buffer.from([tag, bytes.length]), bytes);
  }
  return Buffer.concat(parts).toString('base64');
}

// Everything the invoice page needs, in one object, so the page has no maths of
// its own to get wrong.
function document(db, invoice, business) {
  const cfg = settings(db);
  const split = breakdown(invoice.amount, cfg.vatRate);
  const issued = String(invoice.issued_at || '').slice(0, 10);
  const payload = tlv({
    sellerName: cfg.sellerName || 'Bot Studio',
    vatNumber: cfg.vatNumber,
    issuedAt: issued ? issued + 'T00:00:00Z' : '',
    total: split.total,
    vat: split.vat,
  });
  return {
    seller: cfg,
    buyer: { name: business ? business.name : '', city: business ? business.city || '' : '', phone: business ? business.phone || '' : '' },
    split,
    number: invoice.number,
    issued,
    period: invoice.period_label || '',
    status: invoice.status,
    reference: invoice.reference || '',
    payload,
    qrSvg: qr.svg(payload, { width: 128 }),
  };
}

module.exports = { KEYS, settings, save, breakdown, tlv, document };
