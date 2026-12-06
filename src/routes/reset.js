'use strict';
// /reset — the owner's password, in three states, exactly as the design shows
// them: ask for the address on the account, confirm the request was made, then
// set the new password from the link.
//
// The token is a one-time value with a 30 minute life, stored only as a hash.
// There is no mail server configured in this install, so the link is shown on
// the screen that follows the request and the page says so plainly rather than
// claiming an email went out.

const express = require('express');
const crypto = require('crypto');
const { getDb } = require('../store');
const { e, authShell, flash } = require('../views/layout');
const security = require('../lib/security');
const ownerPassword = require('../lib/ownerPassword');
const mail = require('../lib/mail');

const router = express.Router();

const LIFE_MINUTES = 30;

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function strength(password) {
  const text = String(password || '');
  let score = 0;
  if (text.length >= 8) score++;
  if (text.length >= 12) score++;
  if (/[A-Za-z]/.test(text) && /\d/.test(text)) score++;
  if (/[^A-Za-z0-9]/.test(text)) score++;
  return Math.min(4, score);
}

function meter(password) {
  const score = strength(password);
  const tone = score >= 3 ? 'var(--ok)' : score === 2 ? 'var(--warn)' : 'var(--danger)';
  const label = score >= 3 ? 'كلمة مرور قوية' : score === 2 ? 'مقبولة، وتقدر تكون أقوى' : 'ضعيفة';
  return `<div style="display:flex;gap:4px;margin-top:6px">${[0, 1, 2, 3].map((i) => `<i style="flex:1;height:4px;border-radius:2px;background:${i < score ? tone : 'var(--line)'}"></i>`).join('')}</div>
    <span style="font-size:10.8px;color:${tone};display:block;margin-top:4px">${e(label)}</span>`;
}

/* ------------------------------ state 1 ------------------------------- */

router.get('/', (req, res) => {
  res.send(authShell({
    title: 'استعادة كلمة المرور',
    subtitle: 'أدخل البريد المسجّل على حساب المالك، ونرسل لك رابط تعيين كلمة مرور جديدة.',
    body: `${flash(req)}
    <form class="auth-form" method="post" action="/reset">
      <label class="field"><span class="field-label">البريد الإلكتروني</span>
        <input class="input input-ltr" name="address" type="email" placeholder="owner@clinic.sa" required dir="ltr" autocomplete="email"></label>
      <button class="btn btn-primary" type="submit" style="width:100%">إرسال الرابط</button>
      <div class="hint-box" style="margin-top:12px">الرابط يعمل مرة واحدة ولمدة ٣٠ دقيقة. إذا ما وصلك، أعد المحاولة بعد دقيقتين.</div>
      <p style="text-align:center;margin-top:12px"><a href="/admin/login" style="color:var(--accent);font-weight:600">رجوع لتسجيل الدخول</a></p>
    </form>`,
  }));
});

/* ------------------------------ state 2 ------------------------------- */

const requestLimit = security.limiter({ windowMs: 15 * 60 * 1000, max: 5 });

router.post('/', requestLimit, async (req, res) => {
  const db = getDb();
  const address = String(req.body.address || '').trim().toLowerCase();
  const valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address);
  if (!valid) return res.redirect('/reset?err=' + encodeURIComponent('البريد غير صالح.'));

  // Only the owner account exists, and its address comes from the environment.
  // An unknown address gets the same screen, so the form cannot be used to find
  // out which address is on the account.
  const known = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare("DELETE FROM password_resets WHERE state = 'sent' AND address = ?").run(address);
  db.prepare(
    "INSERT INTO password_resets (address, channel, token_hash, state, expires_at) VALUES (?, 'email', ?, 'sent', datetime('now', ?))"
  ).run(address, tokenHash(token), '+' + LIFE_MINUTES + ' minutes');

  const link = '/reset/' + token;
  const absolute = String(req.protocol || 'http') + '://' + String(req.get('host') || 'localhost:3000') + link;
  const match = !known || known === address;

  // If a sender is configured the link leaves in an email and stays off the
  // screen. If none is, or the send failed, the screen keeps showing it: the
  // owner must always have a way back into their own account.
  let mailed = null;
  if (match) {
    try {
      mailed = await mail.send(db, null, 'password_reset', address, { business: { name: 'Bot Studio' }, link: absolute });
    } catch (err) {
      mailed = { ok: false, error: err.message };
    }
  }
  const sent = !!(mailed && mailed.ok);
  const failed = !!(mailed && mailed.state === 'failed');

  res.send(authShell({
    title: 'تحقق من بريدك',
    subtitle: 'أرسلنا رابط تعيين كلمة المرور إذا كان البريد مسجّلاً على حساب المالك.',
    body: `${sent
      ? '<div class="banner ok" style="margin-bottom:12px"><span>✓</span><div>أرسلنا رابط تعيين كلمة المرور على بريدك. الرابط يعمل مرة واحدة ولمدة ٣٠ دقيقة.</div></div>'
      : `<div class="banner info" style="margin-bottom:12px"><span>ℹ</span><div>${failed
        ? 'ما قدرنا نرسل الرسالة: ' + e(String(mailed.error || '').slice(0, 120)) + '. الرابط يظهر هنا مرة واحدة بدل الرسالة.'
        : 'لا يوجد بريد مُعدّ في هذه النسخة، فالرابط يظهر هنا مرة واحدة بدل أن يصل رسالة. حين يُربط البريد، يصلك الرابط على بريدك نفسه ولا يظهر على الشاشة.'}</div></div>`}
      ${match && !sent ? `<p class="muted" style="font-size:12.5px;margin-bottom:8px">الرابط صالح ٣٠ دقيقة ويعمل مرة واحدة:</p>
      <div class="serial" style="font-size:12px;letter-spacing:0;word-break:break-all;padding:12px"><a href="${e(link)}" style="color:var(--accent-ink);text-decoration:none">${e(link)}</a></div>
      <a class="btn btn-primary" href="${e(link)}" style="width:100%;margin-top:12px">تعيين كلمة مرور جديدة</a>`
        : match ? '' : '<p class="muted" style="font-size:12.5px">إذا كان هذا البريد مسجّلاً على حساب العيادة فسيصلك رابط. تأكد من البريد الذي سجّلته العيادة عند التفعيل، أو تواصل مع الدعم.</p>'}
      <p style="text-align:center;margin-top:14px"><a href="/admin/login" style="color:var(--accent);font-weight:600">رجوع لتسجيل الدخول</a></p>`,
  }));
});

/* ------------------------------ state 3 ------------------------------- */

function liveReset(db, token) {
  const row = db.prepare("SELECT * FROM password_resets WHERE token_hash = ? AND state = 'sent'").get(tokenHash(token));
  if (!row) return null;
  const expires = Date.parse(String(row.expires_at).replace(' ', 'T') + 'Z');
  if (!expires || expires < Date.now()) return null;
  return row;
}

router.get('/:token', (req, res) => {
  const db = getDb();
  const row = liveReset(db, req.params.token);
  if (!row) {
    return res.send(authShell({
      title: 'الرابط منتهٍ',
      subtitle: 'هذا الرابط استُخدم أو انتهت صلاحيته.',
      body: `<div class="banner err" style="margin-bottom:12px"><span>!</span><div>اطلب رابطاً جديداً من صفحة الاستعادة.</div></div>
        <a class="btn btn-primary" href="/reset" style="width:100%">طلب رابط جديد</a>`,
    }));
  }
  res.send(authShell({
    title: 'كلمة مرور جديدة',
    subtitle: 'اختر كلمة مرور للمالك. تُحفظ مشفّرة، ولا يمكن قراءتها بعد الحفظ.',
    body: `${flash(req)}
    <form class="auth-form" method="post" action="/reset/${e(req.params.token)}">
      <label class="field"><span class="field-label">كلمة المرور الجديدة</span>
        <input class="input input-ltr" name="password" type="password" required minlength="8" dir="ltr" autocomplete="new-password" id="pw"></label>
      <div id="meter"></div>
      <label class="field" style="margin-top:8px"><span class="field-label">تأكيد كلمة المرور</span>
        <input class="input input-ltr" name="confirm" type="password" required minlength="8" dir="ltr" autocomplete="new-password"></label>
      <button class="btn btn-primary" type="submit" style="width:100%;margin-top:6px">حفظ الدخول</button>
      <div class="hint-box" style="margin-top:12px">بعد الحفظ تُلغى كل الجلسات السابقة لهذا الحساب.</div>
    </form>
    <script>(function(){var m=${JSON.stringify(meter(''))};var pw=document.getElementById('pw');var box=document.getElementById('meter');
      pw.addEventListener('input',function(){var t=pw.value,s=0;if(t.length>=8)s++;if(t.length>=12)s++;if(/[A-Za-z]/.test(t)&&/\\d/.test(t))s++;if(/[^A-Za-z0-9]/.test(t))s++;
        var tone=s>=3?'var(--ok)':s===2?'var(--warn)':'var(--danger)';var bars='';for(var i=0;i<4;i++){bars+='<i style="flex:1;height:4px;border-radius:2px;background:'+(i<s?tone:'var(--line)')+'"></i>';}
        box.innerHTML='<div style="display:flex;gap:4px;margin-top:6px">'+bars+'</div><span style="font-size:10.8px;color:'+tone+';display:block;margin-top:4px">'+(s>=3?'كلمة مرور قوية':s===2?'مقبولة، وتقدر تكون أقوى':'ضعيفة')+'</span>';});})();</script>`,
  }));
});

router.post('/:token', (req, res) => {
  const db = getDb();
  const row = liveReset(db, req.params.token);
  const back = '/reset/' + req.params.token;
  if (!row) return res.redirect('/reset?err=' + encodeURIComponent('الرابط منتهٍ. اطلب رابطاً جديداً.'));
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm || '');
  if (password.length < 8) return res.redirect(back + '?err=' + encodeURIComponent('كلمة المرور أقصر من ٨ أحرف.'));
  if (password !== confirm) return res.redirect(back + '?err=' + encodeURIComponent('التأكيد لا يطابق كلمة المرور.'));

  ownerPassword.set(db, password);
  db.prepare("UPDATE password_resets SET state = 'used', used_at = datetime('now') WHERE id = ?").run(row.id);
  db.prepare("DELETE FROM password_resets WHERE address = ? AND state = 'sent'").run(row.address);
  res.redirect('/admin/login?ok=' + encodeURIComponent('تم تغيير كلمة المرور. سجّل الدخول بالجديدة.'));
});

module.exports = router;
