'use strict';
// /pages — every screen in one index, grouped the way the rail is grouped.
// Counts are real queries, so the page doubles as a quick health check.

const express = require('express');
const { getDb } = require('../store');
const { e, shell, flash, ICON } = require('../views/layout');
const staff = require('../lib/staff');
const pages = require('../lib/botpages');
const permissions = require('../lib/permissions');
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

  // The index is a set of doors, so it shows only the ones this level may open:
  // a tile that leads to a 403 is a door that should not be drawn.
  const may = (area) => !area || permissions.can(scope, 'read', area);
  const group = (title, desc, items) => `<section class="stack">
    <div class="section-head"><div><h2>${e(title)}</h2><p class="muted">${e(desc)}</p></div></div>
    <div class="page-grid">${items.filter((item) => may(item.area)).map(tile).join('')}</div>
  </section>`;

  const body = `${flash(req)}
    ${pages.switcher(scope, '/pages')}
    ${group('التشغيل اليومي', 'اللي تشوفه كل صباح.', [
      { title: 'لوحة التحكم', desc: 'ملخص اليوم وخطتك', href: '/dashboard', icon: 'home' },
      { title: 'المحادثات', desc: 'صندوق الوارد وكل رسالة', href: '/inbox', icon: 'inbox', count: n.sessions },
      { area: 'waitlist', title: 'قائمة الانتظار', desc: 'المواعيد الملغاة ترجع للانتظار', href: '/waitlist', icon: 'hourglass', count: n.waiting },
      { area: 'patients', title: 'المرضى', desc: 'ملفات المرضى وسجل الزيارات', href: '/customers', icon: 'users', count: n.customers },
      { area: 'money', title: 'التقارير', desc: 'أرقام الفترة والتصدير', href: '/reports', icon: 'chart' },
    ])}
    ${group('البوت', 'كل ما يتحكم في ردود البوت.', [
      { area: 'bot', title: 'محرر البوت', desc: 'اللهجة، الأسلوب، والقدرات', href: '/bot', icon: 'bot' },
      { area: 'bot', title: 'قاعدة المعرفة', desc: 'الأسعار، الدوام، والأسئلة', href: '/knowledge', icon: 'book', count: n.entries },
      { area: 'bot', title: 'الشخصيات', desc: 'نسخ من صوت البوت', href: '/personas', icon: 'spark', count: n.personas },
      { area: 'settings', title: 'الأتمتة', desc: 'تذكيرات ومتابعات تلقائية', href: '/automations', icon: 'bolt', count: n.automations },
    ])}
    ${group('النمو والاشتراك', 'الحملات وحدود الخطة.', [
      { area: 'settings', title: 'الحملات', desc: 'رسائل جماعية للمرضى', href: '/campaigns', icon: 'megaphone', count: n.campaigns },
      { area: 'money', title: 'الاشتراك', desc: 'الخطة، الاستخدام، والفواتير', href: '/billing', icon: 'card' },
    ])}
    ${group('الإعداد', 'ما تحتاجه مرة واحدة.', [
      { area: 'settings', title: 'القنوات', desc: 'واتساب والموقع', href: '/channels', icon: 'plug' },
      { title: 'بيانات العيادة', desc: 'الخدمات، الأطباء، والدوام', href: '/portal', icon: 'building', count: n.services },
      { area: 'settings', title: 'الإعداد الأولي', desc: 'سحب البيانات من موقعك', href: '/onboarding', icon: 'plus' },
      { area: 'settings', title: 'إدارة المنصة', desc: 'العيادات والاشتراكات', href: '/admin', icon: 'grid' },
    ])}
    ${group('شاشات العيادة', 'الساعات والفريق والإيرادات، والإعداد اللي تمر عليه مرة.', [
      { area: 'settings', title: 'الساعات والخدمات', desc: 'الدوام، الإجازات، والأسعار', href: '/clinic/hours', icon: 'clock' },
      { area: 'settings', title: 'الأطباء والفريق', desc: 'من يستقبل ومن يعالج', href: '/clinic/team', icon: 'stethoscope' },
      { area: 'money', title: 'الإيرادات والإحصاءات', desc: 'أرقام العيادة على المدى', href: '/clinic/revenue', icon: 'wallet' },
      { area: 'settings', title: 'الدعم الفني', desc: 'تواصل مع فريق المنصة', href: '/clinic/support', icon: 'mail' },
      { area: 'settings', title: 'الإعدادات', desc: 'بيانات العيادة والتفضيلات', href: '/clinic/settings', icon: 'gear' },
      { area: 'settings', title: 'سجل التغييرات', desc: 'مين عدّل وشي، ومتى', href: '/clinic/history', icon: 'history' },
      { area: 'settings', title: 'الربط والتكاملات', desc: 'واتساب والموقع', href: '/clinic/integrations', icon: 'link' },
      { area: 'settings', title: 'إعدادات الإشعارات', desc: 'وين يوصلك كل تنبيه', href: '/notifications', icon: 'sliders' },
      { area: 'chats', title: 'مركز الإشعارات', desc: 'التنبيهات اللي وصلت', href: '/notifications/inbox', icon: 'bell' },
      { area: 'patients', title: 'استيراد وتصدير', desc: 'ملف المرضى والخدمات', href: '/import', icon: 'swap' },
    ])}
    <section class="stack">
      <div class="section-head"><div><h2>الحساب</h2><p class="muted">الخروج من الجلسة على هذا الجهاز.</p></div></div>
      <form method="post" action="/inbox/logout"><button class="btn btn-ghost" type="submit">خروج</button></form>
    </section>`;

  // The index is interface text only - the clinic's own name rides in the
  // switcher, already isolated - so the whole body reads in the page language.
  const lang = i18n.langOf(req);
  res.send(shell({
    lang,
    title: i18n.t(lang, 'المزيد'),
    subtitle: i18n.t(lang, 'كل شاشة في النظام، مجمّعة مثل القائمة'),
    active: 'pages',
    nav: pages.nav(scope, 'pages'),
    userName: scope.name,
    railClinic: pages.railClinic(scope),
    body: i18n.html(lang, body),
  }));
});

module.exports = router;
