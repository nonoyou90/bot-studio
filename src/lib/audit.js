'use strict';
// Who changed what. One row per field that actually changed, with the old value
// and the new one side by side, so a clinic can see what broke and undo it
// without a support call.

const AREAS = {
  settings: 'إعدادات العيادة',
  bot: 'محرر البوت',
  automations: 'الأتمتة',
  services: 'الخدمات',
  staff: 'الفريق',
  subscription: 'الاشتراك',
};

const show = (value) => (value === null || value === undefined ? '' : String(value)).slice(0, 500);

function record(db, businessId, area, entries, actor, actorKind) {
  const rows = (entries || []).filter((entry) => entry && entry.field);
  if (!businessId || !rows.length) return 0;
  const ins = db.prepare(
    'INSERT INTO audit_log (business_id, area, field, old_value, new_value, actor, actor_kind) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const who = String(actor || 'الفريق').slice(0, 80);
  for (const entry of rows) {
    ins.run(businessId, area, String(entry.field).slice(0, 80), show(entry.old), show(entry.new), who, actorKind || 'person');
  }
  return rows.length;
}

// Every field that differs between two versions of the same record, named in
// Arabic by the labels the screen already uses.
function diff(before, after, labels) {
  const out = [];
  const keys = new Set(Object.keys(labels || {}));
  for (const key of keys) {
    const oldValue = before ? before[key] : undefined;
    const newValue = after ? after[key] : undefined;
    if (show(oldValue) !== show(newValue)) out.push({ field: labels[key], old: oldValue, new: newValue });
  }
  return out;
}

// Read the row before the write, read it again after, and record the difference.
function recordRowDiff(db, businessId, area, before, after, labels, actor, actorKind) {
  return record(db, businessId, area, diff(before, after, labels), actor, actorKind);
}

const SETTINGS_LABELS = {
  name: 'اسم العيادة', city: 'المدينة', address: 'العنوان', phone: 'الهاتف', whatsapp: 'واتساب',
  timezone: 'المنطقة الزمنية', currency: 'العملة', bot_name: 'اسم البوت', greeting: 'رسالة الترحيب',
  bot_enabled: 'تشغيل البوت', customization_open: 'فتح التخصيص',
  hold_release_hours: 'ساعات تحرير الحجز', hold_warn_hours: 'تنبيه الاستقبال بعد',
  hold_release_policy: 'سياسة تحرير الحجز', quiet_start: 'بداية ساعات الهدوء',
  quiet_end: 'نهاية ساعات الهدوء', review_link: 'رابط التقييم',
};

function recent(db, businessId, options) {
  const opts = options || {};
  const limit = Math.min(200, Math.max(1, Number(opts.limit) || 50));
  const area = String(opts.area || '');
  const rows = area
    ? db.prepare('SELECT * FROM audit_log WHERE business_id = ? AND area = ? ORDER BY id DESC LIMIT ?').all(businessId, area, limit)
    : db.prepare('SELECT * FROM audit_log WHERE business_id = ? ORDER BY id DESC LIMIT ?').all(businessId, limit);
  return rows.map((row) => Object.assign({}, row, { areaLabel: AREAS[row.area] || row.area }));
}

module.exports = { record, recordRowDiff, diff, recent, AREAS, SETTINGS_LABELS };
