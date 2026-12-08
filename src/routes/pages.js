'use strict';
// /pages — every screen in one index, grouped the way the rail is grouped.
// Counts are real queries, so the page doubles as a quick health check.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, flash, ICON } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const i18n = require('../lib/i18n');

const router = express.Router();
router.use(staff.requireStaff);

function count(db, sql, ...args) {
  try {
    const row = db.prepare(sql).get(...args);
    return row ? row.c : 0;
  } catch (err) {
    return 0;
  }
}

router.get('/', (req, res) => {
  const db = getDb();
  const scope = pages.resolveScope(db, req);
  if (!scope) return res.redirect('/inbox/login');
  if (!scope.businessId) return res.redirect('/admin');
  const biz = scope.businessId;

  const n = {
    sessions: count(db, 'SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ?', biz),
    needs: count(db, "SELECT COUNT(*) c FROM chat_sessions WHERE business_id = ? AND status = 'needs'", biz),
    waiting: count(db, "SELECT COUNT(*) c FROM waitlist WHERE business_id = ? AND state = 'waiting'", biz),
    customers: count(db, 'SELECT COUNT(*) c FROM customers WHERE business_id = ?', biz),
    bases: count(db, 'SELECT COUNT(*) c FROM knowledge_bases WHERE business_id = ?', biz),
    entries: count(db, 'SELECT COUNT(*) c FROM knowledge_entries k JOIN knowledge_bases b ON b.id = k.knowledge_base_id WHERE b.business_id = ?', biz),
    personas: count(db, 'SELECT COUNT(*) c FROM personas WHERE business_id = ?', biz),
    automations: count(db, 'SELECT COUNT(*) c FROM automations WHERE business_id = ?', biz),
    campaigns: count(db, 'SELECT COUNT(*) c FROM campaigns WHERE business_id = ?', biz),
    services: count(db, 'SELECT COUNT(*) c FROM services WHERE business_id = ?', biz),
  };

  const tile = (item) => `<a class="page-tile" href="${e(pages.link(item.href, scope))}">
    <span class="page-tile-icon">${ICON[item.icon] || ICON.grid}</span>
    <span>
      <h3>${e(item.title)}</h3>
      <p>${e(item.desc)}</p>
    </span>
    ${item.count != null ? `<span class="page-tile-count mono">${e(String(item.count))}</span>` : ''}
  </a>`;

  const group = (title, desc, items) => `<section class="stack">
    <div class="section-head"><div><h2>${e(title)}</h2><p class="muted">${e(desc)}</p></div></div>
    <div class="page-grid">${items.map(tile).join('')}</div>
  </section>`;

  const body = `${flash(req)}
    ${pages.switcher(scope, '/pages')}
    ${group('التشغيل اليومي', 'اللي تشوفه كل صباح.', [
      { title: 'لوحة التحكم', desc: 'ملخص اليوم وخطتك', href: '/dashboard', icon: 'home' },
      { title: 'المحادثات', desc: 'صندوق الوارد وكل رسالة', href: '/inbox', icon: 'inbox', count: n.sessions },
      { title: 'قائمة الانتظار', desc: 'المواعيد الملغاة ترجع حجز', href: '/waitlist', icon: 'hourglass', count: n.waiting },
      { title: 'المرضى', desc: 'ملفات المرضى وسجل الزيارات', href: '/customers', icon: 'users', count: n.customers },
      { title: 'التقارير', desc: 'أرقام الفترة والتصدير', href: '/reports', icon: 'chart' },
    ])}
    ${group('البوت', 'كل ما يتحكم في ردود البوت.', [
      { title: 'محرر البوت', desc: 'اللهجة، الأسلوب، والقدرات', href: '/bot', icon: 'bot' },
      { title: 'قاعدة المعرفة', desc: 'الأسعار، الدوام، والأسئلة', href: '/knowledge', icon: 'book', count: n.entries },
      { title: 'الشخصيات', desc: 'نسخ من صوت البوت', href: '/personas', icon: 'spark', count: n.personas },
      { title: 'الأتمتة', desc: 'تذكيرات ومتابعات تلقائية', href: '/automations', icon: 'bolt', count: n.automations },
    ])}
    ${group('النمو والاشتراك', 'الحملات وحدود الخطة.', [
      { title: 'الحملات', desc: 'رسائل جماعية للمرضى', href: '/campaigns', icon: 'megaphone', count: n.campaigns },
      { title: 'الاشتراك', desc: 'الخطة، الاستخدام، والفواتير', href: '/billing', icon: 'card' },
    ])}
    ${group('الإعداد', 'ما تحتاجه مرة واحدة.', [
      { title: 'القنوات', desc: 'واتساب والموقع', href: '/channels', icon: 'plug' },
      { title: 'بيانات العيادة', desc: 'الخدمات، الأطباء، والدوام', href: '/portal', icon: 'building', count: n.services },
      { title: 'الإعداد الأولي', desc: 'سحب البيانات من موقعك', href: '/onboarding', icon: 'plus' },
      { title: 'إدارة المنصة', desc: 'العيادات والاشتراكات', href: '/admin', icon: 'grid' },
    ])}
    ${group('شاشات العيادة', 'الساعات والفريق والإيرادات، والإعداد اللي تمر عليه مرة.', [
      { title: 'الساعات والخدمات', desc: 'الدوام، الإجازات، والأسعار', href: '/clinic/hours', icon: 'clock' },
      { title: 'الأطباء والفريق', desc: 'من يستقبل ومن يعالج', href: '/clinic/team', icon: 'stethoscope' },
      { title: 'الإيرادات والإحصاءات', desc: 'أرقام العيادة على المدى', href: '/clinic/revenue', icon: 'wallet' },
      { title: 'الدعم الفني', desc: 'تواصل مع فريق المنصة', href: '/clinic/support', icon: 'mail' },
      { title: 'الإعدادات', desc: 'بيانات العيادة والتفضيلات', href: '/clinic/settings', icon: 'gear' },
      { title: 'سجل التغييرات', desc: 'مين عدّل وشي، ومتى', href: '/clinic/history', icon: 'history' },
      { title: 'الربط والتكاملات', desc: 'واتساب والموقع', href: '/clinic/integrations', icon: 'link' },
      { title: 'إعدادات الإشعارات', desc: 'وين يوصلك كل تنبيه', href: '/notifications', icon: 'sliders' },
      { title: 'مركز الإشعارات', desc: 'التنبيهات اللي وصلت', href: '/notifications/inbox', icon: 'bell' },
      { title: 'استيراد وتصدير', desc: 'ملف المرضى والخدمات', href: '/import', icon: 'swap' },
    ])}
    <section class="stack">
      <div class="section-head"><div><h2>الحساب</h2><p class="muted">الخروج من الجلسة على هذا الجهاز.</p></div></div>
      <form method="post" action="/inbox/logout"><button class="btn btn-ghost" type="submit">خروج</button></form>
    </section>`;

  res.send(shell({
    lang: i18n.langOf(req),
    title: 'المزيد',
    subtitle: 'كل شاشة في النظام، مجمّعة مثل القائمة',
    active: 'pages',
    nav: pages.nav(scope, 'pages'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body,
  }));
});

module.exports = router;
