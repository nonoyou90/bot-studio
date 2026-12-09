'use strict';
// Onboarding from the clinic's own website: paste the link, we read it, the
// model drafts the clinic, the owner reviews every field, then the clinic is
// created with its services, prices, hours and doctors.

const express = require('express');
const i18n = require('../lib/i18n');
const { getDb } = require('../store');
const { makeSerial, slugify } = require('../db');
const { e, shell, card, badge, field, input, select, timeAr, table, flash, navLink, ICON } = require('../views/layout');
const { AR_WEEKDAYS } = require('../lib/time');
const llm = require('../lib/llm');
const sitefetch = require('../lib/sitefetch');
const extract = require('../lib/extract');
const model = require('../lib/model');

const router = express.Router();

const MAX_SERVICES = 30;
const MAX_DOCTORS = 12;

const TIMEZONES = [
  { value: 'Asia/Riyadh', label: 'الرياض (السعودية)' },
  { value: 'Asia/Jeddah', label: 'جدة (السعودية)' },
  { value: 'Asia/Dubai', label: 'دبي (الإمارات)' },
  { value: 'Asia/Kuwait', label: 'الكويت' },
  { value: 'Asia/Qatar', label: 'قطر' },
  { value: 'Asia/Bahrain', label: 'البحرين' },
  { value: 'Asia/Muscat', label: 'مسقط (عمان)' },
  { value: 'Africa/Cairo', label: 'القاهرة (مصر)' },
];
const CURRENCIES = ['SAR', 'AED', 'EGP'];
const TIMEZONE_BY_CURRENCY = { SAR: 'Asia/Riyadh', AED: 'Asia/Dubai', EGP: 'Africa/Cairo' };

const NAV = (active) => [
  navLink('/admin', 'لوحة التحكم', active === 'home', ICON.grid),
  navLink('/onboarding', 'تهيئة من موقعك', active === 'onboarding', ICON.plus),
  navLink('/admin/clinics/new', 'إضافة عيادة يدويًا', active === 'new', ICON.plus),
  navLink('/chat', 'تجربة المحادثة', false, ICON.chat),
].join('');

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  res.redirect('/admin/login');
}

const MISSING = 'غير موجود';

function missingBadge(isMissing) {
  return isMissing ? ` <span class="badge badge-muted">${MISSING}</span>` : ' <span class="badge badge-ok">مقروء من الموقع</span>';
}

function valueOrEmpty(value) {
  return value == null || value === '' ? '' : String(value);
}

function errorMessage(err) {
  const code = String((err && err.message) || err || '');
  if (code === 'url_missing') return 'اكتب رابط الموقع أول.';
  if (code === 'url_invalid') return 'الرابط غير صحيح. اكتبه زي https://example.com';
  if (code === 'url_private') return 'هذا رابط داخلي أو محلي، وما نقدر نقرأه.';
  if (code === 'timeout') return 'الموقع تأخر في الرد. جرّب مرة ثانية أو افتح الرابط بنفسك وتأكد إنه شغال.';
  if (code === 'not_html') return 'الرابط ما هو صفحة موقع (ممكن يكون ملف أو صورة).';
  if (/^http_4\d\d$/.test(code)) return `الموقع رجّع خطأ (${code.replace('http_', '')}). تأكد من الرابط.`;
  if (/^http_5\d\d$/.test(code)) return 'موقع العيادة فيه مشكلة حاليًا. جرّب بعد شوي.';
  if (code === 'no_provider') return 'قراءة الموقع تحتاج مفتاح ذكاء اصطناعي.';
  if (code === 'model_bad_json') return 'الموديل ما رجّع بيانات مفهومة. جرّب مرة ثانية، أو أضف العيادة يدويًا.';
  if (/^llm_http_/.test(code)) return 'خدمة الذكاء الاصطناعي ما ردت. تأكد من المفتاح والاتصال وجرّب مرة ثانية.';
  return 'صار خطأ غير متوقع: ' + code.slice(0, 160);
}

/* ---------------- step 1: the link ---------------- */

router.get('/', requireAdmin, (req, res) => {
  const configured = llm.getConfig().configured;
  const body = `${flash(req)}
  <div class="grid grid-2">
    ${card({
      title: 'اقرأ بيانات عيادتك من موقعك',
      desc: 'الصق رابط موقع العيادة، ونقرأ الخدمات والأسعار والدوام والدكاترة، وبعدها تراجعها بنفسك قبل ما ننشئ العيادة.',
      body: configured
        ? `<form method="post" action="/onboarding/scan" class="grid grid-2">
            ${field('رابط الموقع', input('url', '', { placeholder: 'https://clinic-example.com', required: true }), 'الصفحة الرئيسية، ونتصرف باقي صفحات الخدمات والأسعار.')}
            <div class="btn-row"><button class="btn" type="submit">اقرأ الموقع</button>
              <a class="btn btn-ghost" href="/admin/clinics/new">أضفها يدويًا بدل كذا</a></div>
          </form>`
        : `<div class="notice notice-warn">
            <strong>قراءة الموقع تحتاج مفتاح ذكاء اصطناعي.</strong>
            <p>من غير مفتاح ما نقدر نقرأ الموقع ولا نستخرج منه الأسعار. البوت نفسه شغال عادي بالردود الجاهزة.</p>
            <p>حط المفتاح في ملف <span class="mono">.env</span> (شوف <span class="mono">.env.example</span>) وأعد التشغيل، أو أضف العيادة يدويًا من هنا.</p>
            <p><a class="btn btn-ghost" href="/admin/clinics/new">إضافة عيادة يدويًا</a></p>
          </div>`,
    })}
    ${card({
      title: 'كيف تشتغل؟',
      desc: '',
      body: `<ol class="steps">
        <li>نفتح رابط موقعك، ونتصرف صفحات الخدمات والأسعار والأطباء لو موجودة.</li>
        <li>الموديل يستخرج الاسم والمدينة والجوال والعنوان والدوام والخدمات وأسعارها والدكاترة.</li>
        <li>أي شي الموقع ما كتبه بوضوح يظهر لك <strong>${MISSING}</strong>، وما نعبيه بالتخمين.</li>
        <li>تعدّل اللي تبغاه، وبعدها ننشئ العيادة وتبدأ البوت يجاوب من بياناتها فورًا.</li>
      </ol>`,
    })}
  </div>`;
  res.send(shell({
    lang: i18n.langOf(req),
    title: 'تهيئة من موقع العيادة',
    subtitle: 'نقرأ موقعك بدل ما تكتب كل شي بيدك',
    active: 'onboarding',
    nav: NAV('onboarding'),
    userName: 'مالك المنصة',
    actions: `<span class="badge ${configured ? 'badge-ok' : 'badge-muted'}">المحرك: ${e(llm.statusLabel())}</span>`,
    body,
  }));
});

/* ---------------- step 2: read the site and draft ---------------- */

router.post('/scan', requireAdmin, async (req, res) => {
  const configured = llm.getConfig().configured;
  if (!configured) {
    return res.redirect('/onboarding?err=' + encodeURIComponent('قراءة الموقع تحتاج مفتاح ذكاء اصطناعي.'));
  }

  let url = '';
  let site = null;
  let draft = null;
  try {
    url = sitefetch.normaliseUrl(req.body.url);
    site = await sitefetch.gatherSite(url);
    // A clinic being created has no id yet, so this one counts against the
    // platform's own bucket: it is still a model call, and it still has a cap.
    const provider = model.providerForPlatform(getDb());
    if (!provider) {
      return res.redirect('/onboarding?err=' + encodeURIComponent('سقف استخدام الموديل اليومي خلص. تقدر تكمل الإعداد يدويًا، أو تجرب بكرة.'));
    }
    draft = await extract.extractClinic(provider, site.text);
  } catch (err) {
    console.error('[onboarding] scan failed:', (err && err.message) || err);
    return res.status(200).send(scanErrorPage(req, req.body.url, errorMessage(err)));
  }

  res.send(reviewPage(draft, site, i18n.langOf(req)));
});

function scanErrorPage(req, url, message) {
  return shell({
    lang: i18n.langOf(req),
    title: 'ما قدرنا نقرأ الموقع',
    subtitle: url ? String(url).slice(0, 120) : '',
    active: 'onboarding',
    nav: NAV('onboarding'),
    userName: 'مالك المنصة',
    body: `<div class="notice notice-warn"><strong>${e(message)}</strong></div>
    ${card({
      title: 'جرّب كذا',
      desc: '',
      body: `<ul class="steps">
        <li>تأكد إن الرابط يفتح في المتصفح.</li>
        <li>جرّب رابط الصفحة الرئيسية بدون أي شي بعده.</li>
        <li>لو الموقع يحمي نفسه من القراءة الآلية، أضف العيادة يدويًا.</li>
      </ul>
      <div class="btn-row">
        <a class="btn" href="/onboarding">رجوع</a>
        <a class="btn btn-ghost" href="/admin/clinics/new">إضافة عيادة يدويًا</a>
      </div>`,
    })}`,
  });
}

function servicesRows(services) {
  const rows = [];
  const list = services.slice(0, MAX_SERVICES);
  const total = Math.min(MAX_SERVICES, list.length + 4);
  for (let i = 0; i < total; i++) {
    const item = list[i] || { name: '', price: null, duration_minutes: null };
    const price = item.price == null ? '' : String(item.price);
    const duration = item.duration_minutes == null ? '' : String(item.duration_minutes);
    rows.push(`<tr>
      <td><input class="input" name="s_name_${i}" value="${e(valueOrEmpty(item.name))}" placeholder="${i === list.length ? 'أضف خدمة' : ''}"></td>
      <td><input class="input mono" name="s_price_${i}" value="${e(price)}" inputmode="decimal" placeholder="${item.name && item.price == null ? MISSING : ''}"></td>
      <td><input class="input mono" name="s_duration_${i}" value="${e(duration)}" inputmode="numeric" placeholder="${item.name && item.duration_minutes == null ? MISSING : '30'}"></td>
    </tr>`);
  }
  return rows.join('');
}

function doctorsRows(doctors) {
  const rows = [];
  const list = doctors.slice(0, MAX_DOCTORS);
  const total = Math.min(MAX_DOCTORS, list.length + 2);
  for (let i = 0; i < total; i++) {
    const item = list[i] || { name: '', specialty: '' };
    rows.push(`<tr>
      <td><input class="input" name="d_name_${i}" value="${e(valueOrEmpty(item.name))}" placeholder="${i === list.length ? 'أضف دكتور' : ''}"></td>
      <td><input class="input" name="d_specialty_${i}" value="${e(valueOrEmpty(item.specialty))}"></td>
    </tr>`);
  }
  return rows.join('');
}

function hoursGrid(hours) {
  const byDay = new Map();
  for (const h of hours) byDay.set(h.weekday, h);
  const rows = [];
  for (let wd = 0; wd < 7; wd++) {
    const item = byDay.get(wd);
    rows.push(`<div class="hours-row">
      <label class="check"><input type="checkbox" name="on_${wd}" value="1"${item ? ' checked' : ''}><span class="day">${AR_WEEKDAYS[wd]}</span></label>
      ${timeAr('start_' + wd, item ? item.open : '09:00')}
      ${timeAr('end_' + wd, item ? item.close : '17:00')}
    </div>`);
  }
  return `<div class="hours-grid">
    <div class="hours-row hours-head"><span></span><span>من</span><span>إلى</span></div>
    ${rows.join('')}
  </div>`;
}

function reviewPage(draft, site, lang) {
  const priceCount = draft.services.filter((s) => s.price != null).length;
  const summary = [
    `${draft.services.length} خدمة`,
    priceCount ? `${priceCount} منها بسعر من الموقع` : 'بدون أسعار في الموقع',
    `${draft.doctors.length} دكتور`,
    draft.hours.length ? `${draft.hours.length} ${i18n.arNoun(draft.hours.length, 'day')} دوام` : 'الدوام غير مذكور',
  ].join(' · ');

  const warnings = draft.warnings.length
    ? `<div class="notice notice-warn"><strong>انتبه لهذي النقاط:</strong><ul class="steps">${draft.warnings.map((w) => `<li>${e(w)}</li>`).join('')}</ul></div>`
    : '';

  const missingHours = draft.missing.hours
    ? `<div class="notice notice-warn"><strong>ما لقينا أوقات الدوام مكتوبة في الموقع.</strong> بدون دوام البوت ما يقدر يحجز مواعيد. حدد الأيام والأوقات تحت قبل الحفظ.</div>`
    : '';

  const noPrices = draft.services.length && draft.missing.prices
    ? `<div class="notice notice-warn"><strong>الموقع ما فيه أسعار.</strong> الخدمات بتنزل موقوفة (بدون سعر) لحد ما تحط أسعارها، عشان البوت ما يقول للعميل سعر غلط.</div>`
    : '';

  const currency = draft.currency || 'SAR';
  const timezone = TIMEZONE_BY_CURRENCY[currency] || 'Asia/Riyadh';

  const body = `${warnings}${missingHours}${noPrices}
  <form method="post" action="/onboarding/create">
    <input type="hidden" name="source_url" value="${e(site.startUrl)}">
    ${card({
      title: 'هل هذا نشاطك؟',
      desc: `قرأنا ${site.pages.length} صفحة من موقعك: ${summary}`,
      actions: `<a class="btn btn-sm btn-ghost" href="${e(site.startUrl)}" target="_blank" rel="noopener">فتح الموقع</a>`,
      body: `<div class="grid grid-2">
        ${field('اسم العيادة' + (draft.missing.name ? ` (${MISSING})` : ''), input('name', draft.name || '', { placeholder: MISSING, required: true }))}
        ${field('المدينة' + (draft.missing.city ? ` (${MISSING})` : ''), input('city', draft.city || '', { placeholder: MISSING }))}
        ${field('العنوان' + (draft.missing.address ? ` (${MISSING})` : ''), input('address', draft.address || '', { placeholder: MISSING }))}
        ${field('الجوال' + (draft.missing.phone ? ` (${MISSING})` : ''), input('phone', draft.phone || '', { placeholder: MISSING }))}
        ${field('العملة', select('currency', CURRENCIES.map((c) => ({ value: c, label: c })), currency))}
        ${field('توقيت العيادة', select('timezone', TIMEZONES, timezone))}
      </div>
      <p class="muted">الصفحات اللي قريناها: ${site.pages.map((p) => `<span class="mono">${e(p.url)}</span>`).join(' · ')}</p>`,
    })}
    ${card({
      title: 'الخدمات والأسعار',
      desc: 'السعر والمدة من الموقع فقط. أي سعر فاضي اكتبه بنفسك أو سيبه فاضي (بينزل موقوف). المدة الفاضية نستخدم لها 30 دقيقة.',
      body: `<div class="table-wrap"><table class="table">
        <thead><tr><th>الخدمة</th><th>السعر</th><th>المدة (دقيقة)</th></tr></thead>
        <tbody>${servicesRows(draft.services)}</tbody>
      </table></div>`,
    })}
    ${card({
      title: 'أوقات الدوام',
      desc: 'نفس الدوام بيتطبق على كل الدكاترة. تعدّلها لكل دكتور من صفحة العيادة بعد الحفظ.',
      body: hoursGrid(draft.hours),
    })}
    ${card({
      title: 'الدكاترة',
      desc: draft.missing.doctors ? 'الموقع ما ذكر أسماء دكاترة. لو سبتها فاضية ننشئ "فريق العيادة".' : 'الأسماء زي ما هي في الموقع.',
      body: `<div class="table-wrap"><table class="table">
        <thead><tr><th>الاسم</th><th>التخصص</th></tr></thead>
        <tbody>${doctorsRows(draft.doctors)}</tbody>
      </table></div>`,
    })}
    <div class="btn-row" style="margin-top:16px">
      <button class="btn" type="submit">أنشئ العيادة</button>
      <a class="btn btn-ghost" href="/onboarding">إلغاء</a>
    </div>
  </form>`;
  return shell({
    lang,
    title: 'مراجعة بيانات الموقع',
    subtitle: 'عدّل أي شي قبل الحفظ',
    active: 'onboarding',
    nav: NAV('onboarding'),
    userName: 'مالك المنصة',
    body,
  });
}

/* ---------------- step 3: create the clinic ---------------- */

router.post('/create', requireAdmin, (req, res) => {
  const db = getDb();
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    return res.redirect('/onboarding?err=' + encodeURIComponent('اسم العيادة مطلوب.'));
  }

  let slug = slugify(name);
  if (!/[a-z0-9]/.test(slug)) slug = 'clinic-' + Math.floor(1000 + Math.random() * 9000);
  if (db.prepare('SELECT 1 FROM businesses WHERE slug = ?').get(slug)) {
    slug = slug + '-' + Math.floor(Math.random() * 900 + 100);
  }
  const serial = makeSerial(db);
  const currency = CURRENCIES.includes(b.currency) ? b.currency : 'SAR';
  const timezone = TIMEZONES.some((t) => t.value === b.timezone) ? b.timezone : (TIMEZONE_BY_CURRENCY[currency] || 'Asia/Riyadh');

  const info = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name, greeting)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    name, slug, String(b.city || '').trim() || null, String(b.address || '').trim() || null,
    String(b.phone || '').trim() || null, String(b.phone || '').trim() || null,
    timezone, currency, serial, 'سارة', null
  );
  const businessId = info.lastInsertRowid;

  // services
  const addService = db.prepare(
    'INSERT INTO services (business_id, name, price, duration_minutes, active, sort) VALUES (?, ?, ?, ?, ?, ?)'
  );
  let sort = 0;
  let createdServices = 0;
  let pausedServices = 0;
  for (let i = 0; i < MAX_SERVICES; i++) {
    const serviceName = String(b[`s_name_${i}`] || '').trim();
    if (!serviceName) continue;
    const rawPrice = String(b[`s_price_${i}`] || '').replace(/[^\d.]/g, '');
    const price = rawPrice ? Number(rawPrice) : null;
    const rawDuration = String(b[`s_duration_${i}`] || '').replace(/[^\d]/g, '');
    const duration = rawDuration ? Number(rawDuration) : 30;
    const hasPrice = Number.isFinite(price) && price > 0;
    // A service with no price is created paused, so the bot never quotes 0.
    addService.run(businessId, serviceName, hasPrice ? price : 0, duration > 0 ? duration : 30, hasPrice ? 1 : 0, sort++);
    createdServices++;
    if (!hasPrice) pausedServices++;
  }

  // hours, applied to every doctor below
  const hourRows = [];
  for (let wd = 0; wd < 7; wd++) {
    if (!b[`on_${wd}`]) continue;
    const start = String(b[`start_${wd}`] || '').trim();
    const end = String(b[`end_${wd}`] || '').trim();
    if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start >= end) continue;
    hourRows.push({ weekday: wd, start, end });
  }

  // doctors (one default doctor when the site listed none)
  const doctorNames = [];
  for (let i = 0; i < MAX_DOCTORS; i++) {
    const doctorName = String(b[`d_name_${i}`] || '').trim();
    if (!doctorName) continue;
    doctorNames.push({ name: doctorName, specialty: String(b[`d_specialty_${i}`] || '').trim() || null });
  }
  if (!doctorNames.length) doctorNames.push({ name: 'فريق العيادة', specialty: null });

  const addDoctor = db.prepare('INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)');
  const addHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (const doctor of doctorNames) {
    const doctorId = addDoctor.run(businessId, doctor.name, doctor.specialty).lastInsertRowid;
    for (const row of hourRows) addHours.run(doctorId, row.weekday, row.start, row.end);
  }

  const phone = String(b.phone || '').trim();
  if (phone) {
    db.prepare('INSERT INTO staff_contacts (business_id, name, phone) VALUES (?, ?, ?)')
      .run(businessId, 'الاستقبال', phone);
  }

  const parts = [`تم إنشاء العيادة من موقعها. الرقم التسلسلي ${serial}`, `${createdServices} خدمة`, `${doctorNames.length} دكتور`];
  if (pausedServices) parts.push(`${pausedServices} خدمة موقوفة لأن الموقع ما ذكر سعرها`);
  if (!hourRows.length) parts.push('ما فيه أوقات دوام — أضفها وإلا ما يقدر البوت يحجز');
  res.redirect(`/admin/clinics/${businessId}?ok=` + encodeURIComponent(parts.join(' · ')));
});

module.exports = router;
