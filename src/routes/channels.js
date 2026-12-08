'use strict';
// /channels — where a clinic connects its real channels. WhatsApp is the live
// one: number id, WABA id, permanent token, verify token, app secret, a real
// connection check against the Graph API, and a local simulator so the whole
// path is testable without a Meta account.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, badge, field, input, textarea, select, table, flash, stamp, whenAr, band, cols, panel, topTable } = require('../views/layout');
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

function statusBadge(row) {
  if (row.kind === 'web') return badge('مربوطة', 'ok');
  // The two Meta social channels are written but cannot be connected without the
  // clinic's own Meta account, and the screen says exactly that instead of
  // pretending they are one click away.
  if (row.kind === 'instagram' || row.kind === 'messenger') return badge('محتاج ربط حساب ميتا', 'gold');
  if (!row.live) return badge('قريبًا', 'muted');
  if (row.connected) return badge('مربوطة', 'ok');
  if (row.hasToken && row.phone_number_id) return badge('محفوظة، ما اتأكدنا', 'gold');
  return badge('غير مربوطة', 'muted');
}

function whatsappCard(db, scope, row, req) {
  const check = row.checked_at
    ? `<p class="muted">آخر فحص: <span class="mono">${e(stamp(row.checked_at))}</span>${
      row.display_name ? ' · ' + e(row.display_name) : ''
    }${row.display_phone ? ' · <span class="mono">' + e(row.display_phone) + '</span>' : ''}${
      row.quality ? ' · الجودة: ' + e(row.quality) : ''
    }</p>`
    : '<p class="muted">ما فحصنا الاتصال بعد.</p>';

  return card({
    title: 'واتساب أعمال (Cloud API)',
    desc: 'تحط بيانات التطبيق من Meta، وتضغط «افحص الاتصال» — الفحص يروح لـMeta فعليًا ويرجع بالنتيجة.',
    actions: statusBadge(row),
    body: `<form method="post" action="${e(pages.link('/channels/whatsapp', scope))}">
      <div class="form-grid">
        ${field('Phone number ID', input('phone_number_id', row.phone_number_id || '', { placeholder: '123456789012345' }))}
        ${field('WABA ID', input('waba_id', row.waba_id || '', { placeholder: '987654321098765' }))}
        ${field('Verify token (تختاره أنت)', input('verify_token', row.verify_token || '', { placeholder: 'bot-studio-verify' }))}
        ${field('التوكن الدائم', input('access_token', '', { type: 'password', placeholder: row.hasToken ? 'محفوظ — اتركه فاضي عشان يبقى' : 'EAAG...' }), 'ينحفظ مشفّر، وما ينعرض مرة ثانية.')}
        ${field('App secret / Webhook secret', input('app_secret', '', { type: 'password', placeholder: row.hasSecret ? 'محفوظ — اتركه فاضي عشان يبقى' : 'لتحقق توقيع الويب هوك' }))}
        ${field('المزوّد', select('provider', [{ value: 'meta', label: 'Meta مباشرة' }, { value: 'kapso', label: 'Kapso (وسيط رسمي)' }], row.provider || 'meta'), 'Kapso يشغّل نفس Cloud API تحت حساب وسيط، وما يحتاج تحقق نشاط.')}
        ${field('عنوان الـAPI', `<input class="input input-ltr" dir="ltr" name="api_base" value="${e(row.api_base || '')}" placeholder="${e(row.provider === 'kapso' ? 'https://api.kapso.ai/meta/whatsapp/v24.0' : 'https://graph.facebook.com/v21.0')}">`, 'اتركه فاضي عشان يستخدم العنوان الافتراضي للمزوّد.')}
        ${field('طريقة المصادقة', select('auth_style', [{ value: 'bearer', label: 'Authorization: Bearer' }, { value: 'x-api-key', label: 'X-API-Key' }], row.auth_style || (row.provider === 'kapso' ? 'x-api-key' : 'bearer')), 'Meta تاخذ Bearer، وKapso تاخذ X-API-Key (وتقبل Bearer بعد).')}
        ${field('التحقق من توقيع الويب هوك', select('verify_signature', [{ value: '1', label: 'مفعّل (موصى به)' }, { value: '0', label: 'متوقف — للساندبوكس اللي ما يوقّع' }], String(row.verify_signature == null ? 1 : row.verify_signature)), 'لو وقّفته، أي POST بينقبل بدون توقيع. ما تتركه كذا في الإنتاج.')}
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn" type="submit">حفظ الإعدادات</button>
      </div>
    </form>
    <div class="btn-row" style="margin-top:10px">
      <a class="btn btn-sm" href="${e(pages.link('/channels/connect', scope))}">اربط الرقم بخطوات</a>
      <form method="post" action="${e(pages.link('/channels/whatsapp/check', scope))}">
        <button class="btn btn-sm" type="submit">افحص الاتصال</button>
      </form>
      <form method="post" action="${e(pages.link('/channels/whatsapp/simulate', scope))}">
        <button class="btn btn-sm btn-ghost" type="submit">جرّب رسالة واردة (محاكي محلي)</button>
      </form>
      ${row.hasToken ? `<form method="post" action="${e(pages.link('/channels/whatsapp/reset', scope))}">
        <button class="btn btn-sm btn-danger" type="submit">حذف البيانات</button></form>` : ''}
    </div>
    ${check}`,
  });
}


// Kapso takes the webhook per phone number. There is no verify-token handshake
// and no app subscription, so the platform can register its own URL with one
// press, and the manual steps stay there for the day that call fails.
function kapsoCard(db, scope, row, req) {
  const base = (row && row.public_base) || metaHooks.detectedBase(req);
  const callback = metaHooks.callbackOf(base);
  const pid = (row && row.phone_number_id) || '{phone_number_id}';
  const api = `curl -X POST 'https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/${pid}/webhooks' \\
  -H 'X-API-Key: <project key>' -H 'Content-Type: application/json' \\
  -d '{"whatsapp_webhook":{"kind":"meta","url":"${callback}","secret_key":"<your secret>","active":true}}'`;
  const lastReg = metaHooks.last(db, scope.businessId, 'kapso_register');
  const bad = lastReg && (lastReg.http_status < 200 || lastReg.http_status >= 300);
  const regBlock = !lastReg
    ? '<p class="muted">التسجيل من هنا: ما جرّبناه بعد.</p>'
    : `<div class="hook-result ${bad ? 'is-danger' : 'is-ok'}">
      <div class="mono" dir="ltr">${e(stamp(lastReg.created_at))}${lastReg.http_status ? ' · HTTP ' + e(String(lastReg.http_status)) : ''}${lastReg.error_code ? ' · ' + e(String(lastReg.error_code)) : ''}</div>
      <div>${e(lastReg.detail || '')}</div>
    </div>`;
  const ready = Boolean(row && row.hasToken && row.hasSecret && row.phone_number_id && metaHooks.isPublicHttps(callback));

  return card({
    title: 'رابط الويب هوك في Kapso',
    desc: 'سجّل الرابط عند Kapso بضغطة، أو انسخه وحطه في لوحتهم بنفسك. الرابط ينحط مرة وحدة، وما يتغير مع النفق.',
    actions: metaHooks.isPublicHttps(callback) ? badge('رابط عام', 'ok') : badge('ما فيه رابط عام', 'gold'),
    body: `<form method="post" action="${e(pages.link('/channels/whatsapp/register-kapso', scope))}">
      <div class="form-grid">
        ${field('الرابط العام للمنصة (HTTPS)', `<input class="input input-ltr" dir="ltr" name="public_base" value="${e(base)}" placeholder="https://xxxx.trycloudflare.com">`, 'الرابط اللي بينبني عليه عنوان الويب هوك. لو النفق بدّل اسمه، الصق الاسم الجديد هنا واضغط التسجيل.')}
      </div>
      <p class="muted">الرابط اللي بينسجل عند Kapso: <span class="mono" dir="ltr">${e(callback || '—')}</span></p>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn" type="submit" ${ready ? '' : 'disabled'}>سجل الويب هوك عند Kapso</button>
      </div>
      ${ready ? '' : '<p class="muted tiny">الزر يحتاج Phone number ID ومفتاح Kapso وsecret_key محفوظين، ورابط HTTPS عام.</p>'}
      <p class="muted tiny">التسجيل عند Kapso يستخدم مفتاح المشروع في هيدر <span class="mono">X-API-Key</span> دايماً، حتى لو الإرسال محفوظ على Bearer — Kapso ما تقبل Bearer على مسار إدارة الويب هوك.</p>
    </form>
    ${regBlock}
    <details class="panel" style="margin-top:10px">
      <summary><span class="panel-title">الطريقة اليدوية</span><span class="panel-sum">لو التسجيل من هنا فشل</span></summary>
      <div class="panel-body">
        <ol class="hook-steps">
          <li>افتح Kapso ← WhatsApp ← الأرقام، واختار رقم الساندبوكس.</li>
          <li>Edit ← Webhook destination URL، والصق الرابط اللي فوق.</li>
          <li>اختار النوع <span class="mono">meta</span> (نفس صيغة ميتا)، وحدّد <span class="mono">secret_key</span> من عندك.</li>
          <li>الصق نفس الـsecret_key في خانة «App secret / Webhook secret» فوق، وخلّي «التحقق من التوقيع» مفعّل.</li>
          <li>من WhatsApp ← Sandbox: أضف رقمك، وابعت كود التفعيل (٦ حروف) من جوالك لرقم الساندبوكس. الكود ينتهي بعد ١٥ دقيقة.</li>
        </ol>
        <p class="muted tiny">لو خليت النوع <span class="mono">kapso</span> بدل <span class="mono">meta</span> من لوحتهم، المنصة تقرا الحدث بعد: نفس الرقم والنص والحالة، بصيغة Kapso v2.</p>
        <pre class="mono hook-curl" dir="ltr">${e(api)}</pre>
      </div>
    </details>
    <p class="muted tiny">الساندبوكس يرسل نصوص ورسائل تفاعلية بس، وما يرسل قوالب، ويسمح بمستلم واحد — اللي فعّلته بكود التفعيل.</p>`,
  });
}

// The callback URL treadmill: a quick tunnel changes hostname on every restart,
// and Meta keeps posting to the dead one. Meta's app-level /subscriptions edge
// does not accept WhatsApp, but the WABA's subscribed_apps edge takes an
// override_callback_uri, so the platform can hand Meta its own URL.
function hookCard(db, scope, row, req) {
  const detected = metaHooks.detectedBase(req);
  const saved = (row && row.public_base) || '';
  const base = saved || detected;
  const callback = metaHooks.callbackOf(base);
  const publicOk = metaHooks.isPublicHttps(callback);
  const lastRegister = metaHooks.last(db, scope.businessId, 'hook_override');
  const lastCheck = metaHooks.last(db, scope.businessId, 'hook_check');

  const resultBlock = (entry, title) => {
    if (!entry) return `<p class="muted">${e(title)}: ما جرّبنا بعد.</p>`;
    const bad = entry.http_status && (entry.http_status < 200 || entry.http_status >= 300);
    return `<div class="hook-result ${bad || /فشل/.test(entry.detail || '') ? 'is-danger' : 'is-ok'}">
      <div class="mono" dir="ltr">${e(stamp(entry.created_at))}${entry.http_status ? ' · HTTP ' + e(String(entry.http_status)) : ''}${entry.error_code ? ' · ' + e(String(entry.error_code)) : ''}</div>
      <div>${e(entry.detail || '')}</div>
    </div>`;
  };

  return card({
    title: 'رابط الويب هوك',
    desc: 'المنصة تسجّل رابطها عند ميتا بنفسها، فما تحتاج تعدّل Meta بعد كل تشغيل. لازم الرابط يكون HTTPS عام.',
    actions: publicOk ? badge('رابط عام', 'ok') : badge('ما فيه رابط عام', 'gold'),
    body: `<form method="post" action="${e(pages.link('/channels/whatsapp/hook', scope))}">
      <div class="form-grid">
        ${field('الرابط العام للمنصة (HTTPS)', `<input class="input input-ltr" dir="ltr" name="public_base" value="${e(base)}" placeholder="https://xxxx.trycloudflare.com">`, 'المنصة تقرأه من الطلب اللي وصلك. لو النفق بدّل اسمه، الصق الاسم الجديد هنا واضغط تسجيل.')}
      </div>
      <p class="muted">الرابط اللي بينسجل عند ميتا: <span class="mono" dir="ltr">${e(callback || '—')}</span></p>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn" type="submit" ${row && row.waba_id && row.hasToken && row.verify_token ? '' : 'disabled'}>سجل رابط الويب هوك في ميتا</button>
      </div>
    </form>
    <form method="post" action="${e(pages.link('/channels/whatsapp/hook-check', scope))}" style="margin-top:8px">
      <div class="btn-row"><button class="btn btn-sm btn-ghost" type="submit">افحص الرابط من برة</button></div>
    </form>
    ${resultBlock(lastRegister, 'آخر تسجيل')}
    ${resultBlock(lastCheck, 'آخر فحص')}
    <details class="panel" style="margin-top:10px">
      <summary><span class="panel-title">لو التسجيل فشل</span><span class="panel-sum">الطريقة اليدوية</span></summary>
      <div class="panel-body">
        <p class="muted">انسخ الرابط اللي فوق وحطه في Meta → WhatsApp → Configuration → Callback URL، وفعّل حقل messages، ونفس الـVerify token اللي في البطاقة فوق.</p>
        <p class="muted">التسجيل التلقائي يحتاج توكن فيه صلاحية whatsapp_business_management، وإن ميتا ترجع خطأ 2200 يعني جرّبت الرابط وما تحقق.</p>
      </div>
    </details>`,
  });
}

// The fourth diagnostic: the four calls that answer "why is Meta not posting".
// The subscribed list always carries Meta's own 1P app, so the check asks the
// token who it belongs to and subscribes whenever that app is missing.
function metaCard(db, scope, row) {
  const entry = diag.lastMeta(db, scope.businessId);
  const parsed = entry ? diag.parseRaw(entry) : null;
  const steps = parsed && Array.isArray(parsed.steps) ? parsed.steps : (Array.isArray(parsed) ? parsed : []);
  const meta = parsed && !Array.isArray(parsed) ? parsed : {};
  const bad = steps.find((step) => !step.ok);
  const tone = !entry ? 'muted' : bad ? 'danger' : (meta.how === 'unknown' ? 'gold' : 'ok');
  const label = !entry ? 'ما انفحص'
    : bad ? 'HTTP ' + (bad.http || '—') + (bad.data && bad.data.error && bad.data.error.code ? ' · ' + bad.data.error.code : '')
      : meta.how === 'subscribed' ? 'انضم للقائمة'
        : meta.how === 'already' ? 'مشترك' : 'سجّل، بلا تغيير';
  const verdict = badge(label, tone);

  const rawBlock = (data, caption) => (data
    ? `<details class="diag-raw"><summary>${e(caption)}</summary><pre class="raw" dir="ltr">${e(JSON.stringify(data, null, 2))}</pre></details>`
    : '<div class="muted tiny">ما فيه رد محفوظ.</div>');

  const stepBlock = (step) => `<div class="meta-step">
      <div class="meta-step-head"><strong>${e(diag.STEP_LABEL[step.key] || step.key)}</strong>
        ${badge('HTTP ' + (step.http || '—'), step.ok ? 'ok' : 'danger')}
        <span class="mono" dir="ltr">${e(step.method + ' ' + step.path)}</span></div>
      ${rawBlock(step.data, 'الرد الخام من Meta')}
      ${step.data2 ? rawBlock(step.data2, 'القائمة بعد التسجيل') : ''}
    </div>`;

  let conclusion = '';
  if (entry) {
    const his = meta.hisApp ? e(meta.hisApp.name) + ' <span class="mono" dir="ltr">' + e(meta.hisApp.id) + '</span>' : '';
    if (bad) {
      conclusion = '<div class="meta-verdict is-danger">الخطوة «' + e(diag.STEP_LABEL[bad.key] || bad.key) + '» رجعت HTTP ' + e(String(bad.http || '—')) + '. شوف الرد الخام تحتها — غالبًا التوكن أو صلاحياته.</div>';
    } else if (meta.how === 'subscribed') {
      conclusion = '<div class="meta-verdict is-warn">تطبيقك كان مو مشترك في حساب واتساب، وسجّلناه الآن وصار في القائمة' + (his ? ': ' + his : '') + '. جرّب ترسل رسالة من جوالك بعد دقيقة، وشوف سطر «آخر رسالة واردة» فوق.</div>';
    } else if (meta.how === 'already') {
      conclusion = '<div class="meta-verdict is-ok">تطبيقك مشترك في الحساب أصلًا' + (his ? ': ' + his : '') + '. المشكلة مو هنا: راجع في Meta → WhatsApp → Configuration إن حقل messages مفعّل، وإن الرابط هو نفس رابط الويب هوك اللي فوق.</div>';
    } else {
      conclusion = '<div class="meta-verdict is-warn">Meta قبلت التسجيل والقائمة ما تغيرت، يعني التطبيق كان مشترك أصلًا. القائمة الحالية فيها ' + e(String((meta.after || []).length)) + ' تطبيق — راجع حقل messages في Configuration.</div>';
    }
  }

  return `<div class="diag-block">
    <div class="diag-head"><strong>٤) فحص ميتا</strong>${verdict}</div>
    <div class="muted tiny">أربع خطوات على حساب واتساب نفسه: هل تطبيقك مشترك؟ وإذا لا نسجّله فعليًا ونقرأ القائمة من جديد. ثم أرقام الحساب، وبيانات الرقم المحفوظ.</div>
    <form method="post" action="${e(pages.link('/channels/whatsapp/meta-check', scope))}" style="margin-top:8px">
      <button class="btn btn-sm" type="submit"${row && row.hasToken ? '' : ' disabled'}>افحص ميتا</button>
      ${row && row.hasToken ? '' : '<span class="muted tiny">لازم تحفظ التوكن أول.</span>'}
    </form>
    ${entry ? `<div class="muted tiny">${e(stamp(entry.created_at))} · ${e(entry.detail || '')}</div>` : '<div class="muted tiny">ما فحصناه بعد.</div>'}
    ${conclusion}
    ${steps.map(stepBlock).join('')}
  </div>`;
}

// The diagnostic card: three questions, each answered with the exact HTTP
// status and the JSON Meta sent, kept so it survives a restart.
function diagCard(db, scope, row) {
  const probe = diag.last(db, scope.businessId, 'probe');
  const sent = diag.last(db, scope.businessId, 'test_send');
  const status = diag.last(db, scope.businessId, 'status');
  const raw = (entry) => {
    const body = diag.parseRaw(entry);
    if (!body) return '<p class="muted tiny">ما فيه رد محفوظ.</p>';
    return `<pre class="raw" dir="ltr">${e(JSON.stringify(body, null, 2))}</pre>`;
  };
  const verdict = (entry) => {
    if (!entry) return badge('ما انفحص', 'muted');
    if (entry.http_status && entry.http_status >= 200 && entry.http_status < 300 && !entry.error_code) {
      return badge('HTTP ' + entry.http_status, 'ok');
    }
    return badge('HTTP ' + (entry.http_status || '—') + (entry.error_code ? ' · ' + entry.error_code : ''), 'danger');
  };
  const errorLine = (entry) => {
    if (!entry || !entry.error_code) return '';
    const label = diag.codeLabel(entry.error_code);
    return `<div class="diag-err">خطأ <span class="mono">${e(String(entry.error_code))}</span>${label ? ' — ' + e(label) : ''}${
      entry.error_message ? '<div class="muted tiny">' + e(entry.error_message) + '</div>' : ''}</div>`;
  };
  const block = (title, entry, extra) => `<div class="diag-block">
      <div class="diag-head"><strong>${e(title)}</strong>${verdict(entry)}</div>
      ${entry ? `<div class="muted tiny">${e(stamp(entry.created_at))}${extra ? ' · ' + extra : ''}</div>` : '<div class="muted tiny">ما جرّبناه بعد.</div>'}
      ${errorLine(entry)}
      <details class="diag-raw"><summary>الرد الخام من Meta</summary>${raw(entry)}</details>
    </div>`;

  const lastId = (status && status.message_id) || (sent && sent.message_id) || '';
  const statusBody = status ? diag.parseRaw(status) : null;
  const statusText = statusBody && statusBody.status ? 'الحالة عند Meta: ' + statusBody.status : '';
  const probeBody = probe ? diag.parseRaw(probe) : null;
  const facts = probeBody ? [
    probeBody.display_phone_number ? 'الرقم: ' + probeBody.display_phone_number : '',
    probeBody.verified_name ? 'الاسم: ' + probeBody.verified_name : '',
    probeBody.quality_rating ? 'الجودة: ' + probeBody.quality_rating : '',
    probeBody.status ? 'الحالة: ' + probeBody.status : '',
  ].filter(Boolean).join(' · ') : '';

  return card({
    title: 'تشخيص واتساب',
    desc: 'كل نتيجة هنا هي رد Meta نفسه: رمز HTTP، ومع رمز الخطأ ونصه. ما فيه تخمين.',
    body: `<div class="diag-actions">
      <form method="post" action="${e(pages.link('/channels/whatsapp/check', scope))}">
        <button class="btn btn-sm" type="submit">افحص الاتصال</button>
      </form>
    </div>
    ${block('١) فحص الاتصال', probe, facts)}

    <form method="post" action="${e(pages.link('/channels/whatsapp/test-send', scope))}" class="diag-form">
      <div class="form-grid compact">
        ${field('رقم المستقبل (مع رمز الدولة)', `<input class="input input-ltr" dir="ltr" name="to" value="${e((sent && sent.recipient) || '')}" placeholder="201036701884">`)}
        ${field('نص الرسالة', input('text', 'رسالة تجريبية من منصة العيادة'))}
      </div>
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="submit">أرسل رسالة تجريبية</button></div>
    </form>
    ${block('٢) رسالة تجريبية', sent, sent && sent.message_id ? 'message id: ' + sent.message_id : '')}

    <form method="post" action="${e(pages.link('/channels/whatsapp/status', scope))}" class="diag-form">
      ${field('معرّف الرسالة (wamid...)', `<input class="input input-ltr mono" dir="ltr" name="message_id" value="${e(lastId)}" placeholder="wamid.HBgM...">`)}
      <div class="btn-row" style="margin-top:8px"><button class="btn btn-sm" type="submit">حالة آخر رسالة</button></div>
    </form>
    ${block('٣) حالة الرسالة عند Meta', status, statusText)}
    ${(row.provider || 'meta') === 'meta' ? metaCard(db, scope, row) : ''}`,
  });
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const list = channels.list(db, scope.businessId);
  const wa = list.find((row) => row.kind === 'whatsapp');
  const events = channels.events(db, scope.businessId, 8);

  // A channel counts as linked when it can actually send, not only when a
  // connection check was run: the credentials are the line.
  const linked = list.filter((row) => row.sendable).length;

  const otherCards = list.filter((row) => row.kind !== 'whatsapp').map((row) => `<div class="bot-channel">
    <div><strong>${e(row.label)}</strong><div class="muted">${e(row.note)}</div></div>
    <div class="btn-row">${statusBadge(row)}</div>
  </div>`).join('');

  // The one line a clinic pastes into its own site. It is the whole setup for the
  // website channel, so it lives here next to the other channels instead of in a
  // document nobody opens.
  const slug = (scope.business && scope.business.slug) || '';
  const snippet = slug
    ? `<script src="${BRAND.base}/widget.js" data-clinic="${slug}" defer></script>`
    : '';
  const webCard = card({
    title: 'شات الموقع',
    desc: 'سطر واحد في موقع العيادة، والمحادثة تفتح بنفس البوت',
    body: slug
      ? `<textarea class="in" dir="ltr" rows="4" style="font-size:12px" readonly onclick="this.select()">${e(snippet)}</textarea>
         <p class="muted tiny" style="margin:8px 0 0">الصفحة نفسها: <span class="mono" dir="ltr">${e(BRAND.base + '/w/' + slug)}</span> — اللينك يشتغل لما يكون فيه عنوان عام مضبوط.</p>`
      : '<p class="muted tiny" style="margin:0">ما فيه عنوان للعيادة بعد.</p>',
  });

  const eventList = events.map((row) => `<tr>
    <td class="mono">${e(whenAr(row.created_at))}</td>
    <td>${e(row.kind)}</td>
    <td>${e(row.detail || '')}</td>
  </tr>`);

  res.send(shell({
    title: 'القنوات',
    subtitle: scope.business ? scope.business.name : '',
    active: 'channels',
    nav: pages.nav(scope, 'channels'),
    userName: scope.name,
    body: `${flash(req)}
    ${inboundLine(db, scope.businessId, scope.business ? scope.business.timezone : null)}
    ${pages.switcher(scope, '/channels')}
    ${band([
      { label: 'واتساب', value: wa && wa.sendable ? (wa.connected ? 'مربوطة' : 'محفوظة، ما اتأكدنا') : 'غير مربوطة' },
      { label: 'قنوات مربوطة', value: String(linked) + ' من ' + String(list.length) },
      { label: 'آخر فحص', value: wa && wa.checked_at ? stamp(wa.checked_at) : '—' },
      { label: 'أحداث مسجلة', value: String(events.length) },
    ])}
    ${cols(
      `${whatsappCard(db, scope, wa, req)}
      ${wa && wa.provider === 'kapso' ? kapsoCard(db, scope, wa, req) : hookCard(db, scope, wa, req)}
      ${diagCard(db, scope, wa)}`,
      `${card({
        title: 'بقية القنوات',
        desc: 'نفس السجل، ونفس البوت — الربط يجي في مرحلة جاية',
        body: otherCards,
      })}
      ${webCard}
      ${panel({
        key: 'events',
        title: 'آخر أحداث القناة',
        summary: events.length ? events.length + ' حدث · آخرها ' + stamp(events[0].created_at) : 'ما فيه أحداث بعد',
        body: table(['الوقت', 'القناة', 'الحدث'], eventList, 'ما فيه أحداث بعد. جرّب المحاكي أو افحص الاتصال.'),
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
  if (!row || String(row.provider || 'meta') !== 'kapso') {
    return res.redirect(pages.link('/channels', scope, { err: 'التسجيل من هنا للقنوات اللي مزوّدها Kapso بس.' }));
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
  // Kapso's own words, never a guess: HTTP status, their code, their message.
  const why = [
    result.http ? 'HTTP ' + result.http : '',
    result.code != null ? 'خطأ ' + result.code : (result.codeText ? 'خطأ ' + result.codeText : ''),
    result.error || '',
  ].filter(Boolean).join(' · ');
  return res.redirect(pages.link('/channels', scope, {
    err: 'ما انسجل عند Kapso. ' + (why || 'ما رجع رد') + ' — تقدر تسجله يدوي من لوحة Kapso بالخطوات في نفس البطاقة.',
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
function stepState(step, current) {
  if (step.state === 'ok') return badge('تم', 'ok');
  if (step.state === 'fail') return badge('وقف', 'danger');
  if (step.state === 'skip') return badge('ما اتعملتش', 'muted');
  return step.key === current ? badge('الخطوة الجاية', 'gold') : badge('ما اتعملتش', 'muted');
}

function stepBlock(step, index, current) {
  const mark = step.state === 'todo' && current === step.key ? ' is-now' : '';
  return `<div class="diag-block${mark}">
    <div class="diag-head"><strong>${e(String(index + 1))}) ${e(step.title)}</strong>${stepState(step, current)}</div>
    <div class="muted tiny">${e(step.detail || '')}</div>
  </div>`;
}

function connectScreen(db, scope, req) {
  const st = connect.state(db, scope.businessId);
  const row = st.row || {};
  const emb = connect.embedded();
  const base = connect.baseOf(row, req);
  const current = (st.steps.find((step) => step.state !== 'ok') || {}).key || '';
  const next = st.steps.find((step) => step.state !== 'ok');

  const form = `<form method="post" action="${e(pages.link('/channels/connect/run', scope))}">
    <div class="form-grid">
      ${field('Phone number ID', `<input class="input input-ltr" dir="ltr" name="phone_number_id" value="${e(row.phone_number_id || '')}" placeholder="123456789012345" autocomplete="off">`, 'من Meta → WhatsApp → API Setup.')}
      ${field('WABA ID', `<input class="input input-ltr" dir="ltr" name="waba_id" value="${e(row.waba_id || '')}" placeholder="987654321098765" autocomplete="off">`, 'رقم حساب واتساب الأعمال نفسه.')}
      ${field('التوكن الدائم', `<input class="input input-ltr" dir="ltr" type="password" name="access_token" value="" autocomplete="new-password" placeholder="${row.hasToken ? 'محفوظ — سيبه فاضي' : 'EAAG...'}">`, 'ينحفظ مشفّر وما ينعرض تاني. التوكن المؤقت بتاع ٢٤ ساعة ما ينفعش — لازم System User token دائم.')}
      ${field('Verify token', `<input class="input input-ltr" dir="ltr" name="verify_token" value="${e(row.verify_token || connect.freshVerifyToken())}">`, 'مفتاح بنتفق عليه إحنا وميتا؛ المنصة بتولّده، وتلزقه في Meta → Configuration.')}
      ${field('المزوّد', select('provider', [{ value: 'meta', label: connect.PROVIDERS.meta }, { value: 'kapso', label: connect.PROVIDERS.kapso }], row.provider || 'meta'))}
      ${field('الرابط العام (HTTPS)', `<input class="input input-ltr" dir="ltr" name="public_base" value="${e(row.public_base || '')}" placeholder="${e(base || 'https://your-domain.com')}">`, 'الرابط اللي ميتا هتوصلك عليه. لازم HTTPS عام — localhost ما ينفعش.')}
      ${field('رقم جوالك للتجربة', `<input class="input input-ltr" dir="ltr" name="test_to" value="" placeholder="9665xxxxxxxx" autocomplete="off">`, 'اختياري. لو كتبته، بنبعت رسالة حقيقية من الرقم بعد الربط.')}
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn" type="submit">اربط الرقم</button>
      <span class="muted tiny">بنجرّب الخطوات الأربعة ورا بعض، وبنوقف عند أول واحدة ميتا ما قبلتهاش.</span>
    </div>
  </form>`;

  const embeddedCard = emb.ready
    ? card({
      title: 'ربط بضغطة من فيسبوك',
      desc: 'تسجل دخول بحساب ميتا، تختار العيادة والرقم، والباقي علينا — مش هتشوف توكن ولا معرّف.',
      body: `<div class="btn-row"><button class="btn" type="button" id="es-btn">اربط بحساب فيسبوك</button></div>
        <p class="muted tiny">بيانات الرقم بتوصل من ميتا نفسها بعد ما تختارها، وما بتتخزن عندنا غير مشفّرة.</p>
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
      title: 'ربط بضغطة من فيسبوك',
      desc: 'مش مفعّل على المنصة بعد.',
      body: `<p class="muted">الربط بضغطة زي بيلفوكس محتاج تطبيق ميتا واحد للمنصة: App ID و App secret و Embedded Signup configuration. لحد ما يتضبطوا في إعدادات السيرفر، العيادة تدخل البيانات تحت بإيدها — نفس النتيجة، بس بخطوات أكتر.</p>`,
    });

  return `${band([
    { label: 'الرقم', value: st.connected ? (row.display_phone || 'مربوط') : 'غير مربوط' },
    { label: 'الخطوة الجاية', value: next ? next.title : 'خلصنا' },
    { label: 'آخر فحص', value: row.checked_at ? stamp(row.checked_at) : '—' },
    { label: 'الرابط العام', value: metaHooks.isPublicHttps(metaHooks.callbackOf(base)) ? 'جاهز' : 'ناقص' },
  ])}
  ${cols(
    `${card({
      title: 'الربط في أربع خطوات',
      desc: 'الترتيب علينا: بيانات، توكن، ويب هوك، رسالة تجربة. كل خطوة بتتحقق من ميتا نفسها قبل ما تقول «تم».',
      actions: st.connected ? badge('مربوط', 'ok') : badge('ما كملناش', 'gold'),
      body: st.steps.map((step, i) => stepBlock(step, i, current)).join('') + '<div style="margin-top:14px">' + form + '</div>',
    })}`,
    `${embeddedCard}
    ${panel({
      key: 'where',
      title: 'من وين تجيب كل رقم',
      summary: 'خطوات ميتا بالترتيب',
      body: `<ol class="hook-steps">
        <li>افتح <span class="mono" dir="ltr">business.facebook.com</span> ← الإعدادات ← حسابات ← WhatsApp accounts.</li>
        <li>افتح حساب واتساب الأعمال بتاع العيادة. الرقم اللي في الرابط أو في «حساب واتساب» هو <strong>WABA ID</strong>.</li>
        <li>من <span class="mono" dir="ltr">WhatsApp → API Setup</span> خد <strong>Phone number ID</strong> بتاع الرقم.</li>
        <li>التوكن الدائم من <span class="mono" dir="ltr">Business settings → Users → System users</span>: اعمل System user، وادّيه صلاحية <span class="mono" dir="ltr">whatsapp_business_messaging</span>، وولّد توكن. التوكن المؤقت اللي في API Setup بينتهي بعد ٢٤ ساعة.</li>
        <li>الرقم لازم يكون متحقق منه في الحساب (Verified) ومستوى الجودة مش «مقيد».</li>
      </ol>
      <p class="muted tiny">لو الرقم لسه على حساب ميتا بتاع حد تاني، لازم يتحول للعيادة الأول — المنصة ما تقدرش تعمل ده بالنيابة.</p>`,
    })}`
  )}`;
}

router.get('/connect', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  res.send(shell({
    title: 'ربط رقم واتساب',
    subtitle: scope.business ? scope.business.name : '',
    active: 'channels',
    nav: pages.nav(scope, 'channels'),
    userName: scope.name,
    body: `${flash(req)}${inboundLine(db, scope.businessId, scope.business ? scope.business.timezone : null)}${pages.switcher(scope, '/channels')}${connectScreen(db, scope, req)}`,
  }));
});

function verdict(result) {
  const failed = result.steps.find((step) => step.state === 'fail');
  if (failed) return { err: failed.title + ': ' + failed.detail };
  const tested = result.steps.find((step) => step.key === 'test');
  if (tested && tested.state === 'ok') return { ok: 'الرقم اتربط، ورسالة التجربة خرجت من الرقم فعلاً.' };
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
