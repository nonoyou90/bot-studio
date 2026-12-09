'use strict';
// /billing — the subscription side. The owner sees every clinic, each clinic
// sees its own plan, usage against the limits, invoices and the manual
// activation. There is no payment form: online payment is not live yet and the
// page says that plainly.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, card, stat, badge, field, input, table, flash, stamp, whenAr, band, cols, panel, topTable } = require('../views/layout');
const staff = require('../lib/staff');
const plans = require('../lib/plans');
const tax = require('../lib/tax');
const pay = require('../lib/pay');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');
const say = (req, text) => i18n.t(i18n.langOf(req), text);

const router = express.Router();
router.use(staff.requireStaff);

const EVENT_LABEL = {
  plan_changed: 'تغيير خطة',
  invoice_issued: 'إصدار فاتورة',
  invoice_paid: 'سداد فاتورة',
  status_changed: 'تغيير الحالة',
};

const STATUS_BADGE = {
  trial: 'warn',
  active: 'ok',
  past_due: 'warn',
  suspended: 'danger',
  expired: 'danger',
};

// A stored timestamp in the language being read.
function whenIn(value, lang) {
  const text = String(value || '');
  if (lang !== 'en') return whenAr(value);
  const date = text.slice(0, 10);
  const time = text.slice(11, 16);
  // Two short lines beat one clipped one in a narrow invoice row.
  return i18n.dateEn(date, true) + (time ? '<div class="muted mono">' + i18n.timeEn(time) + '</div>' : '');
}

function money(value, lang) {
  return Number(value || 0).toLocaleString('en-US') + (lang === 'en' ? ' SAR' : ' ريال');
}

function bannerFor(state, T) {
  if (state.status === 'suspended') {
    return `<div class="flash flash-err">${e(T('الاشتراك موقوف، والردود متوقفة الآن على هذي العيادة. فعّل الاشتراك من الفواتير تحت.'))}</div>`;
  }
  if (state.status === 'expired') {
    return `<div class="flash flash-err">${e(T('انتهت فترة التجربة ({n} يوم)، والردود متوقفة. اختر خطة وفعّل أول فاتورة.').replace('{n}', String(plans.TRIAL_DAYS)))}</div>`;
  }
  if (state.status === 'past_due') {
    return `<div class="flash flash-err">${e(T('الفاتورة متأخرة. الردود شغالة في فترة السماح لحد {t}، وبعدها تتوقف.').replace('{t}', stamp(state.graceUntil)))}</div>`;
  }
  if (state.over.length) {
    // Each over-limit says how far over it is. A banner that names a limit the
    // cards do not show ("حسابات الفريق") reads as a bug, not a warning.
    const names = state.over.map((key) => {
      const label = T(plans.LIMIT_LABEL[key] || key);
      const used = state.used[key];
      const cap = state.limits[key];
      return used == null || cap == null ? label : label + ' ' + T('{a} من {b}').replace('{a}', String(used)).replace('{b}', String(cap));
    }).join(' · ');
    return `<div class="flash flash-err">${e(T('تجاوزت حدود الخطة: {list}. لازم ترقية الخطة، والردود تتوقف إذا تجاوزت المحادثات.').replace('{list}', names))}</div>`;
  }
  if (state.status === 'trial') {
    return `<div class="flash flash-ok">${e(T('تجربة مجانية — باقي {n} يوم، بدون بطاقة. الحدود أثناء التجربة: {c} محادثة و{k} قناة.')
      .replace('{n}', String(state.trialDaysLeft)).replace('{c}', String(state.limits.conversations)).replace('{k}', String(state.limits.channels)))}</div>`;
  }
  return '';
}

function usageTable(state, T) {
  const allowance = state.messageAllowance == null
    ? ' <span class="muted">' + e(T('(الحد ما انحدد)')) + '</span>'
    : ' ' + e(T('{a} من {b}').replace('{a}', '').replace('{b}', String(state.messageAllowance)).trim());
  const messagesRow = `<tr>
      <td>${e(T('الرسائل هذا الشهر'))}</td>
      <td>${e(String(state.used.messages))}${allowance}</td>
      <td>${state.messageAllowance == null
        ? badge(T('ما انحدد'), 'warn')
        : state.used.messages > state.messageAllowance ? badge(T('تجاوز'), 'danger') : badge(T('داخل الحد'), 'ok')}</td>
    </tr>`;
  const rows = messagesRow + Object.keys(plans.LIMIT_LABEL).map((key) => {
    const used = state.used[key] || 0;
    const limit = state.limits[key] || 0;
    const over = used > limit;
    return `<tr>
      <td>${e(T(plans.LIMIT_LABEL[key]))}</td>
      <td>${e(T('{a} من {b}').replace('{a}', String(used)).replace('{b}', String(limit)))}</td>
      <td>${over ? badge(T('تجاوز'), 'danger') : badge(T('داخل الحد'), 'ok')}</td>
    </tr>`;
  }).join('');
  return table([T('الحد'), T('المستخدم'), T('الحالة')], [rows]);
}

function planCards(state, scope, T, lang) {
  const rows = plans.PLANS.map((plan) => {
    const current = state.planKey === plan.key && state.status !== 'trial';
    return `<tr${current ? ' class="row-ok"' : ''}>
      <td><strong>${e(T(plan.name))}</strong><div class="muted">${e(T(plan.tagline))}</div></td>
      <td class="mono">${plan.price == null || plan.price === ''
        ? '<span class="muted">—</span>'
        : e(String(plan.price)) + ' <span class="muted">' + e(T('ريال / شهر')) + '</span>'}</td>
      <td class="mono">${e(String(plan.limits.conversations))}</td>
      <td class="mono">${e(String(plan.limits.channels))}</td>
      <td class="mono">${e(String(plan.limits.staff))}</td>
      <td>${current
        ? badge(T('خطتك الحالية'), 'ok')
        : `<form method="post" action="${e(pages.link('/billing/plan', scope))}">
            <input type="hidden" name="plan_key" value="${e(plan.key)}">
            <button class="btn btn-sm btn-ghost" type="submit">${e(T('حوّل لهذي'))}</button>
          </form>`}</td>
    </tr>`;
  });
  return table([T('الخطة'), T('السعر'), T('محادثات'), T('قنوات'), T('فريق'), ''], rows, T('ما فيه خطط.'))
    + '<p class="muted tiny">' + e(T('محادثات: عدد المحادثات في الشهر · قنوات: القنوات المربوطة · فريق: حسابات الفريق. السعر «—» يعني إنه ما تحدّد في لوحة المالك.')) + '</p>';
}

function invoiceRows(db, scope, state, opts, T, lang) {
  const options = opts || {};
  const rows = plans.invoices(db, state.businessId).map((row) => {
    const paid = row.status === 'paid';
    return `<tr>
      <td class="mono">${e(row.number)}</td>
      <td class="mono">${e(row.period_label || '')}</td>
      <td>${e(T(plans.planOf(row.plan_key).name))}</td>
      <td class="mono">${e(money(row.amount, lang))}</td>
      <td>${paid ? badge(T('مدفوعة'), 'ok') : badge(T('مستحقة'), 'warn')}
        ${row.reference ? `<div class="muted mono">${e(row.reference)}</div>` : ''}</td>
      <td class="mono">${lang === 'en' ? whenIn(row.paid_at || row.issued_at, lang) : e(whenIn(row.paid_at || row.issued_at, lang))}</td>
      <td>
        <a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing/invoice/' + row.id, scope))}" target="_blank" title="${e(T('عرض / طباعة'))}">${e(T('عرض الفاتورة'))}</a>
      </td>
    </tr>`;
  });
  const headers = [T('رقم الفاتورة'), T('الفترة'), T('الخطة'), T('المبلغ'), T('الحالة'), T('التاريخ'), ''];
  return topTable(headers, rows, T('ما فيه فواتير بعد. أصدر أول فاتورة من تحت.'),
    { limit: options.limit || 50, href: options.href, label: T('عرض كل الفواتير') });
}

// Recording a transfer needs a reference. It sits under the table instead of in
// the row, so an invoice stays one line wide however narrow the card gets.
function payLines(db, scope, state, T, lang) {
  if (!scope.isAdmin) return '';
  const open = plans.invoices(db, state.businessId).filter((row) => row.status !== 'paid').slice(0, 3);
  if (!open.length) return '';
  return open.map((row) => `<form class="pay-line" method="post" action="${e(pages.link('/billing/invoice/' + row.id + '/pay', scope))}">
      <span class="pay-ttl">${e(T('سداد'))} <bdi class="mono">${e(row.number)}</bdi> · ${e(money(row.amount, lang))}</span>
      <input class="input input-sm" type="text" name="reference" placeholder="${e(T('مرجع التحويل'))}" required>
      <button class="btn btn-sm" type="submit">${e(T('تسجيل السداد'))}</button>
    </form>`).join('');
}

router.get('/', (req, res) => {
  const lang = i18n.langOf(req);
  const T = (text) => i18n.t(lang, text);
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');

  const state = plans.state(db, scope.businessId);
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(scope.businessId);
  const gateway = pay.config();
  const seller = tax.settings(db);
  const history = plans.events(db, scope.businessId, 8);
  const showAllInvoices = String(req.query.all) === '1';

  const ownerBlock = scope.isAdmin ? card({
    title: T('نظرة المالك — كل العيادات'),
    desc: T('الخطة والحالة والاستخدام هذي المدة لكل عيادة. التفعيل يدوي: يتحوّل المبلغ وينسجّل مرجع التحويل.'),
    body: table(
      [T('العيادة'), T('الخطة'), T('الحالة'), T('المحادثات'), T('الفواتير المستحقة'), ''],
      plans.overview(db).map((row) => {
        const due = plans.invoices(db, row.businessId).filter((inv) => inv.status !== 'paid').length;
        const trouble = row.status === 'suspended' || row.status === 'expired' || row.over.length;
        return `<tr${trouble ? ' class="row-warn"' : ''}>
          <td>${e(row.business.name)}</td>
          <td>${e(T(row.plan.name))}</td>
          <td>${badge(T(row.label), STATUS_BADGE[row.status] || 'muted')}</td>
          <td>${e(T('{a} من {b}').replace('{a}', String(row.used.conversations)).replace('{b}', String(row.limits.conversations)))}</td>
          <td class="mono">${e(String(due))}</td>
          <td><a class="btn btn-sm btn-ghost" href="/billing?clinic=${row.business.id}">${e(T('افتح'))}</a></td>
        </tr>`;
      }),
      T('ما فيه عيادات.')
    ),
  }) : '';

  res.send(shell({
    lang,
    title: T('الاشتراك والفواتير'),
    subtitle: biz ? biz.name : '',
    active: 'billing',
    nav: pages.nav(scope, 'billing'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: `${flash(req)}
    ${pages.switcher(scope, '/billing')}
    ${bannerFor(state, T)}
    ${band([
      { label: T('الخطة'), value: T(state.plan.name) },
      { label: T('الحالة'), value: T(state.label) },
      { label: T('المحادثات'), value: T('{a} من {b}').replace('{a}', String(state.used.conversations)).replace('{b}', String(state.limits.conversations)) },
      { label: T('القنوات'), value: T('{a} من {b}').replace('{a}', String(state.used.channels)).replace('{b}', String(state.limits.channels)) },
      { label: T('الفريق'), value: T('{a} من {b}').replace('{a}', String(state.used.staff)).replace('{b}', String(state.limits.staff)) },
    ])}
    ${cols(
      `${card({
        title: T('الخطط'),
        desc: T('تغيير الخطة يطبّق الحدود الجديدة على طول، وينحفظ في السجل وتنزل فاتورة بالمبلغ الجديد.'),
        body: planCards(state, scope, T, lang),
      })}
      ${card({
        title: T('الفواتير'),
        desc: gateway.ready
          ? T('الدفع الإلكتروني متوصّل عبر ') + gateway.label + T('. الفاتورة فيها زر يطلّع رابط دفع، والتحويل اليدوي لسه شغال.')
          : T('الدفع الإلكتروني ما هو موصول بعد — التحويل يدوي ويسجّل مرجعه.'),
        actions: scope.isAdmin ? `<form method="post" action="${e(pages.link('/billing/invoice', scope))}"><button class="btn btn-sm btn-ghost" type="submit">${e(T('إصدار فاتورة مستحقة'))}</button></form>` : '',
        body: '<div class="tbl-inv">' + invoiceRows(db, scope, state, { limit: showAllInvoices ? 50 : 3, href: showAllInvoices ? undefined : pages.link('/billing', scope, { all: '1' }) }, T, lang) + '</div>' + payLines(db, scope, state, T, lang),
      })}`,
      `${panel({
        key: 'usage',
        title: T('حدود خطتك والاستخدام'),
        summary: T('{n} محادثة · {m} قناة').replace('{n}', String(state.used.conversations)).replace('{m}', String(state.used.channels)),
        body: `<p class="muted">${e(T('الحدود مطبّقة فعلًا: لو تعدّيت المحادثات، البوت يوقف ويقول للمريض إن الردود متوقفة مؤقتًا.'))}</p>${usageTable(state, T)}`,
      })}
      ${scope.isAdmin ? panel({
        key: 'seller',
        title: T('بيانات البائع على الفاتورة'),
        summary: seller.vatNumber ? T('رقم ضريبي محفوظ') : T('الرقم الضريبي ما انحدد'),
        body: `<p class="muted">${e(T('اللي بيطبع على كل فاتورة ضريبية: اسم المنصة النظامي، والرقم الضريبي، والعنوان، ونسبة الضريبة. اللي تسيبه فاضي بيتكتب «ما تحدد» — ما بنخترعش رقم.'))}</p>
        <form method="post" action="${e(pages.link('/billing/seller', scope))}" class="form-grid">
          ${field(T('الاسم النظامي'), `<input class="input" name="seller_name" value="${e(seller.sellerName)}" placeholder="${e(T('اسم الشركة كما هو في السجل'))}">`)}
          ${field(T('الرقم الضريبي'), `<input class="input input-ltr mono" dir="ltr" name="vat_number" value="${e(seller.vatNumber)}" placeholder="3xxxxxxxxxxxxx3">`)}
          ${field(T('العنوان'), `<input class="input" name="seller_address" value="${e(seller.address)}" placeholder="${e(T('المدينة، الحي، الشارع'))}">`)}
          ${field(T('نسبة الضريبة %'), `<input class="input input-ltr mono" dir="ltr" name="vat_rate" value="${e(String(seller.vatRate))}" inputmode="decimal">`, T('السعودية 15٪. غيّرها لو البيع من دولة تانية.'))}
          <div style="display:flex;align-items:end"><button class="btn btn-sm" type="submit">${e(T('حفظ بيانات الفاتورة'))}</button></div>
        </form>
        <p class="muted tiny">${e(T('المبالغ في الفواتير محفوظة شامل الضريبة، والصافي والضريبة بيتفكّوا منها على نفس النسبة.'))}</p>`,
      }) : ''}
      ${scope.isAdmin ? panel({
        key: 'owner',
        title: T('حالة الاشتراك (للمالك)'),
        summary: T('لتجربة الحالات — «متأخر» يعطي 7 أيام سماح'),
        body: `<form method="post" action="${e(pages.link('/billing/status', scope))}" class="form-grid">
        ${field(T('الحالة'), `<select class="input" name="status">
          ${[['trial', 'تجربة'], ['active', 'نشط'], ['past_due', 'متأخر'], ['suspended', 'موقوف']]
            .map(([k, v]) => `<option value="${k}"${state.status === k ? ' selected' : ''}>${e(T(v))}</option>`).join('')}
        </select>`)}
        <div style="display:flex;align-items:end"><button class="btn btn-sm" type="submit">${e(T('تحديث الحالة'))}</button></div>
      </form>`,
      }) : ''}
      ${panel({
        key: 'history',
        title: T('سجل الاشتراك'),
        summary: history.length ? T('{n} حركة · آخرها {t}').replace('{n}', String(history.length)).replace('{t}', stamp(history[0].created_at)) : T('ما فيه حركات بعد'),
        body: table([T('الوقت'), T('الحدث'), T('التفاصيل'), T('بواسطة')], history.map((row) => `<tr>
        <td class="mono">${lang === 'en' ? whenIn(row.created_at, lang) : e(whenIn(row.created_at, lang))}</td>
        <td>${e(T(EVENT_LABEL[row.kind] || row.kind))}</td>
        <td>${e(row.detail || '')}</td>
        <td>${e(row.actor || T('النظام'))}</td>
      </tr>`), T('ما فيه حركات بعد.')),
      })}
      ${ownerBlock}`
    )}`,
  }));
});

router.post('/plan', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = plans.setPlan(db, scope.businessId, String(req.body.plan_key || ''), scope.name || 'المالك');
  const back = pages.link('/billing', scope);
  if (!out) return res.redirect(back + (back.includes('?') ? '&' : '?') + 'err=' + encodeURIComponent(say(req, 'الخطة غير معروفة.')));
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent('تم التحويل لخطة ' + out.plan.name + '، والحدود تحدّثت الآن. فاتورة ' + out.invoice.number + ' نزلت مستحقة.'));
});

router.post('/invoice', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId || !scope.isAdmin) return res.redirect('/billing');
  const invoice = plans.createInvoice(db, scope.businessId, {});
  plans.recordEvent(db, scope.businessId, 'invoice_issued', 'إصدار ' + invoice.number, scope.name);
  const back = pages.link('/billing', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent('صدرت الفاتورة ' + invoice.number + '.'));
});

router.post('/invoice/:id/pay', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId) return res.redirect('/inbox/login');
  const out = plans.markPaid(db, scope.businessId, Number(req.params.id), String(req.body.reference || ''), scope.name || 'المالك');
  const back = pages.link('/billing', scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!out) return res.redirect(back + sep + 'err=' + encodeURIComponent(say(req, 'الفاتورة غير موجودة.')));
  res.redirect(back + sep + 'ok=' + encodeURIComponent('تم تسجيل سداد ' + out.invoice.number + '، والاشتراك نشط لـ30 يوم.'));
});

router.post('/status', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.businessId || !scope.isAdmin) return res.redirect('/billing');
  plans.setStatus(db, scope.businessId, String(req.body.status || ''), scope.name || 'المالك');
  const back = pages.link('/billing', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent(say(req, 'تم تحديث حالة الاشتراك.')));
});

// The invoice a clinic's accountant actually needs: the seller's VAT number,
// the net and the VAT split out of the amount charged, and the ZATCA QR that
// carries the same facts in a scannable form. The stored amount is what the
// clinic pays, so the split is derived from it and never re-added.
router.get('/invoice/:id', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(req.params.id));
  if (!invoice) return res.status(404).send('الفاتورة غير موجودة.');
  const allowed = scope.isAdmin || invoice.business_id === scope.businessId;
  if (!allowed) return res.status(403).send('ما لك صلاحية على هذي الفاتورة.');
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(invoice.business_id);
  const plan = plans.planOf(invoice.plan_key);
  const doc = tax.document(db, invoice, biz);
  const paid = invoice.status === 'paid';
  const gateway = pay.config();
  const sar = (value) => Number(value || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ريال';
  const seller = doc.seller;

  const payArea = paid
    ? `<div class="inv-note is-ok">مدفوعة${doc.reference ? ' — مرجع التحويل: ' + e(doc.reference) : ''}</div>`
    : `${gateway.ready ? `<form method="post" action="${e(pages.link('/billing/invoice/' + invoice.id + '/pay-link', scope))}" class="no-print" style="margin:0">
        <button class="btn btn-sm" type="submit">ادفع أونلاين عبر ${e(gateway.label)}</button>
      </form>` : ''}
      <div class="inv-note">الدفع الإلكتروني ${gateway.ready ? 'متوصّل عبر ' + e(gateway.label) : 'ما هو موصول بعد'} — تقدر تسدّد بتحويل بنكي ويسجّل مرجع التحويل في صفحة الاشتراك.</div>`;

  res.send(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(invoice.number)} · ${e(biz ? biz.name : '')}</title>
<style>
  /* No app stylesheet here: this page is a document, and the shell's layout
     rules (rail, page padding) pushed it off the paper. */
  html,body{margin:0;padding:0;background:#fff;color:#111;font-family:"Noto Kufi Arabic",system-ui,-apple-system,"Segoe UI",sans-serif}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;direction:ltr;display:inline-block}
  .muted{color:#6b7280}
  .tiny{font-size:12px}
  .btn{display:inline-block;border:0;border-radius:10px;background:#0f3d3e;color:#fff;padding:9px 14px;font:inherit;font-size:13px;cursor:pointer;text-decoration:none}
  .btn-ghost{background:#eef2f3;color:#0f3d3e}
  .inv{max-width:760px;margin:32px auto;padding:32px;border:1px solid #e3e6ee;border-radius:14px}
  .inv-head{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;margin-bottom:20px}
  .inv h1{font-size:20px;margin:0 0 6px}
  .inv .muted{color:#6b7280;font-size:13px}
  .inv .seller{line-height:1.9;font-size:13px}
  .inv .qr{text-align:center}
  .inv .qr svg{display:block;margin:0 auto 6px}
  .inv-parties{display:flex;gap:28px;justify-content:space-between;border-top:1px solid #e3e6ee;border-bottom:1px solid #e3e6ee;padding:14px 0;margin:14px 0}
  .inv table{width:100%;border-collapse:collapse;margin-top:8px}
  .inv th,.inv td{border-bottom:1px solid #e3e6ee;padding:10px 8px;text-align:right;font-size:14px}
  .inv-total{display:flex;justify-content:space-between;font-size:16px;font-weight:700;margin-top:14px;padding-top:12px;border-top:2px solid #111}
  .inv-line{display:flex;justify-content:space-between;font-size:14px;margin-top:6px}
  .inv-note{margin-top:14px;font-size:13px;color:#6b7280;background:#f6f7fb;border-radius:10px;padding:10px 12px}
  .inv-note.is-ok{color:#0a6b3d;background:#eaf7f0}
  .no-print{margin-top:22px;display:flex;gap:10px;flex-wrap:wrap}
  @media print{.no-print{display:none}.inv{border:0;margin:0;max-width:none}}
</style></head>
<body><div class="inv">
  <div class="inv-head">
    <div>
      <h1>فاتورة ضريبية</h1>
      <div class="seller">
        <strong>${e(seller.sellerName || 'Bot Studio')}</strong>
        <div class="muted">الرقم الضريبي: ${seller.vatNumber ? '<span class="mono" dir="ltr">' + e(seller.vatNumber) + '</span>' : 'ما انحدد'}</div>
        ${seller.address ? '<div class="muted">' + e(seller.address) + '</div>' : ''}
      </div>
    </div>
    <div class="qr">${doc.qrSvg}<div class="muted tiny">رمز الفاتورة الضريبية</div></div>
  </div>

  <div class="inv-parties">
    <div>
      <div class="muted">فاتورة رقم</div>
      <div class="mono">${e(doc.number)}</div>
      <div class="muted" style="margin-top:6px">التاريخ</div>
      <div class="mono">${e(doc.issued)}</div>
    </div>
    <div>
      <div class="muted">إلى</div>
      <strong>${e(doc.buyer.name)}</strong>
      <div class="muted">${e(doc.buyer.city)}${doc.buyer.phone ? ' · ' + e(doc.buyer.phone) : ''}</div>
      <div class="muted" style="margin-top:6px">الحالة: ${paid ? 'مدفوعة' : 'مستحقة'}</div>
    </div>
  </div>

  <table>
    <thead><tr><th>البيان</th><th>الفترة</th><th>قبل الضريبة</th><th>الضريبة</th><th>الإجمالي</th></tr></thead>
    <tbody><tr>
      <td>اشتراك الخطة ${e(plan.name)} — شهري</td>
      <td class="mono">${e(doc.period)}</td>
      <td class="mono">${e(sar(doc.split.net))}</td>
      <td class="mono">${e(sar(doc.split.vat))}</td>
      <td class="mono">${e(sar(doc.split.total))}</td>
    </tr></tbody>
  </table>

  <div class="inv-line"><span class="muted">المجموع قبل الضريبة</span><span class="mono">${e(sar(doc.split.net))}</span></div>
  <div class="inv-line"><span class="muted">ضريبة القيمة المضافة (${e(String(doc.split.rate))}%)</span><span class="mono">${e(sar(doc.split.vat))}</span></div>
  <div class="inv-total"><span>الإجمالي شامل الضريبة</span><span class="mono">${e(sar(doc.split.total))}</span></div>

  ${payArea}
  <div class="no-print">
    <button class="btn btn-sm" onclick="window.print()">طباعة / حفظ PDF</button>
    <a class="btn btn-sm btn-ghost" href="${e(pages.link('/billing', scope))}">رجوع للاشتراك</a>
  </div>
</div></body></html>`);
});

// A clinic asked for a card payment: the gateway is one call, and whatever it
// answers is what the person sees — no pretending a link was made.
router.post('/invoice/:id/pay-link', async (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(Number(req.params.id));
  const back = pages.link('/billing', scope);
  const sep = back.includes('?') ? '&' : '?';
  if (!invoice || !(scope.isAdmin || invoice.business_id === scope.businessId)) {
    return res.redirect(back + sep + 'err=' + encodeURIComponent('الفاتورة غير موجودة.'));
  }
  if (invoice.status === 'paid') {
    return res.redirect(back + sep + 'ok=' + encodeURIComponent('الفاتورة مدفوعة أصلًا.'));
  }
  const out = await pay.createLink(invoice, { description: 'اشتراك ' + invoice.number });
  if (!out.ok) {
    return res.redirect(back + sep + 'err=' + encodeURIComponent(out.error || 'ما قدرنا نعمل رابط دفع.'));
  }
  plans.recordEvent(db, invoice.business_id, 'payment_link', 'رابط دفع ' + invoice.number + ' عبر ' + out.label, scope.name || '');
  return res.redirect(out.url);
});

// Who is selling. Owner-only, and blank stays blank: the invoice prints «ما
// تحدد» rather than a number nobody entered.
router.post('/seller', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope || !scope.isAdmin) return res.redirect('/billing');
  tax.save(db, req.body);
  const back = pages.link('/billing', scope);
  res.redirect(back + (back.includes('?') ? '&' : '?') + 'ok=' + encodeURIComponent('تم حفظ بيانات البائع على الفاتورة.'));
});

module.exports = router;
