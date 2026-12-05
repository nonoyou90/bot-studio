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

/* ---------------- is Meta posting at all ---------------- */

// Every POST to the webhook lands here first, before any decision about it, so
// the question "did Meta send anything" always has a timestamp and a sender.
function recordHit(db, hit) {
  const h = hit || {};
  const info = db.prepare(
    'INSERT INTO webhook_hits (business_id, kind, outcome, phone_number_id, from_handle, sender_name, message_id, body, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    h.businessId == null ? null : h.businessId, h.kind || 'whatsapp', h.outcome || 'received',
    h.phoneNumberId ? String(h.phoneNumberId).slice(0, 40) : null,
    h.from ? String(h.from).slice(0, 40) : null,
    h.name ? String(h.name).slice(0, 80) : null,
    h.messageId ? String(h.messageId).slice(0, 80) : null,
    h.body ? String(h.body).slice(0, 300) : null,
    h.raw ? String(h.raw).slice(0, 4000) : null
  );
  return info.lastInsertRowid;
}

// The clinic's own last hit, or the latest hit for a number no clinic owns.
function lastHit(db, businessId) {
  return db.prepare('SELECT * FROM webhook_hits WHERE business_id = ? ORDER BY id DESC LIMIT 1').get(businessId) || null;
}

function lastOrphanHit(db) {
  return db.prepare('SELECT * FROM webhook_hits WHERE business_id IS NULL ORDER BY id DESC LIMIT 1').get() || null;
}

function lastHitAny(db) {
  return db.prepare('SELECT * FROM webhook_hits ORDER BY id DESC LIMIT 1').get() || null;
}

function hits(db, businessId, limit) {
  return db.prepare('SELECT * FROM webhook_hits WHERE business_id = ? ORDER BY id DESC LIMIT ?')
    .all(businessId, Math.min(50, Number(limit) || 5));
}

/* ---------------- the Meta side of the connection ---------------- */

const STEP_LABEL = {
  subscribed: 'الاشتراك في حساب واتساب',
  subscribe: 'تسجيل التطبيق في الحساب',
  phone_numbers: 'أرقام الحساب',
  phone: 'بيانات الرقم',
};

// The four calls that answer "why is Meta not posting": is this app subscribed
// to the account, and does the saved number id belong to it. One ASCII console
// line per step, the raw answer kept for the screen.
// Meta can echo the token back inside an error body. Whatever comes back is
// scrubbed before it is stored or shown, so a screenshot can never carry a key.
function scrub(value, secret) {
  if (value == null) return value;
  if (!secret) return value;
  const text = JSON.stringify(value);
  if (!text || !text.includes(secret)) return value;
  try {
    return JSON.parse(text.split(secret).join('••••'));
  } catch (err) {
    return null;
  }
}

function appIds(list) {
  return (Array.isArray(list) ? list : []).map((entry) => {
    const inner = (entry && entry.whatsapp_business_api_data) || {};
    return String(inner.id || (entry && entry.id) || '');
  }).filter(Boolean);
}

function appOf(list, id) {
  if (!id) return null;
  const entry = (Array.isArray(list) ? list : []).find((item) => {
    const inner = (item && item.whatsapp_business_api_data) || {};
    return String(inner.id || (item && item.id) || '') === String(id);
  });
  if (!entry) return null;
  const inner = entry.whatsapp_business_api_data || {};
  return { id: String(id), name: String(inner.name || entry.name || '') };
}

async function metaCheck(row, options) {
  const opts = options || {};
  const fetchImpl = opts.fetchImpl;
  const secret = (row && row.token) || '';
  const steps = [];
  const step = (key, method, path, res, extra) => {
    const data = scrub((res && res.data) || null, secret);
    const entry = Object.assign({
      key, label: STEP_LABEL[key] || key, method, path,
      http: (res && res.status) || 0, ok: Boolean(res && res.ok), data, error: errorInfo(data),
      note: (res && res.error) || '',
    }, extra || {});
    steps.push(entry);
    console.log('[meta-check] ' + key + ' ' + method + ' ' + path + ' -> HTTP ' + entry.http
      + (extra && extra.log ? ' ' + extra.log : ''));
    return entry;
  };

  if (!row || !row.token) return { ok: false, steps, note: 'ما فيه توكن وصول محفوظ.' };
  if (!row.waba_id) return { ok: false, steps, note: 'ما فيه WABA ID محفوظ.' };
  const waba = String(row.waba_id);
  const pid = String(row.phone_number_id || '');

  // A failed call stops the chain: the same token would fail the next one too,
  // and one clear error beats four that all say the same thing.
  const stop = (key, res) => ({
    ok: false, steps, stopped: key, subscribed: null, wasSubscribed: false, how: 'stopped',
    appId: '', hisApp: null, apps: [], refreshed: [], before: [], after: [],
    phones: [], phone: {}, inList: false,
    note: (res && res.error) || 'الفحص وقف عند خطوة ' + (STEP_LABEL[key] || key),
  });

  // Who owns this token. Not a step and never shown raw: it only tells us which
  // entry in the list is his app. Meta answers this for some token types only,
  // so a refusal is normal and the check carries on without it.
  let appId = '';
  const who = await whatsapp.graph('/debug_token?input_token=' + encodeURIComponent(row.token), { token: row.token, fetchImpl });
  const whoData = (who.data && who.data.data) || {};
  if (who.ok && whoData.app_id) appId = String(whoData.app_id);
  console.log('[meta-check] app-id -> ' + (appId || 'unresolved'));

  const first = await whatsapp.graph('/' + encodeURIComponent(waba) + '/subscribed_apps', { token: row.token, fetchImpl });
  const apps = first.data && Array.isArray(first.data.data) ? first.data.data : [];
  const before = appIds(apps);
  const wasSubscribed = appId ? before.includes(appId) : false;
  step('subscribed', 'GET', '/' + waba + '/subscribed_apps', first, {
    log: 'apps=' + apps.length + ' app_in_list=' + (appId ? wasSubscribed : 'unknown'),
  });
  if (!first.ok) return stop('subscribed', first);

  let subscribe = null;
  let refreshed = apps;
  let after = before;
  let subscribed = wasSubscribed;
  let how = wasSubscribed ? 'already' : '';

  // Subscribe whenever his app is missing, which is the normal case: Meta's 1P
  // app is always there, so the list is never empty.
  if (!wasSubscribed) {
    const post = await whatsapp.graph('/' + encodeURIComponent(waba) + '/subscribed_apps', {
      method: 'POST', token: row.token, fetchImpl, body: {},
    });
    if (!post.ok) {
      step('subscribe', 'POST', '/' + waba + '/subscribed_apps', post, { log: 'success=false' });
      return stop('subscribe', post);
    }
    // Read the list again: the refreshed list is the proof, and when Meta would
    // not name the app, the entry that just appeared is his.
    const again = await whatsapp.graph('/' + encodeURIComponent(waba) + '/subscribed_apps', { token: row.token, fetchImpl });
    refreshed = again.data && Array.isArray(again.data.data) ? again.data.data : apps;
    after = appIds(refreshed);
    const added = after.filter((id) => !before.includes(id));
    if (!appId && added.length === 1) appId = added[0];
    if (appId) {
      subscribed = after.includes(appId);
      how = subscribed ? 'subscribed' : 'unknown';
    } else {
      subscribed = added.length ? true : null;
      how = added.length ? 'subscribed' : 'unknown';
    }
    subscribe = step('subscribe', 'POST', '/' + waba + '/subscribed_apps', post, {
      data2: scrub(again.data || null, secret),
      log: 'success=' + Boolean(post.data && post.data.success) + ' apps_after=' + after.length + ' added=' + added.length,
    });
  }

  const phones = await whatsapp.graph('/' + encodeURIComponent(waba) + '/phone_numbers', { token: row.token, fetchImpl });
  const list = phones.data && Array.isArray(phones.data.data) ? phones.data.data : [];
  step('phone_numbers', 'GET', '/' + waba + '/phone_numbers', phones, { log: 'count=' + list.length });
  if (!phones.ok) return stop('phone_numbers', phones);

  const detail = pid
    ? await whatsapp.graph('/' + encodeURIComponent(pid) + '?fields=display_phone_number,verified_name,quality_rating,platform_type,status', { token: row.token, fetchImpl })
    : { ok: false, status: 0, error: 'ما فيه Phone number ID محفوظ.' };
  const phone = detail.data || {};
  step('phone', 'GET', '/' + (pid || '—') + '?fields=…', detail, {
    log: 'status=' + (phone.status || '-') + ' quality=' + (phone.quality_rating || '-') + ' has_name=' + Boolean(phone.verified_name),
  });

  return {
    ok: steps.every((entry) => entry.ok),
    steps, subscribe, appId, how,
    hisApp: appOf(refreshed, appId),
    subscribed, wasSubscribed, apps, refreshed, before, after,
    phones: list, phone,
    inList: list.some((entry) => String(entry.id) === pid),
  };
}

function recordMeta(db, businessId, result) {
  const bad = result.steps.find((entry) => !entry.ok);
  const info = bad ? errorInfo(bad.data) : null;
  const who = result.hisApp ? result.hisApp.name + ' (' + result.hisApp.id + ')' : (result.appId || 'بدون معرّف');
  const detail = bad
    ? 'فحص ميتا: وقف عند «' + (STEP_LABEL[bad.key] || bad.key) + '» — HTTP ' + bad.http
      + (info && info.code ? ' (خطأ ' + info.code + ')' : '')
    : result.how === 'already'
      ? 'فحص ميتا: تطبيقك مشترك أصلًا — ' + who
      : result.how === 'subscribed'
        ? 'فحص ميتا: التطبيق كان مو مشترك، سجّلناه وصار في القائمة — ' + who
        : 'فحص ميتا: التسجيل رجع نجاح والقائمة ما تغيرت — ' + who;
  const raw = JSON.stringify({
    steps: result.steps.map((entry) => ({
      key: entry.key, method: entry.method, path: entry.path, http: entry.http, ok: entry.ok,
      data: entry.data, data2: entry.data2,
    })),
    appId: result.appId, hisApp: result.hisApp, how: result.how,
    subscribed: result.subscribed, wasSubscribed: result.wasSubscribed,
    before: result.before, after: result.after,
  }).slice(0, 8000);
  db.prepare(
    'INSERT INTO channel_events (business_id, kind, detail, action, http_status, error_code, error_message, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(businessId, 'whatsapp', detail.slice(0, 500), 'meta_check', bad ? bad.http : 200,
    info && info.code ? info.code : null,
    bad ? String(bad.note || (info && info.message) || '').slice(0, 400) : null, raw);
  return detail;
}

function lastMeta(db, businessId) {
  return db.prepare("SELECT * FROM channel_events WHERE business_id = ? AND action = 'meta_check' ORDER BY id DESC LIMIT 1")
    .get(businessId) || null;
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
  CODE_LABEL, ACTION_LABEL, STEP_LABEL, codeLabel, errorInfo,
  probe, sendTest, statusOf, record, last, history, parseRaw,
  metaCheck, recordMeta, lastMeta, scrub,
  recordHit, lastHit, lastHitAny, lastOrphanHit, hits,
};
