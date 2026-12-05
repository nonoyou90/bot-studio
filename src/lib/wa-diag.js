'use strict';
// The three questions a clinic actually asks about WhatsApp, answered with what
// Meta sent back instead of a friendly guess: can we talk to the number, did a
// message leave, and did it arrive. Every answer keeps the raw JSON.

const whatsapp = require('./whatsapp');
const channels = require('./channels');

const CODE_LABEL = {
  190: 'التوكن منتهي أو مو صحيح — اعمل توكن دائم جديد',
  131030: 'الرقم هذا مو مضاف في قائمة المستقبلين التجريبيين في Meta',
  131042: 'ما فيه طريقة دفع مربوطة بحساب واتساب — أضف كرت في Meta',
  131026: 'الرسالة ما وصلت: الرقم مو على واتساب أو ما يقبل رسائل',
  131047: 'ما مضى 24 ساعة على آخر رسالة من العميل — لازم قالب معتمد',
  131056: 'عدد الرسائل لنفس الرقم كثير — انتظر شوي',
  132000: 'عدد المتغيرات في القالب ما يطابق القالب',
  132001: 'القالب مو موجود أو مو معتمد',
  100: 'معرّف غير صحيح (Phone number ID أو WABA ID)',
  368: 'الحساب موقوف مؤقتًا بسبب سياسة Meta',
};

function codeLabel(code) {
  return CODE_LABEL[Number(code)] || '';
}

// Meta's error object, flattened and with nothing dropped.
function errorInfo(data) {
  const err = (data && data.error) || null;
  if (!err) return null;
  return {
    code: err.code == null ? null : Number(err.code),
    subcode: err.error_subcode == null ? null : Number(err.error_subcode),
    type: err.type || '',
    message: err.message || '',
    userMessage: err.error_user_msg || '',
    userTitle: err.error_user_title || '',
    trace: err.fbtrace_id || '',
    label: codeLabel(err.code),
  };
}

function needsRow(row) {
  if (!row) return 'ما فيه إعدادات واتساب محفوظة.';
  if (!row.phone_number_id) return 'ما فيه Phone number ID محفوظ.';
  if (!row.token) return 'ما فيه توكن وصول محفوظ.';
  return null;
}

function pack(action, res, extra) {
  return Object.assign({
    action,
    ok: Boolean(res && res.ok),
    http: (res && res.status) || 0,
    data: (res && res.data) || null,
    error: errorInfo(res && res.data),
    note: (res && res.error) || '',
  }, extra || {});
}

// 1) Who is this number, and can the token talk to it.
async function probe(row, options) {
  const missing = needsRow(row);
  if (missing) return { action: 'probe', ok: false, http: 0, data: null, error: null, note: missing };
  const res = await whatsapp.graph(
    '/' + encodeURIComponent(row.phone_number_id) + '?fields=display_phone_number,verified_name,quality_rating,status,code_verification_status,platform_type',
    { token: row.token, fetchImpl: options && options.fetchImpl }
  );
  const data = res.data || {};
  return pack('probe', res, {
    phone: data.display_phone_number || '',
    name: data.verified_name || '',
    quality: data.quality_rating || '',
    status: data.status || '',
  });
}

// 2) One plain text message to a number he types. A plain text only works
// inside the 24 hour window; outside it Meta answers 131047 and we show that.
async function sendTest(row, to, text, options) {
  const missing = needsRow(row);
  if (missing) return { action: 'test_send', ok: false, http: 0, data: null, error: null, note: missing };
  const number = String(to || '').replace(/[^\d]/g, '');
  if (!number) return { action: 'test_send', ok: false, http: 0, data: null, error: null, note: 'اكتب رقم المستقبل مع رمز الدولة.' };
  const res = await whatsapp.graph('/' + encodeURIComponent(row.phone_number_id) + '/messages', {
    method: 'POST',
    token: row.token,
    fetchImpl: options && options.fetchImpl,
    body: {
      messaging_product: 'whatsapp',
      to: number,
      type: 'text',
      text: { body: String(text || 'رسالة تجريبية من منصة العيادة').slice(0, 1000), preview_url: false },
    },
  });
  const list = (res.data && res.data.messages) || [];
  return pack('test_send', res, { to: number, messageId: (list[0] && list[0].id) || null });
}

// 3) What happened to a message: accepted by Meta is not the same as delivered.
async function statusOf(row, messageId, options) {
  const missing = needsRow(row);
  if (missing) return { action: 'status', ok: false, http: 0, data: null, error: null, note: missing };
  const id = String(messageId || '').trim();
  if (!id) return { action: 'status', ok: false, http: 0, data: null, error: null, note: 'اكتب معرّف الرسالة (يبدأ بـ wamid.).' };
  const res = await whatsapp.graph('/' + encodeURIComponent(id) + '?fields=status,errors,to,recipient_id', {
    token: row.token,
    fetchImpl: options && options.fetchImpl,
  });
  const data = res.data || {};
  const errors = Array.isArray(data.errors) ? data.errors : [];
  return pack('status', res, {
    messageId: id,
    deliveryStatus: data.status || '',
    deliveryErrors: errors.map((entry) => ({
      code: entry.code == null ? null : Number(entry.code),
      message: entry.message || entry.title || '',
      label: codeLabel(entry.code),
    })),
  });
}

/* ---------------- the record ---------------- */

const ACTION_LABEL = { probe: 'فحص الاتصال', test_send: 'رسالة تجريبية', status: 'حالة رسالة' };

// The code and the message go to the record; the token never does.
function record(db, businessId, result) {
  const error = result.error || null;
  const detail = [
    ACTION_LABEL[result.action] || result.action,
    'HTTP ' + (result.http || '—'),
    error ? 'خطأ ' + error.code + (error.label ? ' (' + error.label + ')' : '') : (result.ok ? 'نجح' : (result.note || 'بدون نتيجة')),
    error && error.userMessage ? error.userMessage : (error && error.message) || '',
  ].filter(Boolean).join(' · ');
  const raw = JSON.stringify(result.data == null ? null : result.data).slice(0, 4000);
  db.prepare(
    'INSERT INTO channel_events (business_id, kind, detail, action, http_status, error_code, error_message, message_id, raw, recipient) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    businessId, 'whatsapp', detail.slice(0, 500), result.action || null, result.http || null,
    error ? error.code : null,
    error ? String(error.userMessage || error.message || '').slice(0, 400) : null,
    result.messageId || null, raw, result.to || null
  );
  return detail;
}

function last(db, businessId, action) {
  return db.prepare('SELECT * FROM channel_events WHERE business_id = ? AND action = ? ORDER BY id DESC LIMIT 1')
    .get(businessId, action) || null;
}

function history(db, businessId, limit) {
  return db.prepare("SELECT * FROM channel_events WHERE business_id = ? AND action IS NOT NULL ORDER BY id DESC LIMIT ?")
    .all(businessId, Math.min(30, Number(limit) || 6));
}

function parseRaw(row) {
  if (!row || !row.raw) return null;
  try {
    return JSON.parse(row.raw);
  } catch (err) {
    return null;
  }
}

module.exports = {
  CODE_LABEL, ACTION_LABEL, codeLabel, errorInfo,
  probe, sendTest, statusOf, record, last, history, parseRaw,
};
