'use strict';
// The decisions page: seven rules over the clinic's own rows. Each one either
// finds something worth acting on, or says in plain Arabic that there is not
// enough data yet. Nothing here is estimated except the money, which is always
// labelled as an estimate at the service price.

const { weekdayOf, AR_WEEKDAYS, formatDateAr, formatTimeAr } = require('./time');
const insights = require('./insights');
const metrics = require('./metrics');
const i18n = require('./i18n');

const EN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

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

function hourLabel(hour, lang) {
  const hhmm = String(hour).padStart(2, '0') + ':00';
  return lang === 'en' ? i18n.timeEn(hhmm) : formatTimeAr(hhmm);
}

function money(amount, currency, lang) {
  const labels = { SAR: 'ريال', AED: 'درهم', KWD: 'دينار', QAR: 'ريال', BHD: 'دينار', OMR: 'ريال' };
  const unit = lang === 'en' ? (currency || 'SAR') : (labels[currency] || currency || 'ريال');
  return Number(Math.round(amount || 0)).toLocaleString('en-US') + ' ' + unit;
}

// One sentence from the language map, with its numbers dropped in.
function fill(text, vars) {
  let out = text;
  for (const key of Object.keys(vars || {})) out = out.split('{' + key + '}').join(String(vars[key]));
  return out;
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
  const lang = opts.lang || 'ar';
  const t = (text) => i18n.t(lang, text);
  const week = (key) => (lang === 'en' ? EN_WEEKDAYS[key] : AR_WEEKDAYS[key]);
  const day = (iso) => (lang === 'en' ? i18n.dateEn(iso, false) : formatDateAr(iso));
  const cash = (amount) => money(amount, currency, lang);
  const period = lang === 'en' ? 'from ' + day(from) + ' to ' + day(to) : 'من ' + formatDateAr(from) + ' إلى ' + formatDateAr(to);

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
        title: fill(t('«{s}» تتلغي أكثر من غيرها'), { s: service.name || t('خدمة') }),
        number: fill(t('{c} من {m} موعد'), { c: entry.cancelled, m: entry.total }),
        numberLabel: fill(t('نسبة الإلغاء {a} مقابل {b} للعيادة'), { a: pct(rate), b: pct(rateAll) }),
        period,
        why: fill(t('كل موعد يلغي يضيع فيه وقت الدكتور، والموعد الفاضي ما يرجع فلوس. لو قلّلنا الإلغاء هنا رجع {m} تقديري.'),
          { m: cash(entry.cancelled * Number(service.price || 0)) }),
        action: { type: 'post', act: 'enable_reminder', label: t('شغّل تذكير قبل ٢٤ ساعة'), key: 'cancel:' + serviceId },
        evidence: [
          { label: t('حجوزات الخدمة'), value: String(entry.total) },
          { label: t('ملغاة'), value: String(entry.cancelled) },
          { label: t('نسبة الإلغاء'), value: pct(rate) },
          { label: t('معدل العيادة'), value: pct(rateAll) },
          { label: t('قيمة تقديرية'), value: cash(entry.cancelled * Number(service.price || 0)) },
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
        title: t('إلغاء المواعيد'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: bookings.length < MIN_BOOKINGS
          ? fill(t('لازم {n} حجوزات على الأقل، عندنا {m}'), { n: MIN_BOOKINGS, m: bookings.length })
          : t('ما فيه خدمة نسبة إلغائها أعلى من المعدل بوضوح'),
        period,
        why: t('نقارن نسبة إلغاء كل خدمة بمعدل العيادة، وما نطلع نتيجة قبل ما يكون فيه حجوزات كافية.'),
        action: null,
        evidence: [{ label: t('حجوزات الفترة'), value: String(bookings.length) }, { label: t('ملغاة'), value: String(cancelled.length) }],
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
        title: fill(t('الزحمة كلها على {h} و{d}'), { h: hourLabel(peakHour.key, lang), d: week(peakDay.key) }),
        number: fill(t('{a} موعد في {h} · {b} موعد يوم {d}'), { a: peakHour.count, h: hourLabel(peakHour.key, lang), b: peakDay.count, d: week(peakDay.key) }),
        numberLabel: fill(t('من {n} موعد مؤكد'), { n: confirmed.length }),
        period,
        why: fill(t('ساعة واحدة فيها {p} من مواعيد العيادة. الموعد اللي ما يلقى مكان في هذي الساعة يروح لعيادة ثانية، وسعة زيادة هنا ترجع {m} تقديري.'),
          { p: pct(share), m: cash(peakHour.count * avgPrice * 0.2) }),
        action: { type: 'post', act: 'mark_done', label: t('تم — قررنا نضيف سعة في هذي الساعة'), key: 'peak:hour' },
        evidence: [
          { label: t('أكثر ساعة'), value: hourLabel(peakHour.key, lang) + ' (' + peakHour.count + ')' },
          { label: t('أكثر يوم'), value: week(peakDay.key) + ' (' + peakDay.count + ')' },
          { label: t('نصيب الساعة'), value: pct(share) },
          { label: t('مواعيد مؤكدة'), value: String(confirmed.length) },
        ],
        worth: peakHour.count * avgPrice * 0.2,
        thin: false,
      });
    } else {
      thin.push({
        key: 'peak:none',
        rule: 'busiest',
        title: t('أكثر ساعة وأكثر يوم'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: fill(t('لازم {n} موعد مؤكد، عندنا {m}'), { n: MIN_PEAK, m: confirmed.length }),
        period,
        why: t('ما نسمي ساعة «الأكثر ازدحامًا» قبل ما يكون فيه مواعيد كافية نقارن فيها.'),
        action: null,
        evidence: [{ label: t('مواعيد مؤكدة'), value: String(confirmed.length) }],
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
        title: fill(t('ساعة {h} فاضية في {n} يوم'), { h: hourLabel(idleTop.key, lang), n: idleTop.count }),
        number: fill(t('{n} موعد فاضي'), { n: idleSlots }),
        numberLabel: fill(t('على {n} يوم دوام'), { n: openDays }),
        period,
        why: fill(t('الدكتور موجود والوقت محجوز للعيادة، وما فيه مريض. لو عبيّنا ربعها يرجع {m} تقديري.'),
          { m: cash(idleSlots * avgPrice * 0.25) }),
        action: { type: 'post', act: 'create_campaign', label: t('جهّز حملة لملء الساعة'), key: 'idle:' + idleTop.key, hour: idleTop.key },
        evidence: [
          { label: t('أيام الدوام'), value: String(openDays) },
          { label: t('مواعيد فاضية'), value: String(idleSlots) },
          { label: t('أكثر ساعة فاضية'), value: hourLabel(idleTop.key, lang) + ' (' + fill(t('{n} يوم'), { n: idleTop.count }) + ')' },
          { label: t('متوسط سعر الخدمة'), value: cash(avgPrice) },
        ],
        worth: idleSlots * avgPrice * 0.25,
        thin: false,
      });
    } else {
      thin.push({
        key: 'idle:none',
        rule: 'idle_hours',
        title: t('الساعات الفاضية'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: fill(t('لازم {n} يوم دوام في الفترة، عندنا {m}'), { n: MIN_OPEN_DAYS, m: openDays }),
        period,
        why: t('ما نقول إن ساعة فاضية قبل ما نشوف دوام كافي في الفترة.'),
        action: null,
        evidence: [{ label: t('أيام الدوام'), value: String(openDays) }],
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
        title: fill(t('الناس تسأل عن {s} وماهو عندكم'), { s: best.label }),
        number: fill(t('{n} استفسار'), { n: best.count }),
        numberLabel: fill(t('من {n} محادثة'), { n: best.sessionCount }),
        period,
        why: fill(t('كل واحد من هؤلاء دخل يسأل عن خدمة وطلع بدون حجز. لو أضفتها، هذي الطلبات تتحول لحجوزات بقيمة تقديرية {m}.'),
          { m: cash(best.count * avgPrice) }),
        action: { type: 'post', act: 'add_service', label: t('أضف الخدمة للعيادة'), key: 'unmet:' + best.key, name: best.label },
        evidence: [
          { label: t('مرات السؤال'), value: String(best.count) },
          { label: t('محادثات مختلفة'), value: String(best.sessionCount) },
          { label: t('أمثلة'), value: best.samples.slice(0, 2).join(' · ') || '—' },
        ],
        worth: best.count * avgPrice,
        thin: false,
      });
    } else {
      thin.push({
        key: 'unmet:none',
        rule: 'unmet_demand',
        title: t('خدمات يسألون عنها وماهي موجودة'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: fill(t('لازم {n} أسئلة عن نفس الخدمة، عندنا {m}'), { n: MIN_UNMET, m: rows.length }),
        period,
        why: t('نسجل كل سؤال عن خدمة غير مسجلة، وما نرشح خدمة قبل ما يتكرر السؤال.'),
        action: null,
        evidence: [{ label: t('أسئلة مسجلة'), value: String(rows.length) }],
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
        title: fill(t('سؤال يتكرر والبوت ما يعرف جوابه: {s}'), { s: best.label }),
        number: fill(t('{n} مرة'), { n: best.count }),
        numberLabel: fill(t('في {n} محادثة'), { n: best.sessionCount }),
        period,
        why: t('كل مرة البوت ما يعرف، إما يحول لموظف أو يخسر العميل. جواب واحد في قاعدة المعرفة يغطيها كلها.'),
        action: { type: 'link', act: 'add_knowledge', label: t('أضف الجواب لقاعدة المعرفة'), key: 'unsure:' + best.key, topic: best.samples[0] || best.label },
        evidence: [
          { label: t('مرات السؤال'), value: String(best.count) },
          { label: t('أمثلة'), value: best.samples.slice(0, 2).join(' · ') || '—' },
        ],
        worth: best.count * avgPrice * 0.5,
        thin: false,
      });
    } else {
      thin.push({
        key: 'unsure:none',
        rule: 'unanswered',
        title: t('أسئلة البوت ما عرف يجاوبها'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: fill(t('لازم {n} أسئلة متكررة، عندنا {m}'), { n: MIN_UNSURE, m: rows.length }),
        period,
        why: t('نسجل كل سؤال ما لقى جواب في قاعدة المعرفة، وننتظر يتكرر قبل ما نرشح إضافة.'),
        action: null,
        evidence: [{ label: t('أسئلة مسجلة'), value: String(rows.length) }],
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
        title: fill(t('التحويلات كلها على {s}'), { s: best.label }),
        number: fill(t('{a} من {b} تحويل'), { a: best.count, b: rows.length }),
        numberLabel: fill(t('نصيب الموضوع {p}'), { p: pct(best.count / rows.length) }),
        period,
        why: t('كل تحويل لموظف يوقف البوت ويرفع شغل الاستقبال. الموضوع اللي يتكرر يستاهل جواب جاهز عشان البوت يقفله بنفسه.'),
        action: { type: 'link', act: 'add_knowledge', label: t('أضف جواب للموضوع'), key: 'handoff:' + best.key, topic: best.samples[0] || best.label },
        evidence: [
          { label: t('تحويلات الفترة'), value: String(rows.length) },
          { label: t('على هذا الموضوع'), value: String(best.count) },
        ],
        worth: best.count * avgPrice * 0.3,
        thin: false,
      });
    } else {
      thin.push({
        key: 'handoff:none',
        rule: 'handoff_topic',
        title: t('مواضيع التحويل للموظف'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: fill(t('لازم {n} تحويلات، عندنا {m}'), { n: MIN_HANDOFF, m: rows.length }),
        period,
        why: t('ما نرشح أتمتة موضوع قبل ما نشوف تحويلات كافية عليه.'),
        action: null,
        evidence: [{ label: t('تحويلات الفترة'), value: String(rows.length) }],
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
        title: fill(t('طلبات على {d} وما فيه مواعيد'), { d: week(best.key) }),
        number: fill(t('{n} طلب'), { n: best.count }),
        numberLabel: fill(t('على {n} يوم مختلف'), { n: entry.days.size }),
        period,
        why: fill(t('المريض طلب يوم وما لقى موعد، وأغلبهم ما يرجع يسأل تاني. فتح ساعات إضافية في هذا اليوم يرجع بعضهم بقيمة تقديرية {m}.'),
          { m: cash(best.count * avgPrice * 0.5) }),
        action: { type: 'post', act: 'mark_done', label: fill(t('تم — قررنا نوسع دوام {d}'), { d: week(best.key) }), key: 'noslot:' + best.key },
        evidence: [
          { label: t('طلبات بلا موعد'), value: String(best.count) },
          { label: t('أيام متأثرة'), value: String(entry.days.size) },
          { label: t('اليوم'), value: week(best.key) },
        ],
        worth: best.count * avgPrice * 0.5,
        thin: false,
      });
    } else {
      thin.push({
        key: 'noslot:none',
        rule: 'no_availability',
        title: t('أيام طلبوها وما لقوا موعد'),
        number: t('محتاج بيانات أكتر'),
        numberLabel: fill(t('لازم {n} طلبات على نفس اليوم، عندنا {m}'), { n: MIN_NO_SLOT, m: rows.length }),
        period,
        why: t('نسجل كل طلب ما لقى موعد، وننتظر يتكرر على نفس اليوم قبل ما نرشح توسيع الدوام.'),
        action: null,
        evidence: [{ label: t('طلبات مسجلة'), value: String(rows.length) }],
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
