'use strict';
// /a/<token> — the patient's own page for one appointment.
//
// No login, no app: the link that came with the confirmation opens the
// appointment, and from there the patient cancels it or moves it to another free
// slot with the same doctor. Every change is a POST, so a link preview or a mail
// scanner that opens the page changes nothing, and the page itself carries its
// own CSS because it is read on a phone in a messaging app's browser.
const express = require('express');
const { getDb } = require('../store');
const bookingLib = require('../lib/booking');
const manage = require('../lib/manage');
const consent = require('../lib/consent');
const security = require('../lib/security');
const { formatDateAr, formatTimeAr, AR_WEEKDAYS, AR_MONTHS, weekdayOf } = require('../lib/time');

const router = express.Router();
const limit = security.limiter({ windowMs: 10 * 60 * 1000, max: 120 });
router.use(limit);

function e(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const CSS = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#f4f6f7;color:#111827;
    font-family:"Noto Kufi Arabic",system-ui,-apple-system,"Segoe UI",sans-serif}
  .wrap{max-width:520px;margin:0 auto;padding:18px 16px 40px}
  .clinic{display:flex;align-items:center;gap:10px;margin:6px 0 18px}
  .mark{width:40px;height:40px;border-radius:12px;background:#0f3d3e;color:#fff;
    display:flex;align-items:center;justify-content:center;font-weight:700;font-size:17px;flex:none}
  .clinic b{display:block;font-size:15px;line-height:1.5}
  .clinic span{display:block;color:#6b7280;font-size:12px}
  .card{background:#fff;border:1px solid #e5e9ee;border-radius:16px;padding:18px 16px}
  h1{font-size:17px;margin:0 0 14px;font-weight:700}
  .when{background:#f0f7f6;border-radius:14px;padding:14px 16px;margin-bottom:16px}
  .when .d{font-size:15px;color:#0f3d3e;font-weight:700}
  /* The digits read left to right, the word after them (ص/م) reads to their
     left the way Arabic puts it: two spans, one flex row, never one string. */
  .when .t{display:flex;justify-content:flex-start;align-items:baseline;gap:6px;margin-top:2px}
  /* Arabic-Indic digits in a monospace stack come out as empty boxes: the mono
     faces on a phone have no 0-9. The time reads in the page's own font, the
     same one the date above it is set in. */
  .when .hm{font-size:30px;font-weight:700;color:#0f3d3e;direction:ltr;letter-spacing:1px;
    font-family:inherit}
  .when .mer{font-size:15px;font-weight:600;color:#0f3d3e}
  .phone{display:block;text-align:center;border:1px solid #e5e9ee;border-radius:12px;
    padding:12px;margin-top:10px;text-decoration:none;color:#0f3d3e;font-weight:600}
  ul.facts{list-style:none;margin:0 0 16px;padding:0}
  ul.facts li{display:flex;justify-content:space-between;gap:12px;padding:10px 2px;
    border-bottom:1px solid #eef1f4;font-size:14px}
  ul.facts li:last-child{border-bottom:0}
  ul.facts span{color:#6b7280}
  ul.facts b{font-weight:600}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;direction:ltr;display:inline-block}
  .note{border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.8;margin:0 0 16px;
    background:#f6f7fb;color:#374151}
  .note.ok{background:#eaf7f0;color:#0a6b3d}
  .note.warn{background:#fdf4e7;color:#8a5a12}
  .actions{display:flex;flex-direction:column;gap:10px;margin-top:6px}
  .consent{margin-top:18px;padding-top:16px;border-top:1px solid #eef1f4}
  .consent .ask{font-size:14px;font-weight:600;margin:0 0 6px}
  .consent .small{font-size:12px;color:#6b7280;line-height:1.8;margin:0 0 12px}
  .consent .note{margin:0 0 10px}
  .consent .btn{width:100%}
  .btn{display:block;text-align:center;border:0;border-radius:12px;background:#0f3d3e;color:#fff;
    padding:14px;font:inherit;font-size:15px;font-weight:600;cursor:pointer;text-decoration:none}
  .btn.ghost{background:#eef2f3;color:#0f3d3e}
  .btn.danger{background:#b42318}
  .muted{color:#6b7280;font-size:13px;line-height:1.8}
  .foot{margin-top:18px;text-align:center;color:#9aa3ad;font-size:12px}
  .days{display:flex;gap:8px;overflow-x:auto;padding:2px 0 12px;-webkit-overflow-scrolling:touch}
  .day{flex:none;border:1px solid #e5e9ee;background:#fff;border-radius:12px;padding:8px 12px;
    font-size:12px;color:#374151;text-decoration:none;text-align:center;min-width:74px}
  .day.on{border-color:#0f3d3e;background:#0f3d3e;color:#fff}
  .day b{display:block;font-size:13px;margin-bottom:2px}
  .slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:8px;margin:4px 0 16px}
  .slot{position:relative}
  .slot input{position:absolute;opacity:0;width:1px;height:1px}
  .slot span{display:block;text-align:center;border:1px solid #e5e9ee;border-radius:10px;
    padding:11px 6px;font-size:14px;direction:ltr;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace;cursor:pointer;background:#fff}
  .slot input:checked + span{border-color:#0f3d3e;background:#0f3d3e;color:#fff}
  .slot input:focus-visible + span{outline:2px solid #0f3d3e;outline-offset:2px}
`;

function page(title, inner) {
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${e(title)}</title>
<style>${CSS}</style></head>
<body><div class="wrap">${inner}</div></body></html>`;
}

function clinicHead(biz) {
  return `<div class="clinic">
    <div class="mark">${e(String(biz.name || '').slice(0, 1))}</div>
    <div><b>${e(biz.name || '')}</b><span>${e(biz.city || '')}</span></div>
  </div>`;
}

// One numeral system on the line, and the one the patient already met: the
// confirmation message in their WhatsApp prints the date and the time in these
// digits. Arabic-Indic digits here would be correct Arabic and still read as
// "10" for "١٥" in most faces, because ٥ is drawn as a closed loop.
function stamp(row) {
  return formatDateAr(String(row.start_at).slice(0, 10)) + ' · ' + formatTimeAr(String(row.start_at).slice(11, 16));
}

// The clinic's own number, only when it saved one.
function contactLine(biz) {
  const phone = String(biz.phone || biz.whatsapp || '').trim();
  if (!phone) return '';
  const digits = phone.replace(/[^\d+]/g, '');
  // The number sits on its own line: inside an Arabic sentence the full stop
  // lands next to it and the number reads like a decimal.
  return `<p class="muted">تحتاج موعد ثاني أو عندك استفسار؟ كلّم العيادة.</p>
    <a class="phone" href="tel:${e(digits)}"><span class="mono">${e(phone)}</span></a>`;
}

// "10:00 ص" as the digits on their own, then the word: one string with both
// reads wrong once the digits are pinned to left-to-right.
function timeBlock(hhmm) {
  const text = formatTimeAr(hhmm);
  const cut = text.lastIndexOf(' ');
  const digits = cut > 0 ? text.slice(0, cut) : text;
  const word = cut > 0 ? text.slice(cut + 1) : '';
  return `<div class="t"><span class="hm">${e(digits)}</span>${word ? `<span class="mer">${e(word)}</span>` : ''}</div>`;
}

function notFound(res) {
  return res.status(404).send(page('الرابط غير صالح', `${clinicHead({ name: 'الموعد' })}
    <div class="card"><h1>الرابط غير صالح</h1>
    <p class="muted">هذا الرابط ما يفتح موعدًا. تأكد إنك فتحت آخر رابط وصلك من العيادة، أو كلّم العيادة مباشرة.</p></div>`));
}

// The appointment as the patient reads it, plus whatever it is still possible to
// do with it right now.
// The patient's own yes. It is a button, not a box that comes already ticked:
// the page asks, the patient presses, and the appointment is the evidence. The
// same page takes the yes back, because a withdrawal that needs a phone call is
// a withdrawal the clinic can quietly not hear.
function consentBlock(db, biz, row, token) {
  const st = consent.state(db, biz.id, row.patient_phone);
  const covering = st.state === consent.GRANTED && (st.scope === 'marketing' || st.scope === 'both');
  const base = '/a/' + token + '/consent';
  if (covering) {
    return `<div class="consent">
      <div class="note ok">موافق إن ${e(biz.name || 'العيادة')} تبعتلك عروضها ورسائلها التسويقية على واتساب.</div>
      <form method="post" action="${e(base)}">
        <input type="hidden" name="marketing" value="no">
        <button class="btn ghost" type="submit">ما أبي الرسائل التسويقية</button>
      </form>
    </div>`;
  }
  return `<div class="consent">
    <p class="ask">تحب توصلك عروض ${e(biz.name || 'العيادة')} ورسائلها التسويقية على واتساب؟</p>
    <p class="small">هذي غير رسائل الموعد والتذكير، وهي اختيارية. تقدر توقفها في أي وقت من نفس الصفحة.</p>
    <form method="post" action="${e(base)}">
      <input type="hidden" name="marketing" value="yes">
      <button class="btn ghost" type="submit">أيوه، ابعتوا لي</button>
    </form>
  </div>`;
}

function appointmentPage(db, biz, row, token, flash, quiet) {
  const window = manage.changeWindow(biz, row);
  const base = '/a/' + token;
  const bits = [];

  if (flash === 'moved') {
    bits.push('<div class="note ok">تم تغيير موعدك ✓ — هذا هو الموعد الجديد.</div>');
  } else if (flash === 'cancelled') {
    bits.push(quiet
      ? '<div class="note ok">ألغينا موعدك ✓ — والعيادة بتأكد لك الإلغاء.</div>'
      : '<div class="note ok">تم إلغاء موعدك ✓ — ووصلك تأكيد الإلغاء على واتساب.</div>');
  }

  if (flash === 'marketing_yes') {
    bits.push('<div class="note ok">سجّلنا موافقتك على الرسائل التسويقية ✓</div>');
  } else if (flash === 'marketing_no') {
    bits.push('<div class="note ok">أوقفنا الرسائل التسويقية، وما بتوصلك بعد اليوم.</div>');
  }

  if (row.status === 'pending') {
    bits.push('<div class="note warn">العيادة مقفلة وقت الحجز، وموظف الاستقبال يثبّت لك الموعد أول ما يفتح.</div>');
  } else if (row.status === 'cancelled') {
    bits.push('<div class="note">هذا الموعد ملغي.</div>');
  } else if (row.status === 'completed') {
    bits.push('<div class="note">هذا الموعد انتهى.</div>');
  } else if (row.status === 'no_show') {
    bits.push('<div class="note">مسجّل عند العيادة إن الموعد ما حضر له أحد.</div>');
  } else if (window.reason === 'past') {
    bits.push('<div class="note">هذا الموعد مضى.</div>');
  } else if (window.reason === 'cutoff') {
    bits.push(`<div class="note">ما بقي وقت كافي لتغيير الموعد من هنا (التغيير يتوقف قبل الموعد بـ ${e(String(window.cutoff))} دقيقة). كلّم العيادة.</div>`);
  }

  const actions = [];
  if (window.open) {
    actions.push(`<a class="btn" href="${e(base + '/move')}">غيّر الموعد</a>`);
    actions.push(`<a class="btn ghost" href="${e(base + '/cancel')}">ألغِ الموعد</a>`);
  }

  return page('موعدك في ' + (biz.name || 'العيادة'), `${clinicHead(biz)}
    <div class="card">
      <h1>موعدك</h1>
      <div class="when">
        <div class="d">${e(formatDateAr(String(row.start_at).slice(0, 10)))}</div>
        ${timeBlock(String(row.start_at).slice(11, 16))}
      </div>
      <ul class="facts">
        <li><span>الخدمة</span><b>${e(row.service_name)}</b></li>
        <li><span>الطبيب</span><b>${e(row.doctor_name)}</b></li>
        <li><span>باسم</span><b>${e(row.patient_name)}</b></li>
        <li><span>رقم الحجز</span><b class="mono">${e(String(row.id))}</b></li>
      </ul>
      ${bits.join('')}
      ${actions.length ? `<div class="actions">${actions.join('')}</div>` : contactLine(biz)}
      ${consentBlock(db, biz, row, token)}
    </div>
    <div class="foot">${e(biz.name || '')}</div>`);
}

function cancelPage(db, biz, row, token) {
  return page('إلغاء الموعد', `${clinicHead(biz)}
    <div class="card">
      <h1>إلغاء الموعد</h1>
      <div class="when">
        <div class="d">${e(formatDateAr(String(row.start_at).slice(0, 10)))}</div>
        ${timeBlock(String(row.start_at).slice(11, 16))}
      </div>
      <p class="muted">لو ألغيت، الموعد يرجع للعيادة وما تقدر ترجّعه من هنا. تقدر تحجز وقت ثاني بالتواصل مع العيادة.</p>
      <form method="post" action="${e('/a/' + token + '/cancel')}">
        <div class="actions">
          <button class="btn danger" type="submit">نعم، ألغِ الموعد</button>
          <a class="btn ghost" href="${e('/a/' + token)}">رجوع</a>
        </div>
      </form>
      ${contactLine(biz)}
    </div>`);
}

function movePage(db, biz, row, token, wanted, err) {
  const days = bookingLib.nextOpenDays(db, {
    businessId: row.business_id, doctorId: row.doctor_id,
    durationMinutes: row.duration || 30, count: 7,
  });
  if (!days.length) {
    return page('وقت ثاني', `${clinicHead(biz)}
      <div class="card"><h1>وقت ثاني</h1>
      <div class="note">ما فيه أوقات فاضية قريبة عند ${e(row.doctor_name)}.</div>
      ${contactLine(biz)}
      <div class="actions"><a class="btn ghost" href="${e('/a/' + token)}">رجوع</a></div></div>`);
  }
  const chosen = days.find((d) => d.date === wanted) || days[0];
  const chips = days.map((d) => {
    const [, month, day] = d.date.split('-').map(Number);
    return `<a class="day${d.date === chosen.date ? ' on' : ''}" href="${e('/a/' + token + '/move?d=' + d.date)}">
      <b>${e(AR_WEEKDAYS[weekdayOf(d.date)])}</b> ${e(day + ' ' + AR_MONTHS[month - 1])}</a>`;
  }).join('');
  // A patient reads 6:00 ص, not 06:00. The same clock the rest of her page uses.
  const slots = chosen.slots.map((s) => `<label class="slot">
      <input type="radio" name="time" value="${e(s.time)}" required>
      <span>${e(formatTimeAr(s.time))}</span></label>`).join('');

  return page('وقت ثاني', `${clinicHead(biz)}
    <div class="card">
      <h1>اختر وقت ثاني</h1>
      <p class="muted">موعدك الحالي: ${e(stamp(row))} مع ${e(row.doctor_name)}.</p>
      ${err ? `<div class="note warn">${e(err)}</div>` : ''}
      <div class="days">${chips}</div>
      <form method="post" action="${e('/a/' + token + '/move')}">
        <input type="hidden" name="date" value="${e(chosen.date)}">
        <div class="slots">${slots}</div>
        <div class="actions">
          <button class="btn" type="submit">أكّد الموعد الجديد</button>
          <a class="btn ghost" href="${e('/a/' + token)}">رجوع</a>
        </div>
      </form>
    </div>`);
}

router.get('/:token', (req, res) => {
  const db = getDb();
  const row = manage.find(db, req.params.token);
  if (!row) return notFound(res);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return notFound(res);
  const flash = ['moved', 'cancelled', 'marketing_yes', 'marketing_no'].includes(String(req.query.done || ''))
    ? String(req.query.done) : '';
  const quiet = String(req.query.quiet || '') === '1';
  res.send(appointmentPage(db, biz, row, req.params.token, flash, quiet));
});

router.get('/:token/cancel', (req, res) => {
  const db = getDb();
  const row = manage.find(db, req.params.token);
  if (!row) return notFound(res);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return notFound(res);
  const window = manage.changeWindow(biz, row);
  if (!window.open) return res.redirect(303, '/a/' + req.params.token);
  res.send(cancelPage(db, biz, row, req.params.token));
});

router.post('/:token/cancel', async (req, res) => {
  const db = getDb();
  const row = manage.find(db, req.params.token);
  if (!row) return notFound(res);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return notFound(res);
  const window = manage.changeWindow(biz, row);
  if (!window.open) return res.redirect(303, '/a/' + req.params.token);
  // The patient's own cancellation goes through the same door as the desk's:
  // the clinic is told, the record keeps who cancelled, and the freed slot is
  // offered to whoever is waiting for one.
  const out = bookingLib.cancelBooking(db, row.id, row.business_id, {
    by: 'المريض من رابط التأكيد', reason: 'طلب المريض من صفحة الموعد',
  });
  if (!out.ok) return res.redirect(303, '/a/' + req.params.token);
  // The page already says it. The WhatsApp message is the copy the patient keeps,
  // and it only goes out while the 24-hour window is open.
  let reached = false;
  try {
    const told = await bookingLib.tellPatient(db, row, bookingLib.changeMessage(db, row, 'cancelled'));
    reached = Boolean(told && told.ok);
    if (!reached) console.error('[manage] cancel message did not reach the phone:', told && told.error);
  } catch (err) {
    console.error('[manage] cancel message failed:', err.message);
  }
  // The patient must always be told something. When WhatsApp will not take the
  // line (no approved template, or the 24-hour window closed), the page says
  // the clinic will confirm, so a silent cancel never happens.
  res.redirect(303, '/a/' + req.params.token + '?done=cancelled' + (reached ? '' : '&quiet=1'));
});

// Consent is not an appointment change, so the change window does not apply: a
// patient can say yes or take it back the moment they open the link, before the
// appointment or after it.
router.post('/:token/consent', (req, res) => {
  const db = getDb();
  const row = manage.find(db, req.params.token);
  if (!row) return notFound(res);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return notFound(res);
  const wanted = String(req.body.marketing || '');
  const evidence = { businessId: row.business_id, phone: row.patient_phone, scope: consent.SCOPE.marketing,
    source: 'appointment_link', note: 'صفحة الموعد ' + row.id };
  if (wanted === 'yes') consent.grant(db, evidence);
  else if (wanted === 'no') consent.withdraw(db, evidence);
  else return res.redirect(303, '/a/' + req.params.token);
  res.redirect(303, '/a/' + req.params.token + '?done=' + (wanted === 'yes' ? 'marketing_yes' : 'marketing_no'));
});

router.get('/:token/move', (req, res) => {
  const db = getDb();
  const row = manage.find(db, req.params.token);
  if (!row) return notFound(res);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return notFound(res);
  const window = manage.changeWindow(biz, row);
  if (!window.open) return res.redirect(303, '/a/' + req.params.token);
  const err = String(req.query.err || '').slice(0, 200);
  res.send(movePage(db, biz, row, req.params.token, String(req.query.d || ''), err));
});

router.post('/:token/move', async (req, res) => {
  const db = getDb();
  const row = manage.find(db, req.params.token);
  if (!row) return notFound(res);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(row.business_id);
  if (!biz) return notFound(res);
  const window = manage.changeWindow(biz, row);
  if (!window.open) return res.redirect(303, '/a/' + req.params.token);
  const date = String(req.body.date || '');
  const time = String(req.body.time || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return res.redirect(303, '/a/' + req.params.token + '/move?err=' + encodeURIComponent('اختر وقتًا من القائمة.'));
  }
  const out = bookingLib.rescheduleBooking(db, {
    businessId: row.business_id, bookingId: row.id, date, time,
    by: 'المريض من رابط التأكيد', reason: 'طلب المريض من صفحة الموعد',
  });
  if (!out.ok) {
    const message = out.error === 'slot_unavailable' || out.error === 'slot_taken'
      ? 'هذا الوقت انحجز قبل ما تأكده. اختر وقتًا ثاني.'
      : 'ما قدرنا نغيّر الموعد. اختر وقتًا ثاني أو كلّم العيادة.';
    return res.redirect(303, '/a/' + req.params.token + '/move?d=' + encodeURIComponent(date) + '&err=' + encodeURIComponent(message));
  }
  try {
    await bookingLib.tellPatient(db, out.booking, bookingLib.changeMessage(db, out.booking, 'moved'));
  } catch (err) {
    console.error('[manage] move message failed:', err.message);
  }
  res.redirect(303, '/a/' + req.params.token + '?done=moved');
});

module.exports = router;
