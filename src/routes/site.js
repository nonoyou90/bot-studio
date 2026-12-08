'use strict';
// The public site: the pages a clinic reads before it ever sees the panel.
//
// Content rule for this whole file: a line may only say what the product does
// today. A clinic can now open its own account at /signup on the trial the
// product already defines, so that claim is allowed here; card payment,
// Instagram, voice and English are still real gaps (see the gap inventory), and
// a marketing page that promises them is a refund waiting.
//
// Every screenshot under /assets/site is a real capture of this app.

const express = require('express');
const { getDb } = require('../store');
const { e } = require('../views/layout');
const { siteShell, shot, ctaBand } = require('../views/site');
const { BRAND } = require('../lib/brand');
const plans = require('../lib/plans');
const security = require('../lib/security');

const router = express.Router();

const LIMIT_LABEL = {
  conversations: 'محادثة شهريًا',
  channels: 'قناة',
  staff: 'حساب فريق',
  knowledge: 'قاعدة معرفة',
  automations: 'أتمتة',
};

function page(opts) {
  return siteShell(opts);
}

function money(value) {
  return Number(value || 0).toLocaleString('en-US');
}

/* ------------------------------------------------------------------ home -- */

const STEPS = [
  ['تعطينا بيانات عيادتك', 'الخدمات وأسعارها ومدة كل خدمة، دوام كل دكتور، أيام الإجازات، وأرقام الاستقبال اللي تبي التحويل عليها.'],
  ['نضبط البوت على رقمك', 'نربط رقم العيادة على واتساب بزنس، ونضبط البوت على بياناتك. تجرّبه من المعاينة قبل ما يشتغل للمرضى.'],
  ['يشتغل، وفريقك يتابع', 'البوت يرد ويحجز من نفسه، والمحادثات اللي تحتاج تدخل إنسان توصل لفريقك في نفس اللوحة.'],
];

const CAPS = [
  ['الأسعار من قائمتك', 'البوت ما يخترع سعر ولا خدمة. كل رقم يقوله مأخوذ من خدمة مسجلة عندك بسعرها ومدتها.'],
  ['مواعيد حقيقية', 'الوقت يتحسب من دوام الدكتور ومدة الخدمة، وأيام الإجازة تتقفل. الحجز على نفس الوقت مرفوض من قاعدة البيانات نفسها.'],
  ['تحويل لموظف', 'لما ما يعرف الجواب أو المريض طلب إنسان، يوصلك الطلب مع آخر الرسائل ورقم تتواصل عليه.'],
  ['كل شي في لوحة وحدة', 'المحادثات والحجوزات والمرضى وتقرير شهري، كلها في لوحة العيادة بدل ما تكون موزعة على جوالات الفريق.'],
];

const FAQ_HOME = [
  ['هل أحتاج رقم واتساب جديد؟', 'نستخدم رقم العيادة على واتساب بزنس، وتجهيز الرقم جزء من الإعداد ونسويه معك. ما نبيع أرقام ولا نشتغل على رقم شخصي.'],
  ['وش يصير لو البوت ما عرف الجواب؟', 'ما يخمّن. يقول للمريض إنه بيحوّله لموظف، ويوصلك الطلب في المحادثات مع آخر الرسائل ورقم تتواصل عليه.'],
  ['يشتغل خارج أوقات الدوام؟', 'أيوه. تقدر تحدد يرد على المريض أو يحوّله لفريقك، وأي يوم إجازة للعيادة أو لدكتور يتقفل تلقائي.'],
  ['يقدر يحجز فعليًا ولا يوصلني الطلب؟', 'يحجز فعليًا: يختار الدكتور والوقت من الدوام الحقيقي، ويسجّل الحجز في اللوحة، والوقت المحجوز يختفي من العروض فورًا.'],
  ['بيانات عيادتي وبيانات المرضى وين تروح؟', 'في قاعدة بيانات المنصة، وكل عيادة تشوف بياناتها بس. التفاصيل كاملة في صفحة الخصوصية.'],
];

const FAQ_MORE = [
  ['هل البوت يجاوب بأسلوبنا؟', 'تختار اسم البوت والأسلوب واللهجة وطول الرد، وتكتب رسالة الترحيب بنفسك إذا تبي.'],
  ['وش يصير إذا زادت المحادثات عن الخطة؟', 'البوت يوقف الردود الجديدة إلى أن ترقّي الخطة، والمحادثات والحجوزات القديمة تبقى في اللوحة.'],
  ['كيف أدفع؟', 'بتحويل بنكي، وتصدر فاتورة على كل دورة. ما فيه دفع بالبطاقة من الموقع.'],
];

function faqList(items) {
  return `<div class="mk-faq">${items
    .map(([q, a]) => `<div class="mk-faq-item"><h3>${e(q)}</h3><p>${e(a)}</p></div>`)
    .join('')}</div>`;
}

// The plans the product actually bills, with the amounts the platform owner set.
// An unset amount is shown as unset: the marketing page does not invent a price.
function publicPlans() {
  const db = require('../store').getDb();
  return plans.planRows(db).map((row) => Object.assign({}, plans.planOf(row.key), {
    name: row.name,
    price: row.price_monthly,
    messageAllowance: row.message_allowance,
  }));
}

function planCard(plan, opts) {
  const o = opts || {};
  const limits = Object.keys(plan.limits).map((key) =>
    `<li><b>${money(plan.limits[key])}</b> ${e(LIMIT_LABEL[key] || key)}</li>`
  ).join('');
  const features = (plan.features || []).map((line) => `<li>${e(line)}</li>`).join('');
  return `<div class="mk-plan${o.featured ? ' is-featured' : ''}">
    ${o.featured ? '<span class="mk-plan-tag">الأكثر طلبًا</span>' : ''}
    <h3>${e(plan.name)}</h3>
    <p class="mk-plan-tag-line">${e(plan.tagline || '')}</p>
    ${plan.price == null
      // No price on a public page until the owner sets one: a number here is a
      // promise the platform has to keep.
      ? '<p class="mk-plan-note">الأسعار تحدد لكل عيادة على حدة — تواصل معنا.</p>'
      : `<div class="mk-plan-price"><b>${money(plan.price)}</b><span>ريال / شهريًا</span></div>`}
    <ul class="mk-plan-limits">${limits}</ul>
    <ul class="mk-plan-features">${features}</ul>
    <a class="btn${o.featured ? '' : ' btn-ghost'}" href="/start">أبغى ${e(plan.name)}</a>
  </div>`;
}

router.get('/', (req, res) => {
  const steps = STEPS.map(([title, line], i) => `<div class="mk-step">
      <span class="mk-step-n">${i + 1}</span>
      <h3>${e(title)}</h3>
      <p>${e(line)}</p>
    </div>`).join('');
  const caps = CAPS.map(([title, line]) => `<div class="mk-card">
      <h3>${e(title)}</h3>
      <p>${e(line)}</p>
    </div>`).join('');
  const strip = publicPlans().map((plan, i) => planCard(plan, { featured: i === 1 })).join('');

  res.send(page({
    title: '',
    active: 'home',
    path: '/',
    description: 'بوت واتساب عربي للعيادات: يجاوب على أسعار الخدمات من بيانات العيادة، يحجز مواعيد حقيقية بدون حجز مزدوج، ويحوّل لموظف لما يحتاج المريض إنسان.',
    body: `
<section class="mk-hero">
  <div class="mk-hero-in">
    <div class="mk-hero-copy">
      <span class="pill">مبني عربي من الأساس · للعيادات في الخليج</span>
      <h1>بوت واتساب عربي يحجز مواعيد عيادتك ويعرف أسعارها</h1>
      <p class="mk-lead">تبنيه مرة وحدة على بيانات عيادتك: الخدمات بأسعارها، دوام دكاترتك، وأيام الإجازات. بعدها يرد على المرضى على الواتساب، يحجز موعد حقيقي، ويحوّل لموظف لما يحتاج المريض إنسان.</p>
      <div class="mk-actions">
        <a class="btn" href="/signup">افتح حساب عيادتك</a>
        <a class="btn btn-ghost" href="/demo">جرّب المحادثة</a>
      </div>
      <p class="mk-note">التسجيل من الموقع، وتجربة 14 يوم بدون بطاقة. العرض التجريبي عيادة كاملة داخل المنصة، وما فيه بيانات مريض حقيقي.</p>
    </div>
    <div class="mk-hero-shot">
      ${shot('chat.png', 'محادثة واتساب تجريبية مع بوت العيادة', 'محادثة حقيقية من محرك البوت: سعر، ثم يوم ووقت، ثم حجز.')}
    </div>
  </div>
</section>

<section class="mk-section">
  <div class="mk-section-head">
    <h2>ثلاث خطوات، وبعدها البوت شغّال</h2>
    <p>ما فيه لوحة تتعلمها من الصفر. نضبط العيادة معك، وأنت تراجع قبل ما يشتغل على المرضى.</p>
  </div>
  <div class="mk-steps">${steps}</div>
</section>

<section class="mk-section mk-section-soft">
  <div class="mk-section-head">
    <h2>وش يسوي البوت بالضبط</h2>
    <p>أربع أشياء، كلها من بيانات عيادتك مو من كلام محفوظ.</p>
  </div>
  <div class="mk-cards">${caps}</div>
  <div class="mk-shots">
    ${shot('dashboard.png', 'لوحة العيادة', 'لوحة العيادة: حجوزات اليوم والإيراد المتوقع وحالة البوت.')}
    ${shot('inbox.png', 'المحادثات', 'المحادثات: كل اللي يحتاج تدخل فريقك في مكان واحد.')}
  </div>
</section>

<section class="mk-section">
  <div class="mk-section-head">
    <h2>الأسعار</h2>
    <p>اشتراك شهري بخطة واضحة، وكل خطة فيها حد للمحادثات وحسابات الفريق. <a href="/pricing">التفاصيل الكاملة</a></p>
  </div>
  <div class="mk-plans">${strip}</div>
  <p class="mk-fineprint">الدفع بتحويل بنكي وتصدر فاتورة على كل دورة.</p>
</section>

<section class="mk-section mk-section-soft">
  <div class="mk-section-head">
    <h2>أسئلة تتكرر</h2>
    <p>وفي <a href="/faq">صفحة الأسئلة</a> أكثر.</p>
  </div>
  ${faqList(FAQ_HOME)}
</section>

${ctaBand()}
`,
  }));
});

/* ------------------------------------------------- what the bot actually does */

router.get('/what', (req, res) => {
  res.send(page({
    title: 'ما يفعله البوت',
    active: 'what',
    path: '/what',
    description: 'الأسعار من قائمة العيادة، المواعيد من دوام الدكاترة، حجز بدون تكرار، سياسات العيادة، وتحويل لموظف.',
    body: `
<section class="mk-page-head">
  <span class="pill">ما يفعله البوت</span>
  <h1>كل جواب يقوله، مصدره بيانات عيادتك</h1>
  <p class="mk-lead">البوت ما عنده كلام محفوظ عن عيادتك. يقرأ الخدمات والأسعار والدوام وأيام الإجازة من اللوحة، ويجاوب من هناك.</p>
</section>

<section class="mk-split">
  <div>
    <h2>الأسعار والخدمات من قائمتك</h2>
    <p>تسجّل الخدمة وسعرها ومدتها مرة وحدة في اللوحة. البوت يذكر السعر نفسه، ولو سأل المريض عن خدمة ما عندك، يقول ما لقاها بدل ما يخترع.</p>
  </div>
  <div>${shot('editor.png', 'محرر البوت', 'من هنا تضبط الاسم والأسلوب والترحيب وصلاحيات الرد.')}</div>
</section>

<section class="mk-split mk-split-flip">
  <div>
    <h2>المواعيد من دوام عيادتك</h2>
    <p>لكل دكتور دوامه الأسبوعي، ولكل خدمة مدتها. البوت يبني الأوقات المتاحة من الاثنين، ويقفل أي يوم إجازة للعيادة أو للدكتور.</p>
  </div>
  <div>${shot('dashboard.png', 'لوحة العيادة', 'حجوزات اليوم، الإيراد المتوقع، وحالة البوت في نفس الشاشة.')}</div>
</section>

<section class="mk-split">
  <div>
    <h2>حجز بدون تكرار</h2>
    <p>قاعدة البيانات نفسها ترفض حجزين على نفس الوقت لنفس الدكتور، فما يصير تعارض حتى لو وصلت رسالتان في نفس اللحظة.</p>
  </div>
  <div>${shot('chat.png', 'محادثة البوت', 'المريض يسأل، والبوت يعرض أوقات حقيقية ويحجز.')}</div>
</section>

<section class="mk-split mk-split-flip">
  <div>
    <h2>سياسات عيادتك، ومنها التأمين</h2>
    <p>تكتب سياساتك بلغتك: التأمين اللي تقبله، الإلغاء، أي ملاحظة تتكرر على الاستقبال. البوت ينقلها كما هي، وما يزيد عليها.</p>
  </div>
  <div>${shot('inbox.png', 'المحادثات', 'كل محادثة وكل حجز في اللوحة، مو موزعة على جوالات الفريق.')}</div>
</section>

<section class="mk-section mk-section-soft">
  <div class="mk-section-head">
    <h2>ولما يحتاج المريض إنسان</h2>
    <p>البوت ما يحاول يغطي على اللي ما يعرفه.</p>
  </div>
  <div class="mk-cards">
    <div class="mk-card"><h3>تحويل مع السياق</h3><p>يوصل فريقك الطلب مع آخر الرسائل، والخدمة اللي يسأل عنها، ورقم يتواصل عليه، عشان ما يعيد المريض كلامه من الأول.</p></div>
    <div class="mk-card"><h3>أرقام الاستقبال اللي تختارها</h3><p>البوت يعرض أرقام عيادتك للتواصل، ومو أرقام المنصة.</p></div>
    <div class="mk-card"><h3>خارج الدوام</h3><p>تحدد يرد البوت أو يحوّل، وأيام الإجازة تتقفل تلقائي.</p></div>
    <div class="mk-card"><h3>أسلوبك أنت</h3><p>الاسم واللهجة وطول الرد ورسالة الترحيب كلها بيدك.</p></div>
  </div>
</section>

${ctaBand('تبي تشوفه على خدمات عيادتك؟', 'جرّب المحادثة التجريبية، أو أرسل بيانات عيادتك ونضبطها لك.')}
`,
  }));
});

/* -------------------------------------------------------------- how it works */

router.get('/how', (req, res) => {
  res.send(page({
    title: 'كيف يعمل',
    active: 'how',
    path: '/how',
    description: 'من بيانات العيادة إلى بوت شغّال على رقم واتساب العيادة: الخطوات، واللي تحتاجه منك، ووش يصير قبل ما يشتغل للمرضى.',
    body: `
<section class="mk-page-head">
  <span class="pill">كيف يعمل</span>
  <h1>من بيانات عيادتك إلى بوت على رقمها</h1>
  <p class="mk-lead">ما فيه تركيب ولا كود. الإعداد يتم معك، وأنت تراجع كل شي قبل ما يرد البوت على أول مريض.</p>
</section>

<section class="mk-section">
  <div class="mk-steps mk-steps-col">
    <div class="mk-step"><span class="mk-step-n">1</span><h3>تعطينا بيانات العيادة</h3><p>الخدمات وأسعارها ومدة كل خدمة، دوام كل دكتور، أيام الإجازات، أرقام الاستقبال، وسياساتك المتكررة مثل التأمين والإلغاء.</p></div>
    <div class="mk-step"><span class="mk-step-n">2</span><h3>نجهّز رقم واتساب العيادة</h3><p>الرقم يتجهّز على واتساب بزنس، والمنصة تتوصل معه. هذي الخطوة تحتاج وقت لأنها مرتبطة بموافقة واتساب على الرقم، ونسويها معك.</p></div>
    <div class="mk-step"><span class="mk-step-n">3</span><h3>تجرّبه قبل المرضى</h3><p>تفتح معاينة المحادثة وتكلم البوت كأنك المريض: تسأل عن سعر، تحجز، تجرّب سؤال ما له جواب. أي شي ما عجبك نعدله قبل التشغيل.</p></div>
    <div class="mk-step"><span class="mk-step-n">4</span><h3>يشتغل، وفريقك يتابع من اللوحة</h3><p>المحادثات والحجوزات توصل للوحة العيادة، والتحويلات توصل لفريقك مع آخر الرسائل.</p></div>
  </div>
</section>

<section class="mk-section mk-section-soft">
  <div class="mk-section-head"><h2>اللي تحتاجه منك</h2></div>
  <div class="mk-cards">
    <div class="mk-card"><h3>قائمة خدماتك</h3><p>اسم كل خدمة، سعرها، وكم دقيقة تاخذ.</p></div>
    <div class="mk-card"><h3>دوام دكاترتك</h3><p>أيام العمل ووقت البداية والنهاية لكل دكتور.</p></div>
    <div class="mk-card"><h3>أيام الإجازات</h3><p>إجازات العيادة، وإجازات دكتور معيّن.</p></div>
    <div class="mk-card"><h3>أرقام الاستقبال</h3><p>الأرقام اللي تبي المريض يتواصل عليها لما يحتاج موظف.</p></div>
  </div>
</section>

<section class="mk-section">
  <div class="mk-section-head"><h2>ولما البوت ما يعرف</h2></div>
  <p class="mk-prose">البوت مسموح له بجواب واحد لما ما يلقى المعلومة: يقول إنه ما عنده علم، ويحوّل المريض لموظف. ممنوع عليه يخترع سعر أو خدمة أو موعد، وممنوع يعطي تشخيص أو نصيحة طبية. لو صار خطأ في معلومة، تصلحها من اللوحة وترجع للبوت فورًا.</p>
</section>

${ctaBand('نبدأ بعيادتك؟', 'أرسل بيانات العيادة من النموذج، ونتواصل معك على الرقم اللي تكتبه.')}
`,
  }));
});

/* ------------------------------------------------------------------ pricing */

router.get('/pricing', (req, res) => {
  const cards = publicPlans().map((plan, i) => planCard(plan, { featured: i === 1 })).join('');
  res.send(page({
    title: 'الأسعار',
    active: 'pricing',
    path: '/pricing',
    description: 'خطط شهرية للعيادات، بحدود واضحة للمحادثات وحسابات الفريق وقواعد المعرفة.',
    body: `
<section class="mk-page-head">
  <span class="pill">الأسعار</span>
  <h1>خطة شهرية، وحدود مكتوبة</h1>
  <p class="mk-lead">كل خطة فيها حد للمحادثات وحسابات الفريق وقواعد المعرفة. ما فيه مفاجآت في الفاتورة: إذا وصلت الحد، البوت يوقف الردود الجديدة إلى أن ترقّي.</p>
</section>

<section class="mk-section">
  <div class="mk-plans">${cards}</div>
  <p class="mk-fineprint">الأسعار شهرية بالريال السعودي. الدفع بتحويل بنكي، وتصدر فاتورة على كل دورة.</p>
</section>

<section class="mk-section mk-section-soft">
  <div class="mk-section-head"><h2>أسئلة عن الاشتراك</h2></div>
  ${faqList(FAQ_MORE)}
</section>

${ctaBand('ما عرفت أي خطة تناسبك؟', 'أرسل طلبك ونتواصل معك ونحدد الخطة على حجم عيادتك.')}
`,
  }));
});

/* ---------------------------------------------------------------------- faq */

router.get('/faq', (req, res) => {
  res.send(page({
    title: 'الأسئلة',
    active: 'faq',
    path: '/faq',
    description: 'أسئلة العيادات عن البوت: رقم الواتساب، الحجز، التحويل لموظف، الخصوصية، والاشتراك.',
    body: `
<section class="mk-page-head">
  <span class="pill">الأسئلة</span>
  <h1>أسئلة العيادات</h1>
  <p class="mk-lead">اللي يسأل عنه كل صاحب عيادة قبل ما يبدأ. إذا سؤالك مو هنا، اكتبه في نموذج الطلب.</p>
</section>

<section class="mk-section">
  ${faqList(FAQ_HOME.concat(FAQ_MORE))}
</section>

${ctaBand()}
`,
  }));
});

/* -------------------------------------------------------------------- about */

router.get('/about', (req, res) => {
  res.send(page({
    title: 'من نحن',
    active: 'about',
    path: '/about',
    description: 'منصة عربية تبني بوت واتساب للعيادات في الخليج، يجاوب من بيانات العيادة نفسها.',
    body: `
<section class="mk-page-head">
  <span class="pill">من نحن</span>
  <h1>بنينا البوت اللي كنا نتمنى العيادات تلقاه</h1>
  <p class="mk-lead">منصة عربية للعيادات في الخليج. أغلب بوتات الواتساب تتكلم فصحى أو إنجليزي، وتخترع أسعار، وتحجز مواعيد ما لها وجود في الدوام. هذا البوت يقرأ من عيادتك: الخدمة وسعرها، دوام الدكتور، أيام الإجازة.</p>
</section>

<section class="mk-section">
  <div class="mk-cards">
    <div class="mk-card"><h3>عربي من الأساس</h3><p>الواجهة والردود عربية، واتجاه الصفحة من اليمين، والأرقام والأوقات مكتوبة بالطريقة اللي يقراها المريض السعودي.</p></div>
    <div class="mk-card"><h3>ما يخترع</h3><p>السعر والموعد يجيان من قاعدة بيانات العيادة. اللي ما يعرفه يوصلك أنت.</p></div>
    <div class="mk-card"><h3>بيانات كل عيادة لحالها</h3><p>كل عيادة تشوف محادثاتها ومرضاها وحجوزاتها هي بس.</p></div>
  </div>
</section>

<section class="mk-section mk-section-soft">
  <div class="mk-section-head"><h2>نتكلم؟</h2></div>
  <p class="mk-prose">أرسل بيانات عيادتك من النموذج، ونرجع لك على الرقم اللي تكتبه. وإذا تبي تشوف البوت قبل أي كلام، <a href="/demo">المحادثة التجريبية</a> مفتوحة.</p>
  ${BRAND.contact.entity ? `<p class="mk-fineprint">${e(BRAND.contact.entity)}</p>` : ''}
</section>

${ctaBand()}
`,
  }));
});

/* --------------------------------------------------------- privacy & terms */

router.get('/privacy', (req, res) => {
  res.send(page({
    title: 'الخصوصية',
    active: '',
    path: '/privacy',
    description: 'وش تجمع المنصة من بيانات، وليش، ومين يشوفها، وكيف تطلب حذفها.',
    body: `
<section class="mk-page-head">
  <span class="pill">الخصوصية</span>
  <h1>سياسة الخصوصية</h1>
  <p class="mk-lead">باختصار: نجمع اللي يلزم عشان البوت يرد ويحجز، وما نبيعه ولا نشاركه.</p>
</section>

<section class="mk-section mk-prose">
  <h2>وش نجمع</h2>
  <p>من العيادة: اسم العيادة، المدينة، رقم الجوال، الخدمات وأسعارها، دوام الدكاترة، أيام الإجازات، أرقام الاستقبال، وسياسات العيادة اللي تكتبها.</p>
  <p>من المريض: الاسم ورقم الجوال اللي يعطيه للمريض نفسه، ومحتوى الرسائل، والحجوزات اللي يسجلها البوت.</p>

  <h2>ليش نجمعها</h2>
  <p>عشان البوت يرد على سؤال المريض، ويحجز موعده، وعشان فريق العيادة يتابع المحادثات والحجوزات. ما نستخدم بيانات المريض في إعلانات ولا نرسلها لجهة ثانية.</p>

  <h2>مين يشوفها</h2>
  <p>فريق العيادة اللي تتبع لها المحادثة، ومالك المنصة لأغراض الدعم الفني وتشغيل الخدمة.</p>

  <h2>وين تنحفظ</h2>
  <p>في قاعدة بيانات المنصة. الوصول لها محصور على من يحتاجها لتشغيل الخدمة.</p>

  <h2>كم تبقى</h2>
  <p>تبقى محفوظة إلى أن تطلب العيادة حذفها. تقدر تطلب نسخة من بيانات عيادتك أو حذفها بالتواصل معنا.</p>

  <h2>الرسائل الصادرة</h2>
  <p>البوت يرد على اللي يراسل العيادة، وما يبدأ مراسلة مريض إلا في الحدود اللي تسمح بها سياسة واتساب.</p>

  <h2>الكوكيز</h2>
  <p>كوكي جلسة عشان العرض التجريبي يتابع محادثتك، وكوكي اختيار الوضع الفاتح أو الغامق. ما فيه تتبع إعلاني.</p>

  <h2>التواصل</h2>
  <p>أي طلب يخص بياناتك من <a href="/start">نموذج التواصل</a>.</p>
</section>
`,
  }));
});

router.get('/terms', (req, res) => {
  res.send(page({
    title: 'الشروط',
    active: '',
    path: '/terms',
    description: 'شروط استخدام المنصة للعيادات: الخدمة، واجبات العيادة، الدفع، والإيقاف.',
    body: `
<section class="mk-page-head">
  <span class="pill">الشروط</span>
  <h1>شروط الاستخدام</h1>
  <p class="mk-lead">هذي شروط تشغيل بوت العيادة على المنصة.</p>
</section>

<section class="mk-section mk-prose">
  <h2>الخدمة</h2>
  <p>المنصة تشغّل بوت واتساب مربوط ببيانات العيادة: الخدمات والأسعار والدوام وأيام الإجازات. البوت يرد على المرضى ويحجز المواعيد ويسجلها في لوحة العيادة.</p>

  <h2>واجبات العيادة</h2>
  <p>العيادة مسؤولة عن دقة الأسعار والدوام وأيام الإجازات، وعن تحديثها عند التغيير. والمسؤول عن أي جواب مبني على بيانات قديمة هي العيادة.</p>
  <p>العيادة مسؤولة عن الالتزام بسياسة واتساب، وعن موافقة المريض على المراسلة، وما ترسل رسائل لمريض ما طلب التواصل.</p>

  <h2>الاستخدام الممنوع</h2>
  <p>ممنوع استخدام البوت في رسائل جماعية بدون موافقة، أو محتوى مخالف، أو أي نشاط يخالف أنظمة المملكة أو سياسة واتساب.</p>

  <h2>الدفع</h2>
  <p>الاشتراك شهري بخطة محددة، والدفع بتحويل بنكي وتصدر فاتورة على كل دورة. الخطة تبقى شغالة للمدة المدفوعة.</p>

  <h2>حدود الخطة</h2>
  <p>كل خطة فيها حد للمحادثات وحسابات الفريق وقواعد المعرفة. إذا وصلت الحد، البوت يوقف الردود الجديدة إلى أن ترقّي الخطة.</p>

  <h2>الإيقاف</h2>
  <p>تقدر توقف الاشتراك بالتواصل معنا. ونقدر نوقف الخدمة عند تجاوز حدود الخطة أو الإخلال بهذي الشروط.</p>

  <h2>بيانات العيادة</h2>
  <p>بيانات العيادة ومرضاها تبقى ملك العيادة. تقدر تطلب نسخة منها أو حذفها بالتواصل معنا.</p>

  <h2>حدود المسؤولية</h2>
  <p>البوت أداة استقبال وحجز، وما يقدم تشخيص أو نصيحة طبية، والقرار الطبي للعيادة وحدها. المنصة مسؤولة عن تشغيل الخدمة، ومو مسؤولة عن قرار طبي أو خسارة ناتجة عن بيانات غير محدثة عند العيادة.</p>

  <h2>تعديل الشروط</h2>
  <p>إذا تغيرت الشروط ننشر النسخة الجديدة في هذي الصفحة.</p>
</section>
`,
  }));
});

/* ------------------------------------------------- the request form (leads) */

const askLimit = security.limiter({ windowMs: 60 * 60 * 1000, max: 12 });

function requestPage(message, values) {
  const v = values || {};
  return page({
    title: 'أبغى بوت لعيادتي',
    active: '',
    path: '/start',
    description: 'أرسل بيانات عيادتك، ونتواصل معك ونضبط البوت عليها.',
    body: `
<section class="mk-page-head">
  <span class="pill">طلب</span>
  <h1>أبغى بوت لعيادتي</h1>
  <p class="mk-lead">اكتب اسم العيادة والمدينة ورقم تتواصل معك عليه، ووش تحتاج. نرجع لك على نفس الرقم.</p>
</section>

<section class="mk-section mk-form-wrap">
  ${message ? `<div class="mk-form-err">${e(message)}</div>` : ''}
  <form class="mk-form" method="post" action="/start">
    <label class="mk-field">
      <span>اسم العيادة</span>
      <input class="input" name="business_name" required maxlength="120" value="${e(v.business_name || '')}" placeholder="عيادة الابتسامة">
    </label>
    <label class="mk-field">
      <span>المدينة</span>
      <input class="input" name="city" maxlength="60" value="${e(v.city || '')}" placeholder="الرياض">
    </label>
    <label class="mk-field">
      <span>رقم الجوال للتواصل</span>
      <input class="input mono" name="phone" required maxlength="20" inputmode="tel" value="${e(v.phone || '')}" placeholder="05xxxxxxxx">
    </label>
    <label class="mk-field mk-field-wide">
      <span>وش تحتاج؟ (اختياري)</span>
      <textarea class="input" name="need" rows="4" maxlength="1000" placeholder="مثال: عيادة أسنان، نبي البوت يحجز ويجاوب على أسعار الخدمات، وفريقنا ٣ أشخاص.">${e(v.need || '')}</textarea>
    </label>
    <div class="mk-form-foot">
      <button class="btn" type="submit">أرسل الطلب</button>
      <span class="mk-note">ما فيه دفع من هنا. تبي تفتح الحساب بنفسك؟ <a href="/signup">التسجيل من الموقع</a>.</span>
    </div>
  </form>
</section>
`,
  });
}

router.get('/start', (req, res) => res.send(requestPage('', {})));

router.post('/start', askLimit, (req, res) => {
  const body = req.body || {};
  const businessName = String(body.business_name || '').trim().slice(0, 120);
  const city = String(body.city || '').trim().slice(0, 60);
  const phone = String(body.phone || '').trim().slice(0, 20);
  const need = String(body.need || '').trim().slice(0, 1000);
  const digits = phone.replace(/\D/g, '');

  if (!businessName) return res.status(400).send(requestPage('اكتب اسم العيادة.', body));
  if (digits.length < 8) return res.status(400).send(requestPage('رقم الجوال ناقص. اكتبه مع مفتاح الدولة إذا كان من برا السعودية.', body));

  const db = getDb();
  db.prepare(
    'INSERT INTO site_leads (business_name, city, phone, need, page) VALUES (?, ?, ?, ?, ?)'
  ).run(businessName, city || null, phone, need || null, 'start');
  res.redirect('/start/done');
});

router.get('/start/done', (req, res) => {
  res.send(page({
    title: 'وصلنا طلبك',
    active: '',
    path: '/start/done',
    body: `
<section class="mk-page-head">
  <span class="pill">وصلنا</span>
  <h1>وصلنا طلبك</h1>
  <p class="mk-lead">بنتواصل معك على الرقم اللي كتبته. وإذا تبي تشوف البوت قبل المكالمة، المحادثة التجريبية مفتوحة.</p>
  <div class="mk-actions"><a class="btn" href="/demo">جرّب المحادثة</a><a class="btn btn-ghost" href="/">الرئيسية</a></div>
</section>
`,
  }));
});

module.exports = router;
