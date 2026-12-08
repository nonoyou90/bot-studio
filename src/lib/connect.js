'use strict';
// ربط رقم واتساب من الصفر، بخطوات المنصة هي اللي بترتبها.
//
// الشاشة القديمة تفترض إن العيادة عندها توكن دائم ومعرّفات جاهزة، وتطلب منها
// تدوس أربع أزرار بالترتيب الصح على ثلاث كروت. هنا الترتيب شغلنا: بيانات مرة
// وحدة، وبعدها الخطوات بتتنفذ ورا بعض، وكل خطوة بتقول نتيجتها برد Meta نفسه —
// ما فيه خطوة بتقول «تم» قبل ما الرد يوصل.

const crypto = require('crypto');
const channels = require('./channels');
const whatsapp = require('./whatsapp');
const metaHooks = require('./meta-hooks');

const PROVIDERS = { meta: 'Meta مباشرة', kapso: 'Kapso (وسيط رسمي)' };

const STEP_TITLE = {
  account: 'بيانات الحساب',
  token: 'التوكن والرقم عند Meta',
  hook: 'الويب هوك',
  test: 'رسالة تجربة',
};

const FIELD_LABEL = {
  phone_number_id: 'Phone number ID',
  waba_id: 'WABA ID',
  access_token: 'التوكن الدائم',
};

// A blank token is allowed only when one is already saved: the page never
// shows a secret back, so the form cannot send it either.
function missing(input, before) {
  const body = input || {};
  const out = [];
  if (!String(body.phone_number_id || (before && before.phone_number_id) || '').trim()) out.push('phone_number_id');
  if (!String(body.waba_id || (before && before.waba_id) || '').trim()) out.push('waba_id');
  if (!String(body.access_token || '').trim() && !(before && before.token_enc)) out.push('access_token');
  return out;
}

function baseOf(row, req) {
  const saved = (row && row.public_base) || '';
  if (saved) return saved;
  return req ? metaHooks.detectedBase(req) : '';
}

function describe(result) {
  const out = result || {};
  const bits = [out.error || ''];
  if (out.code != null) bits.unshift('خطأ ' + out.code + (out.label ? ' (' + out.label + ')' : ''));
  if (out.http) bits.push('HTTP ' + out.http);
  return bits.filter(Boolean).join(' · ');
}

// The whole connection, in the order it has to happen. Returns one row per step
// so the screen can show where it stopped and why, and never claims a step it
// did not see answered.
async function run(db, businessId, input, options) {
  const opts = options || {};
  const body = input || {};
  const before = channels.get(db, businessId, 'whatsapp');
  const steps = [];
  const lack = missing(body, before);
  if (lack.length) {
    return {
      steps: [{ key: 'account', title: STEP_TITLE.account, state: 'fail', detail: 'ناقص: ' + lack.map((k) => FIELD_LABEL[k]).join('، ') }],
      connected: false,
      saved: false,
      missing: lack,
    };
  }

  // ١) الحفظ، والتوكن مشفّر زي أي سر تاني في المنصة. الرابط العام بيتخزن في
  //    عمود لوحده عشان يعيش بعد الريستارت، مش في الفورم بس.
  let saved = channels.save(db, businessId, 'whatsapp', body);
  if (String(body.public_base || '').trim()) saved = channels.setPublicBase(db, businessId, 'whatsapp', body.public_base);

  // ٢) التوكن والرقم: سؤال واحد لميتا بيرجع اسم الرقم وجودته.
  const check = await whatsapp.check(saved, { fetchImpl: opts.fetchImpl });
  if (!check.ok) {
    steps.push({ key: 'account', title: STEP_TITLE.account, state: 'ok', detail: 'محفوظة · ' + (saved.phone_number_id || '') });
    steps.push({
      key: 'token', title: STEP_TITLE.token, state: 'fail',
      detail: (check.error || 'ميتا ما رجعت بيانات الرقم.')
        + (check.code != null ? ' · خطأ ' + check.code : '')
        + (check.status ? ' · HTTP ' + check.status : ''),
    });
    steps.push({ key: 'hook', title: STEP_TITLE.hook, state: 'skip', detail: 'ما نكمل قبل ما التوكن يشتغل — الويب هوك بيلبس على نفس التوكن.' });
    return { steps, connected: false, saved: true };
  }
  channels.setCheck(db, businessId, 'whatsapp', check);
  steps.push({
    key: 'account', title: STEP_TITLE.account, state: 'ok',
    detail: 'محفوظة · رقم ' + (saved.phone_number_id || '') + (saved.waba_id ? ' · WABA ' + saved.waba_id : ''),
  });
  steps.push({
    key: 'token', title: STEP_TITLE.token, state: 'ok',
    detail: [check.phone, check.name, check.quality ? 'الجودة: ' + check.quality : ''].filter(Boolean).join(' · '),
  });

  // ٣) الويب هوك: التسجيل عند ميتا أو Kapso، وبعده فحص الرابط من برة — نفس
  //    الطلب اللي ميتا بتبعته، لازم يرجّع نفس الـchallenge.
  const base = baseOf(saved, opts.req);
  const callback = metaHooks.callbackOf(base);
  if (!metaHooks.isPublicHttps(callback)) {
    steps.push({
      key: 'hook', title: STEP_TITLE.hook, state: 'fail',
      detail: 'الرابط لازم HTTPS عام. المنصة دلوقتي على ' + (base ? base : 'رابط محلي') + '، فميتا ما تقدرش توصلها.',
    });
    return { steps, connected: false, saved: true };
  }
  const register = saved.provider === 'kapso'
    ? await whatsapp.registerKapsoWebhook(saved, callback, { fetchImpl: opts.fetchImpl })
    : await metaHooks.override(saved, base, { fetchImpl: opts.fetchImpl });
  metaHooks.record(db, businessId, saved.provider === 'kapso' ? 'kapso_register' : 'hook_override', register);
  const self = await metaHooks.selfCheck(base, saved.verify_token, { fetchImpl: opts.fetchImpl });
  metaHooks.record(db, businessId, 'hook_check', self);
  if (!register.ok || !self.ok) {
    steps.push({
      key: 'hook', title: STEP_TITLE.hook, state: 'fail',
      detail: (!register.ok ? 'التسجيل: ' + describe(register) : 'الفحص من برة: ' + describe(self)) + ' · ' + callback,
    });
    return { steps, connected: false, saved: true };
  }
  steps.push({ key: 'hook', title: STEP_TITLE.hook, state: 'ok', detail: 'مسجل ومفحوص من برة · ' + callback });

  // ٤) رسالة تجربة: اختيارية. لو العيادة كتبت رقم، الرسالة بتخرج فعلاً، ورد
  //    ميتا هو الحكم — وقاعدة الـ24 ساعة بتتقال صريحة لو منعتها.
  const to = String(body.test_to || '').replace(/[^\d]/g, '');
  if (!to) {
    steps.push({ key: 'test', title: STEP_TITLE.test, state: 'skip', detail: 'ما جربناش. حط رقم جوالك واضغط «اربط» تاني لو تحب تشوف رسالة فعلية.' });
    return { steps, connected: true, saved: true };
  }
  const send = await whatsapp.sendText(saved, to, 'رقم العيادة اتربط بمنصة الحجز. هذي رسالة تجربة.', { fetchImpl: opts.fetchImpl });
  metaHooks.record(db, businessId, 'test_send', {
    // A send Meta accepted has no status of its own in our wrapper: 200 is the
    // fact that it left, and the screen reads that row back to say «رسالة خرجت».
    ok: send.ok, http: send.ok ? 200 : (send.status || 0), code: send.code, label: send.codeText || '', error: send.error, recipient: to,
  });
  if (!send.ok) {
    steps.push({
      key: 'test', title: STEP_TITLE.test, state: 'fail',
      detail: (send.error || 'الرسالة ما خرجتش.') + (send.code != null ? ' · خطأ ' + send.code + (send.codeText ? ' (' + send.codeText + ')' : '') : ''),
    });
    return { steps, connected: true, saved: true };
  }
  channels.markWorking(db, (channels.get(db, businessId, 'whatsapp') || {}).id);
  steps.push({ key: 'test', title: STEP_TITLE.test, state: 'ok', detail: 'وصلت ميتا وقبلتها · ' + (send.messageId || '') + ' · ' + send.to });
  return { steps, connected: true, saved: true };
}

// What the screen shows before anybody presses anything: the same four steps,
// read off the saved row and the last recorded answer, never off hope.
function state(db, businessId) {
  const row = channels.get(db, businessId, 'whatsapp');
  const hookReg = metaHooks.last(db, businessId, row && row.provider === 'kapso' ? 'kapso_register' : 'hook_override');
  const hookCheck = metaHooks.last(db, businessId, 'hook_check');
  const test = metaHooks.last(db, businessId, 'test_send');
  const saved = Boolean(row && row.phone_number_id && row.waba_id && row.hasToken);
  const verified = Boolean(row && row.checked_at && row.status === 'connected');
  const hooked = Boolean(hookReg && hookReg.http_status >= 200 && hookReg.http_status < 300
    && hookCheck && hookCheck.http_status >= 200 && hookCheck.http_status < 300);
  const tested = Boolean(test && test.http_status >= 200 && test.http_status < 300);
  return {
    row,
    steps: [
      { key: 'account', title: STEP_TITLE.account, state: saved ? 'ok' : 'todo', detail: saved ? 'محفوظة' : 'ما فيه بيانات محفوظة بعد' },
      { key: 'token', title: STEP_TITLE.token, state: verified ? 'ok' : 'todo', detail: verified ? [row.display_phone, row.display_name].filter(Boolean).join(' · ') : 'ما تحققنا من الرقم' },
      { key: 'hook', title: STEP_TITLE.hook, state: hooked ? 'ok' : 'todo', detail: hooked ? 'مسجل ومفحوص' : (hookReg || hookCheck ? 'آخر محاولة ما نجحت' : 'ما سجلناه') },
      { key: 'test', title: STEP_TITLE.test, state: tested ? 'ok' : 'todo', detail: tested ? 'رسالة خرجت فعلاً' : 'ما جربنا' },
    ],
    connected: saved && verified && hooked,
  };
}

// A verify token is a shared string, not a password: the platform can make one
// so the clinic is not asked to invent it.
function freshVerifyToken() {
  return 'bs-' + crypto.randomBytes(6).toString('hex');
}

// Embedded Signup: the platform's own Meta app, so the clinic logs in with
// Facebook, picks its business and number, and never sees a token. Needs the
// app id, the signup configuration id, and the app secret — all the platform
// owner's, set once in the environment.
function embedded() {
  const appId = String(process.env.META_APP_ID || '').trim();
  const configId = String(process.env.META_ES_CONFIG_ID || '').trim();
  const appSecret = String(process.env.META_APP_SECRET || '').trim();
  return { ready: Boolean(appId && configId && appSecret), appId, configId };
}

// The browser gets a code from the Facebook dialog; only the server can turn it
// into a token, with the app secret it never sends to the browser.
async function exchangeCode(code, options) {
  const opts = options || {};
  const cfg = embedded();
  if (!cfg.ready) return { ok: false, error: 'إعداد تطبيق ميتا مش موجود على المنصة (META_APP_ID و META_ES_CONFIG_ID و META_APP_SECRET).', reason: 'not_configured' };
  const clean = String(code || '').trim();
  if (!clean) return { ok: false, error: 'ما وصل كود من فيسبوك.', reason: 'no_code' };
  const url = whatsapp.GRAPH + '/oauth/access_token?client_id=' + encodeURIComponent(cfg.appId)
    + '&client_secret=' + encodeURIComponent(String(process.env.META_APP_SECRET || '').trim())
    + '&code=' + encodeURIComponent(clean);
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, error: 'ما فيه اتصال شبكة في هذي البيئة.' };
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET' });
  } catch (err) {
    return { ok: false, error: 'تعذر الوصول لميتا: ' + err.message };
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  const token = data && data.access_token;
  if (!res.ok || !token) {
    const err = (data && data.error) || {};
    return { ok: false, http: res.status, code: err.code == null ? null : Number(err.code), error: err.message || 'ميتا ما رجعت توكن.' };
  }
  return { ok: true, token, expiresIn: data.expires_in || null };
}

module.exports = { PROVIDERS, STEP_TITLE, run, state, missing, baseOf, freshVerifyToken, embedded, exchangeCode };
