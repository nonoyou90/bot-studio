'use strict';
// Small date/time helpers. All booking times are stored as clinic-local
// "YYYY-MM-DD HH:MM" strings so no timezone math is needed for slot logic.

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function normalizeDigits(input) {
  return String(input == null ? '' : input)
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}

function pad(n) { return String(n).padStart(2, '0'); }

// A test that pins the clock pins every reading of it: BOT_CLOCK holds an
// instant, and the suite sets it so a run at 02:00 and a run at 10:00 test the
// same product. Nothing sets it outside a test, so the product reads the wall.
function pinnedNow() {
  const raw = process.env.BOT_CLOCK;
  if (!raw) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

// Current wall-clock date/time inside a clinic timezone.
function nowParts(timezone, at) {
  const tz = timezone || 'Asia/Riyadh';
  // A sweep that was handed a clock must read that clock here too, or its
  // quiet hours come from the wall while its candidates come from the argument.
  const moment = at == null ? (pinnedNow() || new Date()) : new Date(at);
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(moment);
  } catch (e) {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(moment);
  }
  const p = {};
  for (const item of parts) p[item.type] = item.value;
  let hour = p.hour === '24' ? '00' : p.hour;
  const date = `${p.year}-${p.month}-${p.day}`;
  const time = `${pad(hour)}:${p.minute}`;
  return { date, time, weekday: weekdayOf(date), minutes: toMinutes(time) };
}

function weekdayOf(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  return d.getUTCDay(); // 0 = Sunday
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function toMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function fromMinutes(mins) {
  return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
}

const AR_WEEKDAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

// One numeral system in the whole product: Western digits inside Arabic text, the
// same ones WhatsApp prints. This used to fold digits to Arabic-Indic for a few
// screens, which left two systems on one page; it now leaves the number alone.
function arDigits(value) {
  return String(value == null ? '' : value);
}

function formatDateAr(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr);
  const wd = AR_WEEKDAYS[weekdayOf(dateStr)];
  return `${wd} ${d} ${AR_MONTHS[m - 1]}`;
}

function formatTimeAr(hhmm) {
  const mins = toMinutes(hhmm);
  if (mins == null) return String(hhmm);
  const h24 = Math.floor(mins / 60);
  const mm = mins % 60;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const suffix = h24 < 12 ? 'ص' : 'م';
  return `${h12}:${pad(mm)} ${suffix}`;
}

function normalizeArabic(text) {
  return normalizeDigits(text)
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '') // diacritics + tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

const WEEKDAY_WORDS = [
  { key: 'الاحد', day: 0 }, { key: 'احد', day: 0 },
  { key: 'الاثنين', day: 1 }, { key: 'الاثنين', day: 1 }, { key: 'اثنين', day: 1 },
  { key: 'الثلاثاء', day: 2 }, { key: 'ثلاثاء', day: 2 },
  { key: 'الاربعاء', day: 3 }, { key: 'اربعاء', day: 3 },
  { key: 'الخميس', day: 4 }, { key: 'خميس', day: 4 },
  { key: 'الجمعه', day: 5 }, { key: 'جمعه', day: 5 },
  { key: 'السبت', day: 6 }, { key: 'سبت', day: 6 },
];

// Which weekday a message is about ("والجمعة؟"), or null. The long forms are
// checked first so "الأحد" is not read as "احد" inside another word.
function weekdayFromText(input) {
  const text = normalizeDigits(normalizeArabic(input)).toLowerCase();
  if (!text) return null;
  for (const w of WEEKDAY_WORDS) {
    if (w.key.startsWith('ال') && text.includes(w.key)) return w.day;
  }
  for (const w of WEEKDAY_WORDS) {
    if (new RegExp('(^|[\\s،,.؟?!])' + w.key + '([\\s،,.؟?!]|$)').test(text)) return w.day;
  }
  return null;
}

// Parse a date the customer typed. Returns YYYY-MM-DD or null.
function parseDate(input, todayStr) {
  const today = todayStr || nowParts('UTC').date;
  const raw = normalizeArabic(input).toLowerCase();
  const text = normalizeDigits(raw);

  if (!text) return null;
  if (/(^|\s)اليوم(\s|$)/.test(text)) return today;
  if (/النهارده|النهاردة|انهارده/.test(text)) return today;
  if (/بعد\s*بكر|بعد\s*بكره/.test(text)) return addDays(today, 2);
  if (/بكر|باكر|غدا|غدًا|باجر/.test(text)) return addDays(today, 1);
  // «الأسبوع الجاي» is a real answer to "which day": the same weekday next week,
  // which is the first day of the coming week a person means when they say it.
  if (/الاسبوع|اسبوع|الاسبوعين/.test(text) && /جاي|جاي|القادم|قادم|الجي|التالي|تالي/.test(text)) return addDays(today, 7);

  const iso = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (iso) {
    const d = `${iso[1]}-${pad(iso[2])}-${pad(iso[3])}`;
    return isValidDate(d) ? d : null;
  }

  // «12 ديسمبر» - the way the clinic's own screens print a date, and the only
  // shape that cannot be read two ways.
  const named = /(^|\s)(\d{1,2})\s+(يناير|فبراير|مارس|ابريل|أبريل|مايو|يونيو|يوليو|اغسطس|أغسطس|سبتمبر|اكتوبر|أكتوبر|نوفمبر|ديسمبر)/.exec(text);
  if (named) {
    const day = Number(named[2]);
    const months = ['يناير', 'فبراير', 'مارس', 'ابريل', 'مايو', 'يونيو', 'يوليو', 'اغسطس', 'سبتمبر', 'اكتوبر', 'نوفمبر', 'ديسمبر'];
    const month = months.indexOf(named[3].replace('أ', 'ا')) + 1;
    let year = Number(today.slice(0, 4));
    // A month already behind us means next year, not a date in the past.
    if (month < Number(today.slice(5, 7))) year += 1;
    const d = `${year}-${pad(month)}-${pad(day)}`;
    return isValidDate(d) ? d : null;
  }

  const dmy = /(^|\s)(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?:\s*[\/\-.]\s*(\d{2,4}))?(\s|$)/.exec(text);
  if (dmy) {
    let year = dmy[4] ? Number(dmy[4]) : Number(today.slice(0, 4));
    if (year < 100) year += 2000;
    const d = `${year}-${pad(dmy[3])}-${pad(dmy[2])}`;
    return isValidDate(d) ? d : null;
  }

  for (const w of WEEKDAY_WORDS) {
    if (text.includes(w.key)) {
      const todayWd = weekdayOf(today);
      let ahead = (w.day - todayWd + 7) % 7;
      if (ahead === 0) ahead = 7;
      return addDays(today, ahead);
    }
  }
  return null;
}

function isValidDate(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr));
  if (!m) return false;
  const d = new Date(dateStr + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateStr;
}

// Parse a time the customer typed ("10:00", "10", "١٠", "10 ص", "4 العصر").
function parseTime(input) {
  const text = normalizeDigits(normalizeArabic(input));
  const hm = /(\d{1,2})\s*[:.]\s*(\d{2})/.exec(text);
  if (hm) return `${pad(hm[1])}:${pad(hm[2])}`;
  const h = /(^|\s)(\d{1,2})(\s|$)/.exec(text);
  if (h) {
    let hour = Number(h[2]);
    if (hour <= 11 && /(^|\s)(م|مساء|العصر|الليل|بعد الظهر)(\s|$)/.test(text)) hour += 12;
    if (hour < 8 && /(^|\s)(م|مساء|العصر|الليل)(\s|$)/.test(text)) hour += 12;
    return `${pad(hour)}:00`;
  }
  return null;
}

// A clinic writes a booking as a wall-clock time in its own timezone ('2026-12-07
// 16:30'). A reminder needs the instant that corresponds to, so a mail that goes
// out at 16:30 minus a day lands a day before the appointment wherever the clinic
// is. Two passes settle the daylight-saving edge.
function tzOffsetMs(instant, timezone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const parts = {};
  for (const part of dtf.formatToParts(new Date(instant))) parts[part.type] = part.value;
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return asUtc - instant;
}

function toInstant(wall, timezone) {
  const text = String(wall || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text)) return null;
  const naive = Date.parse(text.replace(' ', 'T').slice(0, 16) + ':00Z');
  if (!Number.isFinite(naive)) return null;
  if (!timezone) return new Date(naive).toISOString();
  let guess = naive;
  for (let i = 0; i < 2; i += 1) guess = naive - tzOffsetMs(guess, timezone);
  return new Date(guess).toISOString();
}

module.exports = {
  toInstant,
  normalizeDigits, normalizeArabic, nowParts, weekdayOf, addDays, toMinutes,
  fromMinutes, formatDateAr, formatTimeAr, arDigits, parseDate, parseTime, isValidDate, weekdayFromText,
  AR_WEEKDAYS, AR_MONTHS,
};
