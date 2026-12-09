'use strict';
// The owner's navigation, in one place. Every owner screen renders this, so a
// new screen is added here once and appears everywhere.

const { navLink, ICON } = require('../views/layout');

function ownerNav(active, extra) {
  const items = [
    navLink('/admin', 'نظرة عامة', active === 'admin', ICON.grid),
    navLink('/businesses', 'المنشآت', active === 'businesses', ICON.home),
    navLink('/bookings', 'الحجوزات', active === 'bookings', ICON.book),
    navLink('/review', 'طلبات المراجعة', active === 'review', ICON.panel),
    navLink('/tickets', 'تذاكر الدعم', active === 'tickets', ICON.mail),
  navLink('/leads', 'طلبات الموقع', active === 'leads', ICON.users),
    navLink('/analytics', 'التحليلات', active === 'analytics', ICON.chart),
    navLink('/inbox', 'المحادثات', active === 'inbox', ICON.chat),
    navLink('/customers', 'المرضى', active === 'customers', ICON.users),
    navLink('/bot', 'محرر البوت', active === 'bot', ICON.bot),
    navLink('/knowledge', 'قواعد المعرفة', active === 'knowledge', ICON.book),
    navLink('/channels', 'القنوات', active === 'channels', ICON.plug),
    navLink('/automations', 'الأتمتة', active === 'automations', ICON.bolt),
    navLink('/campaigns', 'الحملات', active === 'campaigns', ICON.mail),
    navLink('/billing', 'الاشتراك', active === 'billing', ICON.card),
    navLink('/reports', 'التقارير', active === 'reports', ICON.chart),
    navLink('/search', 'بحث شامل', active === 'search', ICON.search),
    navLink('/settings', 'الإعدادات', active === 'settings', ICON.bolt),
    navLink('/app', 'التطبيق', active === 'app', ICON.app),
    navLink('/api-keys', 'المفتاح البرمجي', active === 'apikeys', ICON.plug),
    navLink('/onboarding', 'تهيئة من موقعك', active === 'onboarding', ICON.plus),
    navLink('/portal', 'بوابة العيادة', false, ICON.panel),
  ];
  if (extra) items.push(extra);
  return items.join('');
}

module.exports = { ownerNav };
