'use strict';
// /channels — where a clinic connects its real channels. WhatsApp is the live
// one: number id, WABA id, permanent token, verify token, app secret, a real
// connection check against the Graph API, and a local simulator so the whole
// path is testable without a Meta account.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, select, table, flash, stamp, whenAr, band, cols, panel, topTable } = require('../views/layout');
const i18n = require('../lib/i18n');
const staff = require('../lib/staff');
const channels = require('../lib/channels');
const whatsapp = require('../lib/whatsapp');
const diag = require('../lib/wa-diag');
const metaHooks = require('../lib/meta-hooks');
const pages = require('../lib/botpages');
const { inboundLine } = require('../views/inbound');
const { BRAND } = require('../lib/brand');

const router = express.Router();
router.use(staff.requireStaff);

// One question, asked once: is this line actually able to send? The badge, the
// WhatsApp tile and the count at the top all read this, so the same page cannot
// call one channel linked and not linked at the same time.
function isLinked(row) {
  if (!row) return false;
  if (row.kind === 'web') return true;
  return Boolean(row.sendable) && Boolean(row.connected);
}

function statusBadge(row, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  if (row.kind === 'web') return badge(T('مربوطة', 'Linked'), 'ok');
  // The two Meta social channels are written but cannot be connected without the
  // clinic's own Meta account, and the screen says exactly that instead of
  // pretending they are one click away.
  if (row.kind === 'instagram' || row.kind === 'messenger') return badge(T('محتاج ربط حساب ميتا', 'Needs a Meta account link'), 'gold');
  if (!row.live) return badge(T('قريبًا', 'Coming soon'), 'muted');
  // The badge and the WhatsApp tile above it answer one question: can this line
  // send? Reading a check result here and the credentials there is how the same
  // page came to say "Linked" and "Not linked" about the same channel.
  if (isLinked(row)) return badge(T('مربوطة', 'Linked'), 'ok');
  if (row.sendable) return badge(T('محفوظة، ما اتأكدنا', 'Saved, not confirmed'), 'gold');
  return badge(T('غير مربوطة', 'Not linked'), 'muted');
}

function whatsappCard(db, scope, row, req, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const check = row.checked_at
    ? `<p class="muted">${T('آخر فحص: ', 'Last check: ')}<span>${e(lang === 'en' ? stamp(row.checked_at) : whenAr(row.checked_at))}</span>${
      row.display_name ? ' · ' + e(row.display_name) : ''
    }${row.display_phone ? ' · <span class="mono">' + e(row.display_phone) + '</span>' : ''}${
      row.quality ? ' · ' + T('الجودة: ', 'Quality: ') + e(row.quality) : ''
    }</p>`
    : `<p class="muted">${T('ما فحصنا الاتصال بعد.', 'The connection has not been checked yet.')}</p>`;

  return card({
    title: T('واتساب أعمال (Cloud API)', 'WhatsApp Business (Cloud API)'),
    desc: T('تحط بيانات التطبيق من Meta، وتضغط «افحص الاتصال» — الفحص يروح لـMeta فعليًا ويرجع بالنتيجة.',
      'Paste the app details from Meta and press "Check the connection" — the check really goes to Meta and comes back with the result.'),
    actions: statusBadge(row, lang),
    body: `${row.tokenUnreadable ? `<div class="note warn">${T('التوكن المحفوظ ما انقرأ، فما تنرسل أي رسالة. الصق التوكن الدائم مرة ثانية من Meta في الخانة تحت واحفظ.', 'The saved token could not be read, so nothing is being sent. Paste the permanent token from Meta again in the field below and save.')}</div>` : ''}
    <form method="post" action="${e(pages.link('/channels/whatsapp', scope))}">
      <div class="form-grid">
        ${field('Phone number ID', input('phone_number_id', row.phone_number_id || '', { placeholder: '123456789012345' }))}
        ${field('WABA ID', input('waba_id', row.waba_id || '', { placeholder: '987654321098765' }))}
        ${field(T('Verify token (تختاره أنت)', 'Verify token (you choose it)'), input('verify_token', row.verify_token || '', { placeholder: 'bot-studio-verify' }))}
        ${field(T('التوكن الدائم', 'Permanent token'), input('access_token', '', { type: 'password', placeholder: row.hasToken ? T('محفوظ — اتركه فاضي عشان يبقى', 'Saved — leave it empty to keep it') : 'EAAG...' }), T('ينحفظ مشفّرًا، وما ينعرض كامل.', 'Saved encrypted, and never shown in full.'))}
        ${field('App secret / Webhook secret', input('app_secret', '', { type: 'password', placeholder: row.hasSecret ? T('محفوظ — اتركه فاضي عشان يبقى', 'Saved — leave it empty to keep it') : T('لتحقق توقيع الويب هوك', 'To verify the webhook signature') }))}
        ${field(T('المزوّد', 'Provider'), select('provider', [{ value: 'meta', label: T('Meta مباشرة', 'Meta directly') }, { value: 'kapso', label: T('Kapso (وسيط رسمي)', 'Kapso (official reseller)') }], row.provider || 'meta'), T('Kapso يشغّل نفس Cloud API تحت حساب وسيط، وما يحتاج تحقق نشاط.', 'Kapso runs the same Cloud API under a reseller account, and needs no business verification.'))}
        ${field(T('عنوان الـAPI', 'API base URL'), `<input class="input input-ltr" dir="ltr" name="api_base" value="${e(row.api_base || '')}" placeholder="${e(row.provider === 'kapso' ? 'https://api.kapso.ai/meta/whatsapp/v24.0' : 'https://graph.facebook.com/v21.0')}">`, T('اتركه فاضي عشان يستخدم العنوان الافتراضي للمزوّد.', 'Leave it empty to use the provider default.'))}
        ${field(T('طريقة المصادقة', 'Auth method'), select('auth_style', [{ value: 'bearer', label: 'Authorization: Bearer' }, { value: 'x-api-key', label: 'X-API-Key' }], row.auth_style || (row.provider === 'kapso' ? 'x-api-key' : 'bearer')), T('Meta تاخذ Bearer، وKapso تاخذ X-API-Key (وتقبل Bearer بعد).', 'Meta takes Bearer, and Kapso takes X-API-Key (it also accepts Bearer).'))}
        ${field(T('التحقق من توقيع الويب هوك', 'Webhook signature check'), select('verify_signature', [{ value: '1', label: T('مفعّل (موصى به)', 'On (recommended)') }, { value: '0', label: T('متوقف — للساندبوكس اللي ما يوقّع', 'Off — for a sandbox that does not sign') }], String(row.verify_signature == null ? 1 : row.verify_signature)), T('لو وقّفته، أي POST بينقبل بدون توقيع. ما تتركه كذا في الإنتاج.', 'If you turn it off, any POST is accepted without a signature. Do not leave it like that in production.'))}
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn" type="submit">${T('حفظ الإعدادات', 'Save the settings')}</button>
      </div>
    </form>
    <div class="btn-row" style="margin-top:10px">
      <a class="btn btn-sm" href="${e(pages.link('/channels/connect', scope))}">${T('اربط الرقم بخطوات', 'Link the number step by step')}</a>
      <form method="post" action="${e(pages.link('/channels/whatsapp/check', scope))}">
        <button class="btn btn-sm" type="submit">${T('افحص الاتصال', 'Check the connection')}</button>
      </form>
      <form method="post" action="${e(pages.link('/channels/whatsapp/simulate', scope))}">
        <button class="btn btn-sm btn-ghost" type="submit">${T('جرّب رسالة واردة (محاكي محلي)', 'Try an incoming message (local simulator)')}</button>
      </form>
      ${row.hasToken ? `<form method="post" action="${e(pages.link('/channels/whatsapp/reset', scope))}">
        <button class="btn btn-sm btn-danger" type="submit">${T('حذف البيانات', 'Delete the data')}</button></form>` : ''}
    </div>
    ${check}`,
  });
}


// Kapso takes the webhook per phone number. There is no verify-token handshake
// and no app subscription, so the platform can register its own URL with one
// press, and the manual steps stay there for the day that call fails.
function kapsoCard(db, scope, row, req, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const base = (row && row.public_base) || metaHooks.detectedBase(req);
  const callback = metaHooks.callbackOf(base);
  const pid = (row && row.phone_number_id) || '{phone_number_id}';
  const api = `curl -X POST 'https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/${pid}/webhooks' \\
  -H 'X-API-Key: <project key>' -H 'Content-Type: application/json' \\
  -d '{"whatsapp_webhook":{"kind":"meta","url":"${callback}","secret_key":"<your secret>","active":true}}'`;
  const lastReg = metaHooks.last(db, scope.businessId, 'kapso_register');
  const bad = lastReg && (lastReg.http_status < 200 || lastReg.http_status >= 300);
  const regBlock = !lastReg
    ? `<p class="muted">${T('التسجيل من هنا: ما جرّبناه بعد.', 'Registering from here has not been tried yet.')}</p>`
    : `<div class="hook-result ${bad ? 'is-danger' : 'is-ok'}">
      <div>${e(lang === 'en' ? stamp(lastReg.created_at) : whenAr(lastReg.created_at))}${lastReg.http_status ? ' · HTTP ' + e(String(lastReg.http_status)) : ''}${lastReg.error_code ? ' · ' + e(String(lastReg.error_code)) : ''}</div>
      <div>${e(lastReg.detail || '')}</div>
    </div>`;
  const ready = Boolean(row && row.hasToken && row.hasSecret && row.phone_number_id && metaHooks.isPublicHttps(callback));

  return card({
    title: T('رابط الويب هوك في Kapso', 'The webhook URL in Kapso'),
    desc: T('سجّل الرابط عند Kapso بضغطة، أو انسخه وحطه في لوحتهم بنفسك. الرابط ينحط مرة وحدة، وما يتغير مع النفق.',
      'Register the URL with Kapso in one press, or copy it into their dashboard yourself. It is set once, and does not change with the tunnel.'),
    actions: metaHooks.isPublicHttps(callback) ? badge(T('رابط عام', 'Public URL'), 'ok') : badge(T('ما فيه رابط عام', 'No public URL'), 'gold'),
    body: `<form method="post" action="${e(pages.link('/channels/whatsapp/register-kapso', scope))}">
      <div class="form-grid">
        ${field(T('الرابط العام للمنصة (HTTPS)', 'The platform public URL (HTTPS)'), `<input class="input input-ltr" dir="ltr" name="public_base" value="${e(base)}" placeholder="https://xxxx.trycloudflare.com">`, T('الرابط اللي بينبني عليه عنوان الويب هوك. لو النفق بدّل اسمه، الصق الاسم الجديد هنا واضغط التسجيل.', 'The webhook address is built on this URL. If the tunnel changes its name, paste the new one here and press register.'))}
      </div>
      <p class="muted">${T('الرابط اللي بينسجل عند Kapso: ', 'The URL that gets registered with Kapso: ')}<span class="mono" dir="ltr">${e(callback || '—')}</span></p>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn" type="submit" ${ready ? '' : 'disabled'}>${T('سجل الويب هوك عند Kapso', 'Register the webhook with Kapso')}</button>
      </div>
      ${ready ? '' : `<p class="muted tiny">${T('الزر يحتاج Phone number ID ومفتاح Kapso وsecret_key محفوظين، ورابط HTTPS عام.', 'The button needs a Phone number ID, a Kapso key and a saved secret_key, and a public HTTPS URL.')}</p>`}
      <p class="muted tiny">${T('التسجيل عند Kapso يستخدم مفتاح المشروع في هيدر ', 'Registering with Kapso always uses the project key in the ')}<span class="mono">X-API-Key</span> ${T('دايمًا، حتى لو الإرسال محفوظ على Bearer — Kapso ما تقبل Bearer على مسار إدارة الويب هوك.', 'header, even when sending is set to Bearer — Kapso does not accept Bearer on the webhook management path.')}</p>
    </form>
    ${regBlock}
    <details class="panel" style="margin-top:10px">
      <summary><span class="panel-title">${T('الطريقة اليدوية', 'The manual way')}</span><span class="panel-sum">${T('لو التسجيل من هنا فشل', 'If registering from here fails')}</span></summary>
      <div class="panel-body">
        <ol class="hook-steps">
          <li>${T('افتح Kapso ← WhatsApp ← الأرقام، واختار رقم الساندبوكس.', 'Open Kapso → WhatsApp → Numbers, and pick the sandbox number.')}</li>
          <li>${T('Edit ← Webhook destination URL، والصق الرابط اللي فوق.', 'Edit → Webhook destination URL, and paste the URL above.')}</li>
          <li>${T('اختار النوع ', 'Pick the kind ')}<span class="mono">meta</span> ${T('(نفس صيغة ميتا)، وحدّد ', '(the same shape as Meta), and set ')}<span class="mono">secret_key</span> ${T('من عندك.', 'from your side.')}</li>
          <li>${T('الصق نفس الـsecret_key في خانة «App secret / Webhook secret» فوق، وخلّي «التحقق من التوقيع» مفعّل.', 'Paste the same secret_key in the "App secret / Webhook secret" field above, and leave "Webhook signature check" on.')}</li>
          <li>${T('من WhatsApp ← Sandbox: أضف رقمك، وابعت كود التفعيل (6 حروف) من جوالك لرقم الساندبوكس. الكود ينتهي بعد 15 دقيقة.', 'From WhatsApp → Sandbox: add your number, and send the activation code (6 letters) from your phone to the sandbox number. The code expires after 15 minutes.')}</li>
        </ol>
        <p class="muted tiny">${T('لو خليت النوع ', 'If you leave the kind as ')}<span class="mono">kapso</span> ${T('بدل ', 'instead of ')}<span class="mono">meta</span> ${T('من لوحتهم، المنصة تقرا الحدث بعد: نفس الرقم والنص والحالة، بصيغة Kapso v2.', 'in their dashboard, the platform reads the event too: the same number, text and status, in Kapso v2 shape.')}</p>
        <pre class="mono hook-curl" dir="ltr">${e(api)}</pre>
      </div>
    </details>
    <p class="muted tiny">${T('الساندبوكس يرسل نصوص ورسائل تفاعلية بس، وما يرسل قوالب، ويسمح بمستلم واحد — اللي فعّلته بكود التفعيل.', 'The sandbox sends text and interactive messages only, does not send templates, and allows one recipient — the one you activated with the code.')}</p>`,
  });
}

// The callback URL treadmill: a quick tunnel changes hostname on every restart,
// and Meta keeps posting to the dead one. Meta's app-level /subscriptions edge
// does not accept WhatsApp, but the WABA's subscribed_apps edge takes an
// override_callback_uri, so the platform can hand Meta its own URL.
function hookCard(db, scope, row, req, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const detected = metaHooks.detectedBase(req);
  const saved = (row && row.public_base) || '';
  const base = saved || detected;
  const callback = metaHooks.callbackOf(base);
  const publicOk = metaHooks.isPublicHttps(callback);
  const lastRegister = metaHooks.last(db, scope.businessId, 'hook_override');
  const lastCheck = metaHooks.last(db, scope.businessId, 'hook_check');

  const resultBlock = (entry, title) => {
    if (!entry) return `<p class="muted">${e(title)}: ${T('ما جرّبنا بعد.', 'not tried yet.')}</p>`;
    const bad = entry.http_status && (entry.http_status < 200 || entry.http_status >= 300);
    return `<div class="hook-result ${bad || /فشل/.test(entry.detail || '') ? 'is-danger' : 'is-ok'}">
      <div class="mono" dir="ltr">${e(stamp(entry.created_at))}${entry.http_status ? ' · HTTP ' + e(String(entry.http_status)) : ''}${entry.error_code ? ' · ' + e(String(entry.error_code)) : ''}</div>
      <div>${e(entry.detail || '')}</div>
    </div>`;
  };

  return card({
    title: T('رابط الويب هوك', 'The webhook URL'),
    desc: T('المنصة تسجّل رابطها عند ميتا بنفسها، فما تحتاج تعدّل Meta بعد كل تشغيل. لازم الرابط يكون HTTPS عام.',
      'The platform registers its own URL with Meta, so you do not have to edit Meta after every restart. The URL has to be public HTTPS.'),
    actions: publicOk ? badge(T('رابط عام', 'Public URL'), 'ok') : badge(T('ما فيه رابط عام', 'No public URL'), 'gold'),
    body: `<form method="post" action="${e(pages.link('/channels/whatsapp/hook', scope))}">
      <div class="form-grid">
        ${field(T('الرابط العام للمنصة (HTTPS)', 'The platform public URL (HTTPS)'), `<input class="input input-ltr" dir="ltr" name="public_base" value="${e(base)}" placeholder="https://xxxx.trycloudflare.com">`, T('المنصة تقرأه من الطلب اللي وصلك. لو النفق بدّل اسمه، الصق الاسم الجديد هنا واضغط تسجيل.', 'The platform reads it from the request that reached it. If the tunnel changes its name, paste the new one here and press register.'))}
      </div>
      <p class="muted">${T('الرابط اللي بينسجل عند ميتا: ', 'The URL that gets registered with Meta: ')}<span class="mono" dir="ltr">${e(callback || '—')}</span></p>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn" type="submit" ${row && row.waba_id && row.hasToken && row.verify_token ? '' : 'disabled'}>${T('سجل رابط الويب هوك في ميتا', 'Register the webhook URL with Meta')}</button>
      </div>
    </form>
    <form method="post" action="${e(pages.link('/channels/whatsapp/hook-check', scope))}" style="margin-top:8px">
      <div class="btn-row"><button class="btn btn-sm btn-ghost" type="submit">${T('افحص الرابط من برة', 'Check the URL from outside')}</button></div>
    </form>
    ${resultBlock(lastRegister, T('آخر تسجيل', 'Last registration'))}
    ${resultBlock(lastCheck, T('آخر فحص', 'Last check'))}
    <details class="panel" style="margin-top:10px">
      <summary><span class="panel-title">${T('لو التسجيل فشل', 'If registering fails')}</span><span class="panel-sum">${T('الطريقة اليدوية', 'The manual way')}</span></summary>
      <div class="panel-body">
        <p class="muted">${T('انسخ الرابط اللي فوق وحطه في Meta → WhatsApp → Configuration → Callback URL، وفعّل حقل messages، ونفس الـVerify token اللي في البطاقة فوق.', 'Copy the URL above into Meta → WhatsApp → Configuration → Callback URL, turn on the messages field, and use the same verify token as the card above.')}</p>
        <p class="muted">${T('التسجيل التلقائي يحتاج توكن فيه صلاحية whatsapp_business_management، وإن ميتا ترجع خطأ 2200 يعني جرّبت الرابط وما تحقق.', 'Automatic registration needs a token with the whatsapp_business_management permission, and a Meta error 2200 means it tried the URL and could not verify it.')}</p>
      </div>
    </details>`,
  });
}

// The fourth diagnostic: the four calls that answer "why is Meta not posting".
// The subscribed list always carries Meta's own 1P app, so the check asks the
// token who it belongs to and subscribes whenever that app is missing.
function metaCard(db, scope, row, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const entry = diag.lastMeta(db, scope.businessId);
  const parsed = entry ? diag.parseRaw(entry) : null;
  const steps = parsed && Array.isArray(parsed.steps) ? parsed.steps : (Array.isArray(parsed) ? parsed : []);
  const meta = parsed && !Array.isArray(parsed) ? parsed : {};
  const bad = steps.find((step) => !step.ok);
  const tone = !entry ? 'muted' : bad ? 'danger' : (meta.how === 'unknown' ? 'gold' : 'ok');
  const label = !entry ? T('ما انفحص', 'Not checked')
    : bad ? 'HTTP ' + (bad.http || '—') + (bad.data && bad.data.error && bad.data.error.code ? ' · ' + bad.data.error.code : '')
      : meta.how === 'subscribed' ? T('انضم للقائمة', 'Joined the list')
        : meta.how === 'already' ? T('مشترك', 'Subscribed') : T('سجّل، بلا تغيير', 'Registered, no change');
  const verdict = badge(label, tone);

  const rawBlock = (data, caption) => (data
    ? `<details class="diag-raw"><summary>${e(caption)}</summary><pre class="raw" dir="ltr">${e(JSON.stringify(data, null, 2))}</pre></details>`
    : `<div class="muted tiny">${T('ما فيه رد محفوظ.', 'No saved response.')}</div>`);

  const stepBlock = (step) => `<div class="meta-step">
      <div class="meta-step-head"><strong>${e(i18n.html(lang, diag.STEP_LABEL[step.key] || step.key))}</strong>
        ${badge('HTTP ' + (step.http || '—'), step.ok ? 'ok' : 'danger')}
        <span class="mono" dir="ltr">${e(step.method + ' ' + step.path)}</span></div>
      ${rawBlock(step.data, T('الرد الخام من Meta', 'The raw response from Meta'))}
      ${step.data2 ? rawBlock(step.data2, T('القائمة بعد التسجيل', 'The list after registering')) : ''}
    </div>`;

  let conclusion = '';
  if (entry) {
    const his = meta.hisApp ? e(meta.hisApp.name) + ' <span class="mono" dir="ltr">' + e(meta.hisApp.id) + '</span>' : '';
    if (bad) {
      conclusion = '<div class="meta-verdict is-danger">' + T('الخطوة «', 'The step "') + e(i18n.html(lang, diag.STEP_LABEL[bad.key] || bad.key)) + T('» رجعت HTTP ', '" came back HTTP ') + e(String(bad.http || '—')) + T('. شوف الرد الخام تحتها — غالبًا التوكن أو صلاحياته.', '. Look at the raw response under it — usually the token or its permissions.') + '</div>';
    } else if (meta.how === 'subscribed') {
      conclusion = '<div class="meta-verdict is-warn">' + T('تطبيقك كان مو مشترك في حساب واتساب، وسجّلناه الآن وصار في القائمة', 'Your app was not subscribed to the WhatsApp account, and it is registered now and on the list') + (his ? ': ' + his : '') + T('. جرّب ترسل رسالة من جوالك بعد دقيقة، وشوف سطر «آخر رسالة واردة» فوق.', '. Send a message from your phone in a minute, and watch the "last incoming message" line above.') + '</div>';
    } else if (meta.how === 'already') {
      conclusion = '<div class="meta-verdict is-ok">' + T('تطبيقك مشترك في الحساب أصلًا', 'Your app is already subscribed to the account') + (his ? ': ' + his : '') + T('. المشكلة مو هنا: راجع في Meta → WhatsApp → Configuration إن حقل messages مفعّل، وإن الرابط هو نفس رابط الويب هوك اللي فوق.', '. The problem is not here: check in Meta → WhatsApp → Configuration that the messages field is on, and that the URL is the same webhook URL as above.') + '</div>';
    } else {
      conclusion = '<div class="meta-verdict is-warn">' + T('Meta قبلت التسجيل والقائمة ما تغيرت، يعني التطبيق كان مشترك أصلًا. القائمة الحالية فيها ', 'Meta accepted the registration and the list did not change, so the app was already subscribed. The current list has ') + e(String((meta.after || []).length)) + T(' تطبيق — راجع حقل messages في Configuration.', ' apps — check the messages field in Configuration.') + '</div>';
    }
  }

  return `<div class="diag-block">
    <div class="diag-head"><strong>${T('4) فحص ميتا', '4) The Meta check')}</strong>${verdict}</div>
    <div class="muted tiny">${T('أربع خطوات على حساب واتساب نفسه: هل تطبيقك مشترك؟ وإذا لا نسجّله فعليًا ونقرأ القائمة من جديد. ثم أرقام الحساب، وبيانات الرقم المحفوظ.', 'Four steps on the WhatsApp account itself: is your app subscribed? If not, it is really subscribed and the list read again. Then the account numbers, and the saved number details.')}</div>
    <form method="post" action="${e(pages.link('/channels/whatsapp/meta-check', scope))}" style="margin-top:8px">
      <button class="btn btn-sm" type="submit"${row && row.hasToken ? '' : ' disabled'}>${T('افحص ميتا', 'Check Meta')}</button>
      ${row && row.hasToken ? '' : `<span class="muted tiny">${T('لازم تحفظ التوكن أول.', 'Save the token first.')}</span>`}
    </form>
    ${entry ? `<div class="muted tiny">${e(stamp(entry.created_at))} · ${e(entry.detail || '')}</div>` : `<div class="muted tiny">${T('ما فحصناه بعد.', 'Not checked yet.')}</div>`}
    ${conclusion}
    ${steps.map(stepBlock).join('')}
  </div>`;
}

// The diagnostic card: three questions, each answered with the exact HTTP
// status and the JSON Meta sent, kept so it survives a restart.
function diagCard(db, scope, row, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const probe = diag.last(db, scope.businessId, 'probe');
  const sent = diag.last(db, scope.businessId, 'test_send');
  const status = diag.last(db, scope.businessId, 'status');
  const raw = (entry) => {
    const body = diag.parseRaw(entry);
    if (!body) return `<p class="muted tiny">${T('ما فيه رد محفوظ.', 'No saved response.')}</p>`;
    return `<pre class="raw" dir="ltr">${e(JSON.stringify(body, null, 2))}</pre>`;
  };
  const verdict = (entry) => {
    if (!entry) return badge(T('ما انفحص', 'Not checked'), 'muted');
    if (entry.http_status && entry.http_status >= 200 && entry.http_status < 300 && !entry.error_code) {
      return badge('HTTP ' + entry.http_status, 'ok');
    }
    return badge('HTTP ' + (entry.http_status || '—') + (entry.error_code ? ' · ' + entry.error_code : ''), 'danger');
  };
  const errorLine = (entry) => {
    if (!entry || !entry.error_code) return '';
    const label = diag.codeLabel(entry.error_code);
    return `<div class="diag-err">${T('خطأ', 'Error')} <span class="mono">${e(String(entry.error_code))}</span>${label ? ' — ' + e(i18n.html(lang, label)) : ''}${
      entry.error_message ? '<div class="muted tiny">' + e(entry.error_message) + '</div>' : ''}</div>`;
  };
  const block = (title, entry, extra) => `<div class="diag-block">
      <div class="diag-head"><strong>${e(title)}</strong>${verdict(entry)}</div>
      ${entry ? `<div class="muted tiny">${e(stamp(entry.created_at))}${extra ? ' · ' + extra : ''}</div>` : `<div class="muted tiny">${T('ما جرّبناه بعد.', 'Not tried yet.')}</div>`}
      ${errorLine(entry)}
      <details class="diag-raw"><summary>${T('الرد الخام من Meta', 'The raw response from Meta')}</summary>${raw(entry)}</details>
    </div>`;

  const lastId = (status && status.message_id) || (sent && sent.message_id) || '';
  const statusBody = status ? diag.parseRaw(status) : null;
  const statusText = statusBody && statusBody.status ? T('الحالة عند Meta: ', 'Status at Meta: ') + statusBody.status : '';
  const probeBody = probe ? diag.parseRaw(probe) : null;
  const facts = probeBody ? [
    probeBody.display_phone_number ? T('الرقم: ', 'Number: ') + probeBody.display_phone_number : '',
    probeBody.verified_name ? T('الاسم: ', 'Name: ') + probeBody.verified_name : '',
    probeBody.quality_rating ? T('الجودة: ', 'Quality: ') + probeBody.quality_rating : '',
    probeBody.status ? T('الحالة: ', 'Status: ') + probeBody.status : '',
  ].filter(Boolean).join(' · ') : '';

  return card({
    title: T('تشخيص واتساب', 'WhatsApp diagnosis'),
    desc: T('كل نتيجة هنا هي رد Meta نفسه: رمز HTTP، ومع رمز الخطأ ونصه. ما فيه تخمين.', 'Every result here is Meta\'s own response: the HTTP code, with the error code and its text. Nothing is guessed.'),
    body: `<div class="diag-actions">
      <form method="post" action="${e(pages.link('/channels/whatsapp/check', scope))}">
        <button class="btn btn-sm" type="submit">${T('افحص الاتصال', 'Check the connection')}</button>
      </form>
    </div>
    ${block(T('1) فحص الاتصال', '1) The connection check'), probe, facts)}

    <form method="post" action="${e(pages.link('/channels/whatsapp/test-send', scope))}" class="diag-form">
      <div class="form-grid compact">
        ${field(T('رقم المستقبل (مع رمز الدولة)', 'The recipient number (with country code)'), `<input class="input input-ltr" dir="ltr" name="to" value="${e((sent && sent.recipient) || '')}" placeholder="966501234567">`)}
        ${field(T('نص الرسالة', 'The message text'), input('text', T('رسالة تجريبية من منصة العيادة', 'A test message from the clinic platform')))}
      </div>
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="submit">${T('أرسل رسالة تجريبية', 'Send a test message')}</button></div>
    </form>
    ${block(T('2) رسالة تجريبية', '2) A test message'), sent, sent && sent.message_id ? 'message id: ' + sent.message_id : '')}

    <form method="post" action="${e(pages.link('/channels/whatsapp/status', scope))}" class="diag-form">
      <details class="adv"><summary>${T('متقدم: حالة رسالة محددة', 'Advanced: a specific message')}</summary>
        ${field(T('معرّف الرسالة', 'The message id'), `<input class="input input-ltr mono" dir="ltr" name="message_id" value="${e(lastId)}" placeholder="wamid.HBgM...">`)}
      </details>
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="submit">${T('حالة آخر رسالة', 'The last message status')}</button></div>
    </form>
    ${block(T('3) حالة الرسالة عند Meta', '3) The message status at Meta'), status, statusText)}
    ${(row.provider || 'meta') === 'meta' ? metaCard(db, scope, row, lang) : ''}`,
  });
}

router.get('/', (req, res) => {
  const lang = i18n.langOf(req);
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const list = channels.list(db, scope.businessId);
  const wa = list.find((row) => row.kind === 'whatsapp');
  const events = channels.events(db, scope.businessId, 8);

  // A channel counts as linked when it can actually send, not only when a
  // connection check was run: the credentials are the line.
  const linked = list.filter(isLinked).length;

  const otherCards = list.filter((row) => row.kind !== 'whatsapp').map((row) => `<div class="bot-channel bot-channel-stack">
    <div><strong>${e(i18n.html(lang, row.label))}</strong><div class="muted">${e(i18n.html(lang, row.note))}</div></div>
    <div class="btn-row">${statusBadge(row, lang)}</div>
  </div>`).join('');

  // The one line a clinic pastes into its own site. It is the whole setup for the
  // website channel, so it lives here next to the other channels instead of in a
  // document nobody opens.
  const slug = (scope.business && scope.business.slug) || '';
  const snippet = slug
    ? `<script src="${BRAND.base}/widget.js" data-clinic="${slug}" defer></script>`
    : '';
  const webCard = card({
    title: T('شات الموقع', 'Website chat'),
    desc: T('سطر واحد في موقع العيادة، والمحادثة تفتح بنفس البوت', 'One line on the clinic website, and the conversation opens on the same bot'),
    body: slug
      ? `<textarea class="in" dir="ltr" rows="4" style="font-size:12px" readonly onclick="this.select()">${e(snippet)}</textarea>
         <p class="muted tiny" style="margin:8px 0 0">${T('الصفحة نفسها: ', 'The page itself: ')}<span class="mono" dir="ltr">${e(BRAND.base + '/w/' + slug)}</span> ${T('الرابط يشتغل لما يكون فيه عنوان عام مضبوط.', 'the link works once a public address is set up.')}</p>`
      : `<p class="muted tiny" style="margin:0">${T('ما فيه عنوان للعيادة بعد.', 'The clinic has no address yet.')}</p>`,
  });

  const eventList = events.map((row) => `<tr>
    <td class="mono">${e(lang === 'en' ? i18n.whenEn(row.created_at, scope.business ? scope.business.timezone : null) : whenAr(row.created_at))}</td>
    <td>${e(row.kind)}</td>
    <td>${e(row.detail || '')}</td>
  </tr>`);

  res.send(shell({
    title: T('القنوات', 'Channels'),
    subtitle: scope.business ? scope.business.name : '',
    active: 'channels',
    nav: pages.nav(scope, 'channels'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    lang,
    body: `${flash(req)}
    ${inboundLine(db, scope.businessId, scope.business ? scope.business.timezone : null, lang)}
    ${pages.switcher(scope, '/channels')}
    ${band([
      { label: T('واتساب', 'WhatsApp'), value: isLinked(wa) ? T('مربوطة', 'Linked') : (wa && wa.sendable ? T('محفوظة، ما اتأكدنا', 'Saved, not confirmed') : T('غير مربوطة', 'Not linked')) },
      { label: T('قنوات مربوطة', 'Linked channels'), value: String(linked) + T(' من ', ' of ') + String(list.length) },
      { label: T('آخر فحص', 'Last check'), value: wa && wa.checked_at ? stamp(wa.checked_at) : '—' },
      { label: T('أحداث مسجلة', 'Recorded events'), value: String(events.length) },
    ])}
    ${cols(
      `${whatsappCard(db, scope, wa, req, lang)}
      ${wa && wa.provider === 'kapso' ? kapsoCard(db, scope, wa, req, lang) : hookCard(db, scope, wa, req, lang)}
      ${diagCard(db, scope, wa, lang)}`,
      `${card({
        title: T('بقية القنوات', 'The other channels'),
        desc: T('نفس السجل، ونفس البوت — الربط يجي في مرحلة جاية', 'The same record and the same bot — linking comes in a later phase'),
        body: otherCards,
      })}
      ${webCard}
      ${panel({
        key: 'events',
        title: T('آخر أحداث القناة', 'The latest channel events'),
        summary: events.length ? (lang === 'en' ? String(events.length) + (events.length === 1 ? ' event · last ' : ' events · last ') : String(events.length) + ' حدث · آخرها ') + (lang === 'en' ? stamp(events[0].created_at) : whenAr(events[0].created_at)) : T('ما فيه أحداث بعد', 'No events yet'),
        body: table([T('الوقت', 'Time'), T('القناة', 'Channel'), T('الحدث', 'Event')], eventList, T('ما فيه أحداث بعد. جرّب المحاكي أو افحص الاتصال.', 'No events yet. Try the simulator or check the connection.')),
      })}`
    )}`,
  }));
});

router.post('/whatsapp', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  channels.save(db, scope.businessId, 'whatsapp', req.body);
  channels.logEvent(db, scope.businessId, 'whatsapp', 'تم حفظ إعدادات القناة');
  res.redirect(pages.link('/channels', scope, { ok: 'تم حفظ الإعدادات (التوكن مشفّر).' }));
});

// Register our own callback URL with Meta for this WABA. Meta verifies the
// endpoint itself with a GET, so a dead tunnel fails here with Meta's code
// instead of silently and later.
router.post('/whatsapp/hook', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const posted = String(req.body.public_base || '').trim();
  const base = posted || metaHooks.detectedBase(req);
  if (posted) channels.setPublicBase(db, scope.businessId, 'whatsapp', posted);
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await metaHooks.override(row, base, {});
  metaHooks.record(db, scope.businessId, 'hook_override', result);
  if (result.ok) {
    return res.redirect(pages.link('/channels', scope, { ok: 'سجلنا الرابط عند ميتا: ' + result.callback }));
  }
  return res.redirect(pages.link('/channels', scope, { err: 'ما انسجل الرابط. ' + metaHooks.describe(result) }));
});

// The same GET Meta sends when it verifies an endpoint, run from here: it proves
// the public URL reaches this process.
router.post('/whatsapp/hook-check', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const posted = String(req.body.public_base || '').trim();
  const base = posted || metaHooks.detectedBase(req);
  if (posted) channels.setPublicBase(db, scope.businessId, 'whatsapp', posted);
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await metaHooks.selfCheck(base, row && row.verify_token, {});
  metaHooks.record(db, scope.businessId, 'hook_check', result);
  if (result.ok) {
    return res.redirect(pages.link('/channels', scope, { ok: 'الرابط يوصل للمنصة ويرجع hub.challenge صح: ' + result.callback }));
  }
  return res.redirect(pages.link('/channels', scope, { err: 'الرابط ما تحقق. ' + metaHooks.describe(result) }));
});

router.post('/whatsapp/register-kapso', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  // A clinic on Meta has no Kapso webhook to register, and should never be sent
  // to Kapso's dashboard for it: the form is not on their screen, so a post that
  // arrives anyway is answered in their own provider's terms.
  if (!row || String(row.provider || 'meta') !== 'kapso') {
    return res.redirect(pages.link('/channels', scope, { err: 'هذي القناة مربوطة مع Meta مباشرة، فما فيه ويب هوك Kapso يتسجل هنا.' }));
  }
  const posted = String(req.body.public_base || '').trim();
  const base = posted || row.public_base || metaHooks.detectedBase(req);
  if (posted) channels.setPublicBase(db, scope.businessId, 'whatsapp', posted);
  const callback = metaHooks.callbackOf(base);
  if (!metaHooks.isPublicHttps(callback)) {
    metaHooks.record(db, scope.businessId, 'kapso_register', {
      ok: false, error: 'الرابط لازم يكون HTTPS عام (الحالي: ' + (callback || 'ما فيه') + ')', callback,
    });
    return res.redirect(pages.link('/channels', scope, { err: 'ما انسجل: الرابط لازم يكون HTTPS عام.' }));
  }
  const fresh = channels.get(db, scope.businessId, 'whatsapp');
  const result = await whatsapp.registerKapsoWebhook(fresh, callback, {});
  metaHooks.record(db, scope.businessId, 'kapso_register', result);
  if (result.ok) {
    return res.redirect(pages.link('/channels', scope, {
      ok: 'سجلنا الويب هوك عند Kapso' + (result.id ? ' · ' + result.id : '') + ': ' + callback,
    }));
  }
  // The raw answer stays in the recorded attempt above, for whoever debugs it.
  // What the clinic owner reads is the one fact they can act on: did Kapso
  // answer, or not. A timeout or a socket error is not a sentence to hand them.
  const reason = result.http
    ? 'Kapso رد بـ HTTP ' + result.http + (result.code != null ? ' · خطأ ' + result.code : (result.codeText ? ' · خطأ ' + result.codeText : ''))
    : 'Kapso ما رد';
  return res.redirect(pages.link('/channels', scope, {
    err: reason + '. الرابط لسه ما انسجل. تقدر تسجله يدوي من لوحة Kapso، والخطوات في نفس البطاقة.',
  }));
});

router.post('/whatsapp/check', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await diag.probe(row, {});
  diag.record(db, scope.businessId, result);
  if (result.ok) {
    channels.setCheck(db, scope.businessId, 'whatsapp', {
      name: result.name, phone: result.phone, quality: result.quality, status: result.status,
    });
    return res.redirect(pages.link('/channels', scope, {
      ok: 'الاتصال شغال (HTTP ' + result.http + '): ' + (result.name || 'بدون اسم')
        + (result.phone ? ' · ' + result.phone : '') + (result.quality ? ' · الجودة: ' + result.quality : ''),
    }));
  }
  const code = result.error ? result.error.code : null;
  const note = result.error
    ? 'Meta رجّعت خطأ ' + code + (result.error.label ? ' — ' + result.error.label : '') + ' (HTTP ' + result.http + ')'
    : (result.note || 'ما قدرنا نفحص');
  res.redirect(pages.link('/channels', scope, { err: note }));
});

router.post('/whatsapp/test-send', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await diag.sendTest(row, req.body.to, req.body.text, {});
  diag.record(db, scope.businessId, result);
  if (result.ok) {
    return res.redirect(pages.link('/channels', scope, {
      ok: 'Meta قبلت الرسالة (HTTP ' + result.http + '). المعرّف: ' + (result.messageId || 'بدون') + ' — اضغط «حالة آخر رسالة» بعد شوي.',
    }));
  }
  const note = result.error
    ? 'ما انرسلت — خطأ ' + result.error.code + (result.error.label ? ': ' + result.error.label : '') + (result.error.userMessage ? ' · ' + result.error.userMessage : '')
    : (result.note || 'ما انرسلت');
  res.redirect(pages.link('/channels', scope, { err: note }));
});

router.post('/whatsapp/status', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await diag.statusOf(row, req.body.message_id, {});
  diag.record(db, scope.businessId, result);
  if (result.ok) {
    return res.redirect(pages.link('/channels', scope, {
      ok: 'حالة الرسالة عند Meta: ' + (result.deliveryStatus || 'بدون حالة') + ' (HTTP ' + result.http + ')',
    }));
  }
  const note = result.error
    ? 'ما قدرنا نقرأ الحالة — خطأ ' + result.error.code + (result.error.userMessage ? ' · ' + result.error.userMessage : '')
    : (result.note || 'ما قدرنا نقرأ الحالة');
  res.redirect(pages.link('/channels', scope, { err: note }));
});

router.post('/whatsapp/simulate', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const phoneNumberId = (row && row.phone_number_id) || 'SIM-PHONE-ID';
  const from = '966500000123';
  const payload = whatsapp.simulatePayload(phoneNumberId, from, 'عميل تجريبي', 'السلام عليكم، أبغى أعرف أوقات الدوام');
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.SIM.OUT' }] }),
  });
  const result = await whatsapp.handleInbound(db, payload, { fetchImpl: fakeFetch });
  const first = result.handled[0] || {};
  channels.logEvent(db, scope.businessId, 'whatsapp', 'محاكي: رسالة واردة ورد البوت (' + (first.engine || 'rules') + ')');
  const ok = first.ok
    ? 'المحاكي نجح: البوت رد بـ' + (first.replies || []).length + ' رسالة، والمحادثة ظهرت في /inbox'
    : 'المحاكي ما قدر يكمّل: ' + (first.error || 'خطأ');
  res.redirect(pages.link('/channels', scope, first.ok ? { ok } : { err: ok }));
});

router.post('/whatsapp/meta-check', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const row = channels.get(db, scope.businessId, 'whatsapp');
  const result = await diag.metaCheck(row, {});
  if (!result.steps.length) {
    return res.redirect(pages.link('/channels', scope, { err: result.note || 'ما قدرنا نفحص حساب واتساب' }));
  }
  diag.recordMeta(db, scope.businessId, result);
  const bad = result.steps.find((step) => !step.ok);
  if (bad) {
    return res.redirect(pages.link('/channels', scope, {
      err: 'فحص ميتا: «' + (diag.STEP_LABEL[bad.key] || bad.key) + '» رجعت HTTP ' + (bad.http || '—')
        + (bad.error && bad.error.code ? ' · خطأ ' + bad.error.code : ''),
    }));
  }
  const who = result.hisApp ? result.hisApp.name + ' (' + result.hisApp.id + ')' : '';
  if (result.how === 'subscribed') {
    return res.redirect(pages.link('/channels', scope, {
      ok: 'التطبيق كان مو مشترك — سجّلناه وصار في القائمة' + (who ? ': ' + who : '') + '. جرّب ترسل رسالة من جوالك بعد دقيقة.',
    }));
  }
  if (result.how === 'already') {
    return res.redirect(pages.link('/channels', scope, {
      ok: 'تطبيقك مشترك في الحساب أصلًا' + (who ? ': ' + who : '') + '. راجع حقل messages في Meta → WhatsApp → Configuration.',
    }));
  }
  return res.redirect(pages.link('/channels', scope, {
    ok: 'Meta قبلت التسجيل والقائمة ما تغيرت — يعني التطبيق مشترك أصلًا. راجع حقل messages في Configuration.',
  }));
});

router.post('/whatsapp/reset', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  db.prepare("DELETE FROM channels WHERE business_id = ? AND kind = 'whatsapp'").run(scope.businessId);
  channels.logEvent(db, scope.businessId, 'whatsapp', 'تم حذف بيانات القناة');
  res.redirect(pages.link('/channels', scope, { ok: 'تم حذف بيانات واتساب.' }));
});

// ---------------------------------------------------------------------------
// معالج الربط: بيانات مرة وحدة، وبعدها الخطوات ورا بعض.
//
// الشاشة التانية (فوق) بتعرض كل مفتاح وكل فحص للي بيفهم. اللي بيبدأ عنده رقم
// وميتا بس، ومش عارف إن لازم يسجّل الويب هوك قبل ما يفحص، ولا إن التوكن لازم
// يكون دائم مش مؤقت. هنا الترتيب شغلنا، وكل خطوة بتقول رد ميتا نفسه.
// ---------------------------------------------------------------------------

const connect = require('../lib/connect');

// One step is «الخطوة الجاية»: the first one still open. Everything else says
// what it really is — done, stopped, or not tried yet — because four chips
// claiming to be the current step tell a person nothing.
function stepState(step, current, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  if (step.state === 'ok') return badge(T('تم', 'Done'), 'ok');
  if (step.state === 'fail') return badge(T('وقف', 'Stopped'), 'danger');
  if (step.state === 'skip') return badge(T('ما اتعملتش', 'Not done'), 'muted');
  return step.key === current ? badge(T('الخطوة الجاية', 'Next step'), 'gold') : badge(T('ما اتعملتش', 'Not done'), 'muted');
}

function stepBlock(step, index, current, lang) {
  const mark = step.state === 'todo' && current === step.key ? ' is-now' : '';
  return `<div class="diag-block${mark}">
    <div class="diag-head"><strong>${e(String(index + 1))}) ${e(i18n.html(lang, step.title))}</strong>${stepState(step, current, lang)}</div>
    <div class="muted tiny">${e(i18n.html(lang, step.detail || ''))}</div>
  </div>`;
}

function connectScreen(db, scope, req, lang) {
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const st = connect.state(db, scope.businessId);
  const row = st.row || {};
  const emb = connect.embedded();
  const base = connect.baseOf(row, req);
  const current = (st.steps.find((step) => step.state !== 'ok') || {}).key || '';
  const next = st.steps.find((step) => step.state !== 'ok');

  const form = `<form method="post" action="${e(pages.link('/channels/connect/run', scope))}">
    <div class="form-grid">
      ${field('Phone number ID', `<input class="input input-ltr" dir="ltr" name="phone_number_id" value="${e(row.phone_number_id || '')}" placeholder="123456789012345" autocomplete="off">`, T('من Meta → WhatsApp → API Setup.', 'From Meta → WhatsApp → API Setup.'))}
      ${field('WABA ID', `<input class="input input-ltr" dir="ltr" name="waba_id" value="${e(row.waba_id || '')}" placeholder="987654321098765" autocomplete="off">`, T('رقم حساب واتساب الأعمال نفسه.', 'The WhatsApp Business account id itself.'))}
      ${field(T('التوكن الدائم', 'Permanent token'), `<input class="input input-ltr" dir="ltr" type="password" name="access_token" value="" autocomplete="new-password" placeholder="${row.hasToken ? T('محفوظ — سيبه فاضي', 'Saved — leave it empty') : 'EAAG...'}">`, T('ينحفظ مشفّر وما ينعرض تاني. التوكن المؤقت لمدة 24 ساعة ما ينفعش — لازم System User token دائم.', 'Stored encrypted and never shown again. The 24-hour temporary token does not work — you need a permanent System User token.'))}
      ${field('Verify token', `<input class="input input-ltr" dir="ltr" name="verify_token" value="${e(row.verify_token || connect.freshVerifyToken())}">`, T('مفتاح بنتفق عليه إحنا وميتا؛ المنصة بتولّده، وتلزقه في Meta → Configuration.', 'A key we and Meta agree on; the platform generates it, and you paste it in Meta → Configuration.'))}
      ${field(T('المزوّد', 'Provider'), select('provider', [{ value: 'meta', label: i18n.html(lang, connect.PROVIDERS.meta) }, { value: 'kapso', label: connect.PROVIDERS.kapso }], row.provider || 'meta'))}
      ${field(T('الرابط العام (HTTPS)', 'The public URL (HTTPS)'), `<input class="input input-ltr" dir="ltr" name="public_base" value="${e(row.public_base || '')}" placeholder="${e(base || 'https://your-domain.com')}">`, T('الرابط اللي ميتا هتوصلك عليه. لازم HTTPS عام — localhost ما ينفعش.', 'The URL Meta will reach you on. It has to be public HTTPS — localhost does not work.'))}
      ${field(T('رقم جوالك للتجربة', 'Your phone number for the test'), `<input class="input input-ltr" dir="ltr" name="test_to" value="" placeholder="9665xxxxxxxx" autocomplete="off">`, T('اختياري. لو كتبته، بنبعت رسالة حقيقية من الرقم بعد الربط.', 'Optional. If you fill it, a real message is sent from the number after linking.'))}
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn" type="submit">${T('اربط الرقم', 'Link the number')}</button>
      <span class="muted tiny">${T('بنجرّب الخطوات الأربعة ورا بعض، وبنوقف عند أول واحدة ميتا ما قبلتهاش.', 'The four steps run one after another, and stop at the first one Meta does not accept.')}</span>
    </div>
  </form>`;

  const embeddedCard = emb.ready
    ? card({
      title: T('ربط بضغطة من فيسبوك', 'One-press link from Facebook'),
      desc: T('تسجل دخول بحساب ميتا، تختار العيادة والرقم، والباقي علينا — مش هتشوف توكن ولا معرّف.', 'Sign in with your Meta account, pick the clinic and the number, and the rest is ours — you never see a token or an id.'),
      body: `<div class="btn-row"><button class="btn" type="button" id="es-btn">${T('اربط بحساب فيسبوك', 'Link with a Facebook account')}</button></div>
        <p class="muted tiny">${T('بيانات الرقم بتوصل من ميتا نفسها بعد ما تختارها، وما بتتخزن عندنا غير مشفّرة.', 'The number details come from Meta itself once you pick them, and are only stored encrypted.')}</p>
        <form method="post" action="${e(pages.link('/channels/connect/embedded', scope))}" id="es-form" style="display:none">
          <input type="hidden" name="code" id="es-code">
          <input type="hidden" name="waba_id" id="es-waba">
          <input type="hidden" name="phone_number_id" id="es-phone">
        </form>
        <script>
          (function () {
            var appId = ${JSON.stringify(emb.appId)};
            var configId = ${JSON.stringify(emb.configId)};
            window.fbAsyncInit = function () {
              FB.init({ appId: appId, autoLogAppEvents: true, xfbml: false, version: 'v21.0' });
            };
            var js = document.createElement('script');
            js.src = 'https://connect.facebook.net/en_US/sdk.js';
            js.async = true;
            document.body.appendChild(js);
            var picked = {};
            window.addEventListener('message', function (event) {
              if (!/facebook\\.com$/.test(new URL(event.origin).hostname)) return;
              try {
                var data = JSON.parse(event.data);
                if (data.type !== 'WA_EMBEDDED_SIGNUP') return;
                if (data.event === 'FINISH' && data.data) {
                  picked = { waba: data.data.waba_id || '', phone: data.data.phone_number_id || '' };
                }
              } catch (err) {}
            });
            document.getElementById('es-btn').addEventListener('click', function () {
              FB.login(function (response) {
                if (!response.authResponse || !response.authResponse.code) return;
                document.getElementById('es-code').value = response.authResponse.code;
                document.getElementById('es-waba').value = picked.waba || '';
                document.getElementById('es-phone').value = picked.phone || '';
                document.getElementById('es-form').submit();
              }, { config_id: configId, response_type: 'code', override_default_response_type: true, extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding' } });
            });
          })();
        </script>`,
    })
    : card({
      title: T('ربط بضغطة من فيسبوك', 'One-press link from Facebook'),
      desc: T('مش مفعّل على المنصة بعد.', 'Not turned on for the platform yet.'),
      body: `<p class="muted">${T('الربط بضغطة محتاج تطبيق ميتا واحد للمنصة: App ID و App secret و Embedded Signup configuration. لحد ما يتضبطوا في إعدادات السيرفر، العيادة تدخل البيانات تحت بإيدها — نفس النتيجة، بس بخطوات أكتر.', 'One-press linking needs one Meta app for the platform: an App ID, an App secret and an Embedded Signup configuration. Until those are set on the server, enter the details below by hand — the same result, in more steps.')}</p>`,
    });

  return `${band([
    { label: T('الرقم', 'The number'), value: st.connected ? (row.display_phone || T('مربوط', 'linked')) : T('غير مربوط', 'not linked') },
    { label: T('الخطوة الجاية', 'Next step'), value: next ? i18n.html(lang, next.title) : T('خلصنا', 'All done') },
    { label: T('آخر فحص', 'Last check'), value: row.checked_at ? stamp(row.checked_at) : '—' },
    { label: T('الرابط العام', 'The public URL'), value: metaHooks.isPublicHttps(metaHooks.callbackOf(base)) ? T('جاهز', 'Ready') : T('ناقص', 'Missing') },
  ])}
  ${cols(
    `${card({
      title: T('الربط في أربع خطوات', 'Linking in four steps'),
      desc: T('الترتيب علينا: بيانات، توكن، ويب هوك، رسالة تجربة. كل خطوة بتتحقق من ميتا نفسها قبل ما تقول «تم».', 'The order is ours: details, token, webhook, test message. Each step is confirmed by Meta itself before it says "done".'),
      actions: st.connected ? badge(T('مربوط', 'Linked'), 'ok') : badge(T('ما كملناش', 'Not finished'), 'gold'),
      body: st.steps.map((step, i) => stepBlock(step, i, current, lang)).join('') + '<div style="margin-top:14px">' + form + '</div>',
    })}`,
    `${embeddedCard}
    ${panel({
      key: 'where',
      title: T('من وين تجيب كل رقم', 'Where to get each id'),
      summary: T('خطوات ميتا بالترتيب', 'The Meta steps in order'),
      body: `<ol class="hook-steps">
        <li>${T('افتح ', 'Open ')}<span class="mono" dir="ltr">business.facebook.com</span>${T(' ← الإعدادات ← حسابات ← WhatsApp accounts.', ' → Settings → Accounts → WhatsApp accounts.')}</li>
        <li>${T('افتح حساب واتساب الأعمال بتاع العيادة. الرقم اللي في الرابط أو في «حساب واتساب» هو ', 'Open the clinic WhatsApp Business account. The number in the URL or in "WhatsApp account" is the ')}<strong>WABA ID</strong>.</li>
        <li>${T('من ', 'From ')}<span class="mono" dir="ltr">WhatsApp → API Setup</span>${T(' خد ', ' take the ')}<strong>Phone number ID</strong>${T(' الخاص بالرقم.', ' of the number.')}</li>
        <li>${T('التوكن الدائم من ', 'The permanent token comes from ')}<span class="mono" dir="ltr">Business settings → Users → System users</span>${T(': اعمل System user، وادّيه صلاحية ', ': create a System user, give it the ')}<span class="mono" dir="ltr">whatsapp_business_messaging</span>${T('، وولّد توكن. التوكن المؤقت اللي في API Setup بينتهي بعد 24 ساعة.', ' permission, and generate a token. The temporary token in API Setup expires after 24 hours.')}</li>
        <li>${T('الرقم لازم يكون متحقق منه في الحساب (Verified) ومستوى الجودة مش «مقيد».', 'The number has to be verified on the account, and its quality rating must not be "restricted".')}</li>
      </ol>
      <p class="muted tiny">${T('لو الرقم لسه على حساب ميتا لحساب شخص آخر، لازم يتحول للعيادة الأول — المنصة ما تقدرش تعمل ده بالنيابة.', 'If the number is still on someone else\'s Meta account, it has to be moved to the clinic first — the platform cannot do that on your behalf.')}</p>`,
    })}`
  )}`;
}

router.get('/connect', (req, res) => {
  const lang = i18n.langOf(req);
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  res.send(shell({
    title: lang === 'en' ? 'Link a WhatsApp number' : 'ربط رقم واتساب',
    subtitle: scope.business ? scope.business.name : '',
    active: 'channels',
    nav: pages.nav(scope, 'channels'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    lang,
    body: `${flash(req)}${inboundLine(db, scope.businessId, scope.business ? scope.business.timezone : null, lang)}${pages.switcher(scope, '/channels')}${connectScreen(db, scope, req, lang)}`,
  }));
});

function verdict(result) {
  const failed = result.steps.find((step) => step.state === 'fail');
  if (failed) return { err: failed.title + ': ' + failed.detail };
  const tested = result.steps.find((step) => step.key === 'test');
  if (tested && tested.state === 'ok') return { ok: 'الرقم اتربط، ورسالة التجربة خرجت من الرقم فعلًا.' };
  return { ok: 'الرقم اتربط. ما جربناش رسالة — حط رقمك في الخانة واضغط «اربط الرقم» تاني لو تحب تشوفها.' };
}

router.post('/connect/run', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const body = Object.assign({}, req.body);
  if (!String(body.verify_token || '').trim()) body.verify_token = connect.freshVerifyToken();
  // The platform's own Meta app signs the webhook: its secret comes from the
  // environment, not from a clinic that has never seen it.
  const envSecret = String(process.env.META_APP_SECRET || '').trim();
  if (envSecret && String(body.provider || 'meta') === 'meta' && !String(body.app_secret || '').trim()) body.app_secret = envSecret;
  const result = await connect.run(db, scope.businessId, body, { req });
  const said = verdict(result);
  channels.logEvent(db, scope.businessId, 'whatsapp', result.connected ? 'معالج الربط: الرقم اتربط' : 'معالج الربط: ' + (said.err || 'ما كملش'));
  return res.redirect(pages.link('/channels/connect', scope, said));
});

router.post('/connect/embedded', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const ex = await connect.exchangeCode(req.body.code, {});
  if (!ex.ok) return res.redirect(pages.link('/channels/connect', scope, { err: 'فيسبوك ما رجعتش توكن: ' + (ex.error || '') }));
  const body = {
    waba_id: String(req.body.waba_id || '').trim(),
    phone_number_id: String(req.body.phone_number_id || '').trim(),
    access_token: ex.token,
    verify_token: connect.freshVerifyToken(),
    provider: 'meta',
    app_secret: String(process.env.META_APP_SECRET || '').trim() || undefined,
  };
  const result = await connect.run(db, scope.businessId, body, { req });
  const said = verdict(result);
  channels.logEvent(db, scope.businessId, 'whatsapp', result.connected ? 'ربط من فيسبوك: الرقم اتربط' : 'ربط من فيسبوك: ' + (said.err || 'ما كملش'));
  return res.redirect(pages.link('/channels/connect', scope, said));
});

module.exports = router;
