'use strict';
// Shared bits for the bot editor, knowledge bases and personas pages: who is
// looking (owner or one clinic), the clinic switcher, links that keep the
// chosen clinic, and the tab strip.

const { e } = require('../views/layout');
const staff = require('./staff');

// The owner may open any clinic; staff are pinned to theirs. With no clinic
// chosen the owner lands on the first one so the editor always has a target.
function resolveScope(db, req) {
  const scope = staff.effectiveScope(db, req);
  if (!scope) return null;
  if (scope.businessId) return scope;
  if (!scope.isAdmin) return scope;
  const first = db.prepare('SELECT id, name, slug, serial FROM businesses ORDER BY id LIMIT 1').get();
  if (!first) return scope;
  return Object.assign({}, scope, { businessId: first.id, business: first });
}

function query(scope, params) {
  const p = new URLSearchParams();
  if (scope && scope.isAdmin && scope.businessId) p.set('clinic', scope.businessId);
  const extra = params || {};
  for (const key of Object.keys(extra)) {
    const value = extra[key];
    if (value === null || value === undefined || value === '') continue;
    p.set(key, value);
  }
  const text = p.toString();
  return text ? '?' + text : '';
}

function link(path, scope, params) {
  return path + query(scope, params);
}

function switcher(scope, action, lang) {
  if (!scope || !scope.isAdmin || !scope.clinics.length) return '';
  const T = (ar, en) => (lang === 'en' ? en : ar);
  const options = scope.clinics
    .map((c) => `<option value="${c.id}"${scope.businessId === c.id ? ' selected' : ''}>${e(c.name)}</option>`)
    .join('');
  return `<form class="clinic-switch" method="get" action="${e(action)}">
    <label class="field" style="min-width:210px"><span class="field-label">${e(T('العيادة', 'Clinic'))}</span>
      <select class="input" name="clinic" onchange="this.form.submit()">${options}</select></label>
    <noscript><button class="btn btn-sm" type="submit">${e(T('تغيير', 'Change'))}</button></noscript>
  </form>`;
}

function tabs(scope, active, items) {
  const parts = items.map((item) => `<a class="inbox-tab${item.key === active ? ' is-active' : ''}"
    href="${e(link('/' + item.base, scope, { tab: item.key }))}"><span>${e(item.label)}</span></a>`).join('');
  return `<div class="inbox-tabs">${parts}</div>`;
}

function nav(scope, active) {
  return staff.staffNav(scope, active);
}

// The four screens that make up the bot: the editor, its voices, what it knows,
// and what it does on its own. They share one pill bar, like the reference app.
function agentTabs(scope, active) {
  const items = [
    { key: 'bot', label: 'محرر البوت', href: '/bot' },
    { key: 'personas', label: 'الشخصيات', href: '/personas' },
    { key: 'knowledge', label: 'قاعدة المعرفة', href: '/knowledge' },
    { key: 'automations', label: 'الأتمتة', href: '/automations' },
  ];
  return items.map((item) => ({ label: item.label, href: link(item.href, scope), active: item.key === active }));
}

// The foot of the rail is the clinic itself, and the row under it is the person
// signed in. Routes that do not compute plan usage still get the clinic name,
// so the card never falls back to showing the doctor twice.
function railClinic(scope) {
  const biz = scope && scope.business;
  if (!biz || !biz.name) return null;
  // The line under the clinic's name is its plan, because that is what the card
  // is about. The person's own role belongs on their row, not here.
  let meta = '';
  try {
    const { getDb } = require('../store');
    const plans = require('./plans');
    const row = getDb().prepare('SELECT plan_key FROM subscriptions WHERE business_id = ?').get(biz.id);
    if (row && row.plan_key) meta = plans.planOf(row.plan_key).name;
  } catch (err) {
    meta = '';
  }
  return { name: biz.name, meta };
}

// Who is signed in, in the words the clinic uses for that level.
function railRole(scope) {
  if (!scope) return '';
  if (scope.isAdmin) return 'مدير المنصة';
  if (scope.isOwner || scope.role === 'owner') return 'مالك العيادة';
  if (scope.role === 'admin' || scope.role === 'manager') return 'مدير العيادة';
  return 'فريق الاستقبال';
}

module.exports = { resolveScope, query, link, switcher, tabs, nav, agentTabs, railClinic, railRole };
