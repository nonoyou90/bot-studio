'use strict';
// The 30-minute rule, in one place. A change to today's opening hours that
// lands under 30 minutes before the clinic opens changes what the bot promises
// today, so it does not apply directly: it becomes a review request for the
// platform owner, with the before and after kept as text for the queue.

const { nowParts, weekdayOf, toMinutes, AR_WEEKDAYS } = require('./time');

function saveHours(db, businessId, form, actor) {
  // The rule the design shows: a change that lands under 30 minutes before the
  // clinic opens changes what the bot promises today, so it is not applied
  // directly. It becomes a review request for the platform owner.
  const today = nowParts('Asia/Riyadh').date;
  const weekday = weekdayOf(today);
  const nowMinutes = Number(nowParts('Asia/Riyadh').time.slice(0, 2)) * 60 + Number(nowParts('Asia/Riyadh').time.slice(3, 5));
  const wantedOpen = form['open_' + weekday] === '1';
  const wantedStart = String(form['start_' + weekday] || '');
  const startMinutes = toMinutes(wantedStart);
  const nearOpening = wantedOpen && startMinutes != null && nowMinutes >= startMinutes - 30 && nowMinutes < startMinutes;

  const current = db.prepare('SELECT * FROM business_hours WHERE business_id = ? AND weekday = ?').get(businessId, weekday);

  const apply = db.transaction(() => {
    for (let day = 0; day < 7; day++) {
      const isOpen = form['open_' + day] === '1' ? 1 : 0;
      const start = String(form['start_' + day] || '09:00');
      const end = String(form['end_' + day] || '21:00');
      db.prepare(
        `INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(business_id, weekday) DO UPDATE SET is_open = excluded.is_open,
           start_time = excluded.start_time, end_time = excluded.end_time`
      ).run(businessId, day, isOpen, start, end);
    }
  });

  if (nearOpening) {
    const before = current ? `${current.start_time} – ${current.end_time}` : 'مغلق';
    db.prepare(
      `INSERT INTO review_requests (business_id, kind, title, summary, before_text, after_text, payload, impact, requested_by, status, priority)
       VALUES (?, 'hours', ?, ?, ?, ?, ?, ?, ?, 'pending', 'high')`
    ).run(
      businessId,
      `تعديل ساعات اليوم (${AR_WEEKDAYS[weekday]})`,
      `${AR_WEEKDAYS[weekday]}: ${before} ← ${wantedStart} – ${String(form['end_' + weekday] || '')}`,
      before,
      `${wantedStart} – ${String(form['end_' + weekday] || '')}`,
      JSON.stringify(form),
      'التغيير يقع خلال ٣٠ دقيقة من موعد الفتح، فيغيّر ما يعِد به البوت اليوم. يحتاج قرار المالك قبل التطبيق.',
      actor
    );
    return { applied: false };
  }

  apply();
  return { applied: true };
}

module.exports = { saveHours };
