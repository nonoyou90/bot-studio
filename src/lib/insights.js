'use strict';
// What patients asked for and the clinic could not give them, written down the
// moment it happens. The decisions page reads these rows; nothing here is
// guessed later from the transcript.

const { normalizeArabic } = require('./time');

// The words people actually use for clinic services. One hit names the topic,
// so "أبغى تنظيف" and "كم التنظيف" land in the same cluster.
const TOPICS = [
  ['تنظيف', 'تنظيف الأسنان', ['تنظيف', 'تنظيفه', 'جير', 'تلميع', 'سكيلينج']],
  ['حشو', 'الحشو والتسوس', ['حشو', 'حشوه', 'حشوات', 'تسوس', 'ضرس', 'ضروس']],
  ['تبييض', 'التبييض', ['تبييض', 'بلانش', 'وايت']],
  ['تقويم', 'التقويم', ['تقويم', 'بريس', 'انفزلاين', 'فينير', 'فينيرات', 'تقويم شفاف']],
  ['خلع', 'الخلع', ['خلع', 'قلع', 'جراحة فم']],
  ['زراعه', 'زراعة الأسنان', ['زراعه', 'زرع', 'امبلانت']],
  ['كشف', 'الكشف والاستشارة', ['كشف', 'فحص', 'استشاره', 'معاينه', 'مراجعه']],
  ['ليزر', 'الليزر', ['ليزر', 'شعر', 'شعيرات']],
  ['بشره', 'العناية بالبشرة', ['بشره', 'حبوب', 'هيدرافيشل', 'تنظيف بشره', 'ميلاسما']],
  ['فيلر', 'الفيلر والبوتوكس', ['فيلر', 'بوتوكس', 'تجميل', 'شد']],
  ['تأمين', 'التأمين', ['تأمين', 'تامين', 'بوبا', 'تعاونيه', 'ملحم']],
  ['اسنان اطفال', 'أسنان الأطفال', ['اطفال', 'طفل', 'صغار']],
  ['جلسه', 'الجلسات', ['جلسه', 'جلسات']],
];

const STOP = new Set([
  'ابغى', 'أبغى', 'ابي', 'أبي', 'عايز', 'ممكن', 'عندكم', 'عندك', 'هل', 'في', 'من', 'على', 'عن',
  'كم', 'سعر', 'اسعار', 'أسعار', 'بكم', 'بكام', 'موعد', 'مواعيد', 'احجز', 'حجز', 'ابغي', 'تبغى',
  'يا', 'هلا', 'مرحبا', 'السلام', 'عليكم', 'لو', 'سمحت', 'وش', 'ايش', 'إيش', 'كيف', 'متى', 'وين',
  'فين', 'هذا', 'هذي', 'ذا', 'اللي', 'ما', 'لا', 'و', 'او', 'أو', 'ثم', 'كل', 'بعد', 'قبل',
]);

function digits(value) {
  return String(value || '').replace(/[^\d]/g, '');
}

function words(text) {
  return normalizeArabic(text)
    .replace(/[^\u0600-\u06FFa-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !STOP.has(word) && word.length > 1);
}

// One key + one Arabic label per topic, so several phrasings count as one gap.
function topicOf(text) {
  const clean = normalizeArabic(text);
  if (!clean.trim()) return { key: '', label: '' };
  for (const [key, label, synonyms] of TOPICS) {
    if (synonyms.some((word) => clean.includes(normalizeArabic(word)))) return { key, label };
  }
  const list = words(text);
  if (!list.length) return { key: '', label: '' };
  const key = list.slice(0, 2).join('-');
  return { key, label: list.slice(0, 3).join(' ') };
}

function logEvent(db, businessId, kind, topic, options) {
  if (!businessId || !kind) return null;
  const opts = options || {};
  const found = topicOf(topic);
  const clean = String(topic || '').trim().slice(0, 300);
  if (!clean && !opts.detail) return null;
  const info = db.prepare(
    'INSERT INTO insight_events (business_id, kind, topic, topic_key, detail, session_id) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    businessId,
    String(kind).slice(0, 40),
    clean || null,
    found.key || null,
    opts.detail == null ? null : String(opts.detail).slice(0, 120),
    opts.sessionId || null
  );
  return db.prepare('SELECT * FROM insight_events WHERE id = ?').get(info.lastInsertRowid);
}

function eventsOf(db, businessId, kind, from, to) {
  const rows = db.prepare(
    'SELECT * FROM insight_events WHERE business_id = ? AND kind = ? ORDER BY id'
  ).all(businessId, kind);
  return rows.filter((row) => {
    const day = String(row.created_at || '').slice(0, 10);
    return (!from || day >= from) && (!to || day <= to);
  });
}

// Group rows by topic key, biggest group first.
function cluster(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = row.topic_key || topicOf(row.topic || '').key || 'غير-مصنف';
    const entry = map.get(key) || { key, count: 0, samples: [], sessions: new Set(), labels: [] };
    entry.count += 1;
    if (row.topic) {
      entry.samples.push(String(row.topic));
      const label = topicOf(row.topic).label;
      if (label) entry.labels.push(label);
    }
    if (row.session_id) entry.sessions.add(row.session_id);
    map.set(key, entry);
  }
  return Array.from(map.values())
    .map((entry) => {
      const counts = new Map();
      for (const label of entry.labels) counts.set(label, (counts.get(label) || 0) + 1);
      const best = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0];
      return Object.assign({}, entry, {
        label: best ? best[0] : entry.key,
        sessionCount: entry.sessions.size,
        samples: entry.samples.slice(0, 3),
      });
    })
    .sort((a, b) => b.count - a.count);
}

module.exports = { TOPICS, topicOf, logEvent, eventsOf, cluster, digits };
