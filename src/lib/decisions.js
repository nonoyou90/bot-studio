'use strict';
// The decisions page: seven rules over the clinic's own rows. Each one either
// finds something worth acting on, or says in plain Arabic that there is not
// enough data yet. Nothing here is estimated except the money, which is always
// labelled as an estimate at the service price.

const { weekdayOf, AR_WEEKDAYS, formatDateAr, formatTimeAr } = require('./time');
const insights = require('./insights');
const metrics = require('./metrics');

const CANCEL_STATUSES = ['cancelled', 'canceled', 'no_show', 'noshow'];
const MIN_BOOKINGS = 5; // below this, a cancellation rate means nothing
const MIN_PEAK = 8; // bookings needed before calling an hour the busiest
const MIN_OPEN_DAYS = 10; // open days needed before calling an hour idle
const MIN_UNMET = 3; // mentions of a service we do not offer
const MIN_UNSURE = 2; // questions the bot could not answer
const MIN_HANDOFF = 3; // handoffs before calling a topic the main one
const MIN_NO_SLOT = 3; // requests for a day with nothing free

function isCancelled(status) {
  return CANCEL_STATUSES.includes(String(status || ''));
}

function eachDay(from, to) {
  const out = [];
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return out;
  for (let ms = start; ms <= end && out.length < 400; ms += 86400000) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

function hourOf(startAt) {
  const text = String(startAt || '');
  if (text.length < 13) return null;
  const hour = Number(text.slice(11, 13));
  return Number.isFinite(hour) ? hour : null;
}

function hourLabel(hour) {
  return formatTimeAr(String(hour).padStart(2, '0') + ':00');
}

function money(amount, currency) {
  const labels = { SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال' };
  return Number(Math.round(amount || 0)).toLocaleString('en-US') + ' ' + (labels[currency] || currency || 'ريال');
}

function pct(value) {
  return Math.round(value * 1000) / 10 + '%';
}

function countBy(rows, pick) {
  const map = new Map();
  for (const row of rows) {
    const key = pick(row);
    if (key == null || key === '') continue;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

function top(map) {
  let best = null;
  for (const [key, count] of map.entries()) {
    if (!best || count > best.count) best = { key, count };
  }
  return best;
}

function doneKeys(db, businessId) {
  return new Set(db.prepare('SELECT key FROM insight_decisions WHERE business_id = ?').all(businessId).map((row) => row.key));
}

// All seven rules for one clinic inside one period.
function build(db, businessId, options) {
  const opts = options || {};
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(businessId);
  if (!biz) return null;
  const from = opts.from || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  const to = opts.to || new Date().toISOString().slice(0, 10);
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const currency = biz.currency;
  const period = 'من ' + formatDateAr(from) + ' إلى ' + formatDateAr(to);

  // one computation for the whole app: the same rows the reports page counts
  const m = metrics.summary(db, businessId, { from, to, compare: false, light: true });
  const services = m.rows.services;
  const serviceById = new Map(services.map((row) => [row.id, row]));
  const avgPrice = m.kpis.avg_price;

  const bookings = m.rows.bookings;
  const confirmed = bookings.filter((row) => row.status === 'confirmed');
  const cancelled = bookings.filter((row) => isCancelled(row.status));

  const cards = [];
  const thin = [];
  const skip = doneKeys(db, businessId);

  /* ---- 1. a service that gets cancelled far more than the rest ---- */
  {
    const byService = new Map();
    for (const row of bookings) {
      const entry = byService.get(row.service_id) || { total: 0, cancelled: 0 };
      entry.total += 1;
      if (isCancelled(row.status)) entry.cancelled += 1;
      byService.set(row.service_id, entry);
    }
    const rateAll = bookings.length ? cancelled.length / bookings.length : 0;
    const hits = [];
    for (const [serviceId, entry] of byService.entries()) {
      if (entry.total < MIN_BOOKINGS || !entry.cancelled) continue;
      const rate = entry.cancelled / entry.total;
      if (rate < 0.25 || rate < rateAll * 1.5) continue;
      const service = serviceById.get(serviceId) || {};
      hits.push({
        key: 'cancel:' + serviceId,
        rule: 'cancel_rate',
        title: '«' + (service.name || 'خدمة') + '» تتلغي أكثر من غيرها',
        number: entry.cancelled + ' من ' + entry.total + ' موعد',
        numberLabel: 'نسبة الإلغاء ' + pct(rate) + ' مقابل ' + pct(rateAll) + ' للعيادة',
        period,
        why: 'كل موعد يلغي يضيع فيه وقت الدكتور، والموعد الفاضي ما يرجع فلوس. لو قلّلنا الإلغاء هنا رجع ' +
          money(entry.cancelled * Number(service.price || 0), currency) + ' تقديري.',
        action: { type: 'post', act: 'enable_reminder', label: 'شغّل تذكير قبل ٢٤ ساعة', key: 'cancel:' + serviceId },
        evidence: [
          { label: 'حجوزات الخدمة', value: String(entry.total) },
          { label: 'ملغاة', value: String(entry.cancelled) },
          { label: 'نسبة الإلغاء', value: pct(rate) },
          { label: 'معدل العيادة', value: pct(rateAll) },
          { label: 'قيمة تقديرية', value: money(entry.cancelled * Number(service.price || 0), currency) },
        ],
        worth: entry.cancelled * Number(service.price || 0),
        thin: false,
      });
    }
    hits.sort((a, b) => b.worth - a.worth);
    cards.push(...hits.slice(0, 2));
    if (!hits.length) {
      thin.push({
        key: 'cancel:none',
        rule: 'cancel_rate',
        title: 'إلغاء المواعيد',
        number: 'محتاج بيانات أكتر',
        numberLabel: bookings.length < MIN_BOOKINGS
          ? 'لازم ' + MIN_BOOKINGS + ' حجوزات على الأقل، عندنا ' + bookings.length
          : 'ما فيه خدمة نسبة إلغائها أعلى من المعدل بوضوح',
        period,
        why: 'نقارن نسبة إلغاء كل خدمة بمعدل العيادة، وما نطلع نتيجة قبل ما يكون فيه حجوزات كافية.',
        action: null,
        evidence: [{ label: 'حجوزات الفترة', value: String(bookings.length) }, { label: 'ملغاة', value: String(cancelled.length) }],
        worth: 0,
        thin: true,
      });
    }
  }

  /* ---- 2. the busiest hour and the busiest day ---- */
  {
    const byHour = countBy(confirmed, (row) => hourOf(row.start_at));
    const byDay = countBy(confirmed, (row) => weekdayOf(String(row.start_at).slice(0, 10)));
    const peakHour = top(byHour);
    const peakDay = top(byDay);
    if (confirmed.length >= MIN_PEAK && peakHour && peakDay) {
      const share = peakHour.count / confirmed.length;
      cards.push({
        key: 'peak:hour',
        rule: 'busiest',
        title: 'الزحمة كلها على ' + hourLabel(peakHour.key) + ' و' + AR_WEEKDAYS[peakDay.key],
        number: peakHour.count + ' موعد في ' + hourLabel(peakHour.key) + ' · ' + peakDay.count + ' موعد يوم ' + AR_WEEKDAYS[peakDay.key],
        numberLabel: 'من ' + confirmed.length + ' موعد مؤكد',
        period,
        why: 'ساعة واحدة فيها ' + pct(share) + ' من مواعيد العيادة. الموعد اللي ما يلقى مكان في هذي الساعة يروح لعيادة ثانية، ' +
          'وسعة زيادة هنا ترجع ' + money(peakHour.count * avgPrice * 0.2, currency) + ' تقديري.',
        action: { type: 'post', act: 'mark_done', label: 'تم — قررنا نضيف سعة في هذي الساعة', key: 'peak:hour' },
        evidence: [
          { label: 'أكثر ساعة', value: hourLabel(peakHour.key) + ' (' + peakHour.count + ')' },
          { label: 'أكثر يوم', value: AR_WEEKDAYS[peakDay.key] + ' (' + peakDay.count + ')' },
          { label: 'نصيب الساعة', value: pct(share) },
          { label: 'مواعيد مؤكدة', value: String(confirmed.length) },
        ],
        worth: peakHour.count * avgPrice * 0.2,
        thin: false,
      });
    } else {
      thin.push({
        key: 'peak:none',
        rule: 'busiest',
        title: 'أكثر ساعة وأكثر يوم',
        number: 'محتاج بيانات أكتر',
        numberLabel: 'لازم ' + MIN_PEAK + ' موعد مؤكد، عندنا ' + confirmed.length,
        period,
        why: 'ما نسمي ساعة «الأكثر ازدحامًا» قبل ما يكون فيه مواعيد كافية نقارن فيها.',
        action: null,
        evidence: [{ label: 'مواعيد مؤكدة', value: String(confirmed.length) }],
        worth: 0,
        thin: true,
      });
    }
  }

  /* ---- 3. hours that stay empty while the clinic is open ---- */
  {
    const hoursRows = db.prepare(
      `SELECT h.* FROM doctor_hours h JOIN doctors d ON d.id = h.doctor_id
        WHERE d.business_id = ? AND d.active = 1`
    ).all(businessId);
    const byWeekday = new Map();
    for (const row of hoursRows) {
      const list = byWeekday.get(row.weekday) || [];
      list.push(row);
      byWeekday.set(row.weekday, list);
    }
    const daysOff = new Set(
      db.prepare('SELECT date FROM days_off WHERE business_id = ? AND doctor_id IS NULL').all(businessId).map((row) => row.date)
    );
    const bookedByKey = new Map();
    for (const row of confirmed) {
      const key = String(row.start_at).slice(0, 10) + ' ' + hourOf(row.start_at);
      bookedByKey.set(key, (bookedByKey.get(key) || 0) + 1);
    }

    let openDays = 0;
    let idleSlots = 0;
    const idleByHour = new Map();
    for (const day of eachDay(from, to)) {
      if (day > today || daysOff.has(day)) continue;
      const ranges = byWeekday.get(weekdayOf(day)) || [];
      if (!ranges.length) continue;
      openDays += 1;
      for (let hour = 0; hour < 24; hour++) {
        const capacity = ranges.filter((range) => {
          const open = Number(String(range.start_time).slice(0, 2));
          const close = Number(String(range.end_time).slice(0, 2));
          return hour >= open && hour < Math.max(close, open + 1);
        }).length;
        if (!capacity) continue;
        const booked = bookedByKey.get(day + ' ' + hour) || 0;
        if (booked === 0) {
          idleSlots += capacity;
          idleByHour.set(hour, (idleByHour.get(hour) || 0) + 1);
        }
      }
    }
    const idleTop = top(idleByHour);
    // a clinic with no bookings yet has no demand to fill, so no campaign card
    if (bookings.length > 0 && openDays >= MIN_OPEN_DAYS && idleTop && idleSlots > 0) {
      cards.push({
        key: 'idle:' + idleTop.key,
        rule: 'idle_hours',
        title: 'ساعة ' + hourLabel(idleTop.key) + ' فاضية في ' + idleTop.count + ' يوم',
        number: idleSlots + ' موعد فاضي',
        numberLabel: 'على ' + openDays + ' يوم دوام',
        period,
        why: 'الدكتور موجود والوقت محجوز للعيادة، وما فيه مريض. لو عبيّنا ربعها يرجع ' +
          money(idleSlots * avgPrice * 0.25, currency) + ' تقديري.',
        action: { type: 'post', act: 'create_campaign', label: 'جهّز حملة لملء الساعة', key: 'idle:' + idleTop.key, hour: idleTop.key },
        evidence: [
          { label: 'أيام الدوام', value: String(openDays) },
          { label: 'مواعيد فاضية', value: String(idleSlots) },
          { label: 'أكثر ساعة فاضية', value: hourLabel(idleTop.key) + ' (' + idleTop.count + ' يوم)' },
          { label: 'متوسط سعر الخدمة', value: money(avgPrice, currency) },
        ],
        worth: idleSlots * avgPrice * 0.25,
        thin: false,
      });
    } else {
      thin.push({
        key: 'idle:none',
        rule: 'idle_hours',
        title: 'الساعات الفاضية',
        number: 'محتاج بيانات أكتر',
        numberLabel: 'لازم ' + MIN_OPEN_DAYS + ' يوم دوام في الفترة، عندنا ' + openDays,
        period,
        why: 'ما نقول إن ساعة فاضية قبل ما نشوف دوام كافي في الفترة.',
        action: null,
        evidence: [{ label: 'أيام الدوام', value: String(openDays) }],
        worth: 0,
        thin: true,
      });
    }
  }

  /* ---- 4. a service patients asked for and the clinic does not offer ---- */
  {
    const rows = insights.eventsOf(db, businessId, 'unmet_service', from, to);
    const groups = insights.cluster(rows);
    const best = groups.find((group) => group.count >= MIN_UNMET);
    if (best) {
      cards.push({
        key: 'unmet:' + best.key,
        rule: 'unmet_demand',
        title: 'الناس تسأل عن ' + best.label + ' وماهو عندكم',
        number: best.count + ' استفسار',
        numberLabel: 'من ' + best.sessionCount + ' محادثة',
        period,
        why: 'كل واحد من هؤلاء دخل يسأل عن خدمة وطلع بدون حجز. لو أضفتها، هذي الطلبات تتحول لحجوزات بقيمة تقديرية ' +
          money(best.count * avgPrice, currency) + '.',
        action: { type: 'post', act: 'add_service', label: 'أضف الخدمة للعيادة', key: 'unmet:' + best.key, name: best.label },
        evidence: [
          { label: 'مرات السؤال', value: String(best.count) },
          { label: 'محادثات مختلفة', value: String(best.sessionCount) },
          { label: 'أمثلة', value: best.samples.slice(0, 2).join(' · ') || '—' },
        ],
        worth: best.count * avgPrice,
        thin: false,
      });
    } else {
      thin.push({
        key: 'unmet:none',
        rule: 'unmet_demand',
        title: 'خدمات يسألون عنها وماهي موجودة',
        number: 'محتاج بيانات أكتر',
        numberLabel: 'لازم ' + MIN_UNMET + ' أسئلة عن نفس الخدمة، عندنا ' + rows.length,
        period,
        why: 'نسجل كل سؤال عن خدمة غير مسجلة، وما نرشح خدمة قبل ما يتكرر السؤال.',
        action: null,
        evidence: [{ label: 'أسئلة مسجلة', value: String(rows.length) }],
        worth: 0,
        thin: true,
      });
    }
  }

  /* ---- 5. questions the bot could not answer ---- */
  {
    const rows = insights.eventsOf(db, businessId, 'unsure', from, to);
    const groups = insights.cluster(rows);
    const best = groups.find((group) => group.count >= MIN_UNSURE);
    if (best) {
      cards.push({
        key: 'unsure:' + best.key,
        rule: 'unanswered',
        title: 'سؤال يتكرر والبوت ما يعرف جوابه: ' + best.label,
        number: best.count + ' مرة',
        numberLabel: 'في ' + best.sessionCount + ' محادثة',
        period,
        why: 'كل مرة البوت ما يعرف، إما يحول لموظف أو يخسر العميل. جواب واحد في قاعدة المعرفة يغطيها كلها.',
        action: { type: 'link', act: 'add_knowledge', label: 'أضف الجواب لقاعدة المعرفة', key: 'unsure:' + best.key, topic: best.samples[0] || best.label },
        evidence: [
          { label: 'مرات السؤال', value: String(best.count) },
          { label: 'أمثلة', value: best.samples.slice(0, 2).join(' · ') || '—' },
        ],
        worth: best.count * avgPrice * 0.5,
        thin: false,
      });
    } else {
      thin.push({
        key: 'unsure:none',
        rule: 'unanswered',
        title: 'أسئلة البوت ما عرف يجاوبها',
        number: 'محتاج بيانات أكتر',
        numberLabel: 'لازم ' + MIN_UNSURE + ' أسئلة متكررة، عندنا ' + rows.length,
        period,
        why: 'نسجل كل سؤال ما لقى جواب في قاعدة المعرفة، وننتظر يتكرر قبل ما نرشح إضافة.',
        action: null,
        evidence: [{ label: 'أسئلة مسجلة', value: String(rows.length) }],
        worth: 0,
        thin: true,
      });
    }
  }

  /* ---- 6. handoffs that keep landing on the same topic ---- */
  {
    const rows = db.prepare('SELECT * FROM handoffs WHERE business_id = ? ORDER BY id').all(businessId).filter((row) => {
      const day = String(row.created_at || '').slice(0, 10);
      return day >= from && day <= to;
    });
    const groups = insights.cluster(rows.map((row) => ({ topic: row.service_name || row.question || '', topic_key: null, session_id: row.session_id })));
    const best = groups[0];
    if (best && rows.length >= MIN_HANDOFF && best.count / rows.length >= 0.5) {
      cards.push({
        key: 'handoff:' + best.key,
        rule: 'handoff_topic',
        title: 'التحويلات كلها على ' + best.label,
        number: best.count + ' من ' + rows.length + ' تحويل',
        numberLabel: 'نصيب الموضوع ' + pct(best.count / rows.length),
        period,
        why: 'كل تحويل لموظف يوقف البوت ويرفع شغل الاستقبال. الموضوع اللي يتكرر يستاهل جواب جاهز عشان البوت يقفله بنفسه.',
        action: { type: 'link', act: 'add_knowledge', label: 'أضف جواب للموضوع', key: 'handoff:' + best.key, topic: best.samples[0] || best.label },
        evidence: [
          { label: 'تحويلات الفترة', value: String(rows.length) },
          { label: 'على هذا الموضوع', value: String(best.count) },
        ],
        worth: best.count * avgPrice * 0.3,
        thin: false,
      });
    } else {
      thin.push({
        key: 'handoff:none',
        rule: 'handoff_topic',
        title: 'مواضيع التحويل للموظف',
        number: 'محتاج بيانات أكتر',
        numberLabel: 'لازم ' + MIN_HANDOFF + ' تحويلات، عندنا ' + rows.length,
        period,
        why: 'ما نرشح أتمتة موضوع قبل ما نشوف تحويلات كافية عليه.',
        action: null,
        evidence: [{ label: 'تحويلات الفترة', value: String(rows.length) }],
        worth: 0,
        thin: true,
      });
    }
  }

  /* ---- 7. days patients asked for that had nothing free ---- */
  {
    const rows = insights.eventsOf(db, businessId, 'no_availability', from, to);
    const byWeekday = new Map();
    for (const row of rows) {
      const day = String(row.detail || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const key = weekdayOf(day);
      const entry = byWeekday.get(key) || { count: 0, days: new Set() };
      entry.count += 1;
      entry.days.add(day);
      byWeekday.set(key, entry);
    }
    const best = top(new Map(Array.from(byWeekday.entries()).map(([key, entry]) => [key, entry.count])));
    if (best && best.count >= MIN_NO_SLOT) {
      const entry = byWeekday.get(best.key);
      cards.push({
        key: 'noslot:' + best.key,
        rule: 'no_availability',
        title: 'طلبات على ' + AR_WEEKDAYS[best.key] + ' وما فيه مواعيد',
        number: best.count + ' طلب',
        numberLabel: 'على ' + entry.days.size + ' يوم مختلف',
        period,
        why: 'المريض طلب يوم وما لقى موعد، وأغلبهم ما يرجع يسأل تاني. فتح ساعات إضافية في هذا اليوم يرجع بعضهم بقيمة تقديرية ' +
          money(best.count * avgPrice * 0.5, currency) + '.',
        action: { type: 'post', act: 'mark_done', label: 'تم — قررنا نوسع دوام ' + AR_WEEKDAYS[best.key], key: 'noslot:' + best.key },
        evidence: [
          { label: 'طلبات بلا موعد', value: String(best.count) },
          { label: 'أيام متأثرة', value: String(entry.days.size) },
          { label: 'اليوم', value: AR_WEEKDAYS[best.key] },
        ],
        worth: best.count * avgPrice * 0.5,
        thin: false,
      });
    } else {
      thin.push({
        key: 'noslot:none',
        rule: 'no_availability',
        title: 'أيام طلبوها وما لقوا موعد',
        number: 'محتاج بيانات أكتر',
        numberLabel: 'لازم ' + MIN_NO_SLOT + ' طلبات على نفس اليوم، عندنا ' + rows.length,
        period,
        why: 'نسجل كل طلب ما لقى موعد، وننتظر يتكرر على نفس اليوم قبل ما نرشح توسيع الدوام.',
        action: null,
        evidence: [{ label: 'طلبات مسجلة', value: String(rows.length) }],
        worth: 0,
        thin: true,
      });
    }
  }

  const active = cards
    .filter((card) => !skip.has(card.key))
    .sort((a, b) => b.worth - a.worth);
  const thinCards = thin.filter((card) => !skip.has(card.key));
  const eventCount = db.prepare('SELECT COUNT(*) c FROM insight_events WHERE business_id = ?').get(businessId).c;
  const handoffCount = db.prepare('SELECT COUNT(*) c FROM handoffs WHERE business_id = ?').get(businessId).c;

  return {
    business: { id: biz.id, name: biz.name, currency },
    from,
    to,
    period,
    avgPrice,
    summary: {
      booked: m.kpis.booked,
      confirmed: m.kpis.confirmed,
      // a cancelled appointment and a no-show are the same lost slot to the clinic
      cancelled: m.kpis.canceled + m.kpis.no_show,
      completed: m.kpis.passed,
    },
    cards: active,
    thin: thinCards,
    empty: bookings.length === 0 && eventCount === 0 && handoffCount === 0,
    done: Array.from(skip),
  };
}

function markDone(db, businessId, key, note, action) {
  if (!businessId || !key) return null;
  db.prepare(
    "INSERT INTO insight_decisions (business_id, key, action, note) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(business_id, key) DO UPDATE SET action = excluded.action, note = excluded.note, created_at = datetime('now')"
  ).run(businessId, String(key).slice(0, 120), action || 'done', String(note || '').slice(0, 300) || null);
  return db.prepare('SELECT * FROM insight_decisions WHERE business_id = ? AND key = ?').get(businessId, key);
}

module.exports = { build, markDone, isCancelled, hourLabel, eachDay, MIN_BOOKINGS, MIN_PEAK, MIN_OPEN_DAYS };
