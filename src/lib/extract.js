'use strict';
// Turns the text of a clinic's website into a structured draft (name, city,
// services with prices, hours, doctors) and then checks every fact against the
// page text. A price, phone number or opening time that the page does not
// contain is thrown away, never passed on to the owner as if it were real.

const { toAsciiDigits } = require('./sitefetch');

const SYSTEM = `أنت تقرأ نص موقع عيادة وتطلّع منه بيانات منظمة.
لا تخترع أي معلومة. أي شي غير مكتوب في النص خليه null أو مصفوفة فاضية.

رجّع JSON فقط، بدون أي كلام قبله أو بعده، بهذا الشكل بالضبط:
{
  "name": "اسم العيادة",
  "city": "المدينة",
  "address": "العنوان",
  "phone": "رقم الجوال أو الهاتف",
  "currency": "SAR أو AED أو EGP أو null",
  "hours": [{ "day": "الأحد", "open": "09:00", "close": "21:00" }],
  "services": [{ "name": "تنظيف الأسنان", "price": 200, "duration_minutes": 30 }],
  "doctors": [{ "name": "د. نورة العتيبي", "specialty": "تقويم" }],
  "notes": ["أي ملاحظة عن النص، مثل: الأسعار مكتوبة (تبدأ من)"]
}

قواعد صارمة:
1. السعر رقم فقط بدون عملة وبدون كلام. لو مكتوب "تبدأ من 196 ريال" حط 196 واذكر في notes إنه سعر يبدأ من. لو مكتوب سعر عرض مع سعر قديم ("بدلاً من 7,500")، خذ سعر العرض. لو ما فيه رقم أصلًا ("حسب الكشف"، "يختلف حسب الحالة")، خلي price = null.
2. لو الموقع ما فيه أسعار أصلًا، services ترجع بأسماء الخدمات و price = null لكل وحدة.
3. المدة بالدقائق (رقم). لو ما هي مذكورة، duration_minutes = null.
4. الأوقات بنظام 24 ساعة "HH:MM". لو الدوام مكتوب كلام (من تسعة الصبح لتسعة بالليل) حوّله. لو اليوم مقفول، لا تكتبه.
5. الدكاترة: أسماء زي ما هي مكتوبة، و specialty لو مذكور.
6. لا تضيف خدمة ولا دكتور ولا رقم مو موجود في النص.
7. currency: SAR للريال، AED للدرهم، EGP للجنيه. لو ما فيه أي سعر، null.`;

const DAY_WORDS = [
  [0, ['الأحد', 'الاحد', 'أحد', 'احد', 'sunday', 'sun']],
  [1, ['الإثنين', 'الاثنين', 'إثنين', 'اثنين', 'الأثنين', 'monday', 'mon']],
  [2, ['الثلاثاء', 'ثلاثاء', 'الثلوث', 'tuesday', 'tue', 'tues']],
  [3, ['الأربعاء', 'الاربعاء', 'أربعاء', 'اربعاء', 'wednesday', 'wed']],
  [4, ['الخميس', 'خميس', 'thursday', 'thu', 'thur', 'thurs']],
  [5, ['الجمعة', 'جمعة', 'friday', 'fri']],
  [6, ['السبت', 'سبت', 'saturday', 'sat']],
];

const CURRENCY_WORDS = [
  ['SAR', ['ر.س', 'ريال', 'ريال سعودي', 'sar', 'sr']],
  ['AED', ['د.إ', 'درهم', 'دراهم', 'aed', 'dirham']],
  ['EGP', ['ج.م', 'جنيه', 'جنيه مصري', 'egp']],
];

function normaliseText(value) {
  let text = toAsciiDigits(String(value == null ? '' : value)).toLowerCase();
  text = text.replace(/[\u066b\u066c]/g, ','); // Arabic decimal / thousands separators
  for (let i = 0; i < 3; i++) text = text.replace(/(\d),(\d)/g, '$1$2');
  return text.replace(/\s+/g, ' ').trim();
}

// The number appears on the page as a whole number, not as part of a longer one.
function textHasNumber(sourceText, number) {
  if (number == null || number === '') return false;
  const value = normaliseText(number);
  if (!/^\d+(\.\d+)?$/.test(value)) return false;
  const text = normaliseText(sourceText);
  const re = new RegExp('(^|[^0-9.])' + value.replace('.', '\\.') + '([^0-9.]|$)');
  return re.test(text);
}

function textHasPhone(sourceText, phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 7) return false;
  const text = String(sourceText || '').replace(/\D/g, '');
  return text.includes(digits) || text.includes(digits.slice(-7));
}

function textHasWords(sourceText, value) {
  const needle = normaliseText(value);
  if (!needle) return false;
  const haystack = normaliseText(sourceText);
  if (haystack.includes(needle)) return true;
  // "عيادة الابتسامة" on the page vs "الابتسامة" from the model
  const short = needle.replace(/^عيادة\s+/, '').replace(/^مركز\s+/, '');
  return short.length >= 3 && haystack.includes(short);
}

function cleanText(value, max) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text || /^(null|undefined|none|غير موجود|-)$/i.test(text)) return null;
  return text.slice(0, max || 120);
}

function parseJson(text) {
  let raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch (err) {
    return null;
  }
}

function weekdayOf(value) {
  const text = normaliseText(value).replace(/^ال/, '');
  for (const [index, words] of DAY_WORDS) {
    for (const word of words) {
      if (text === normaliseText(word).replace(/^ال/, '') || text.includes(normaliseText(word).replace(/^ال/, ''))) {
        return index;
      }
    }
  }
  if (/^[0-6]$/.test(text)) return Number(text);
  return null;
}

// "9:00" / "9" / "9 ص" / "9 PM" -> { hour, minute } on a 24 hour clock.
function parseClock(value) {
  const text = normaliseText(value);
  if (!text) return null;
  const m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|ص|م|صباحا|صباحاً|مساء|مساءً)?/.exec(text);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const suffix = (m[3] || '').toLowerCase();
  const isPm = /^(pm|م|مساء|مساءً)$/.test(suffix);
  const isAm = /^(am|ص|صباحا|صباحاً)$/.test(suffix);
  if (isPm && hour < 12) hour += 12;
  if (isAm && hour === 12) hour = 0;
  if (!isPm && !isAm && hour <= 7) hour += 12; // "من 9 إلى 9" -> evening close
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

// Hours are often written in words ("من التاسعة صباحاً حتى التاسعة مساءً"),
// so a clock time also counts as stated when its hour is written out.
const AR_HOUR_WORDS = {
  1: ['واحد', 'الواحدة', 'الأولى', 'اولى'],
  2: ['اثنين', 'اثنتين', 'الثانية', 'ثانيه'],
  3: ['ثلاثة', 'ثلاث', 'الثالثة'],
  4: ['أربعة', 'اربعة', 'أربع', 'الرابعة'],
  5: ['خمسة', 'خمس', 'الخامسة'],
  6: ['ستة', 'ست', 'السادسة'],
  7: ['سبعة', 'سبع', 'السابعة'],
  8: ['ثمانية', 'ثمان', 'الثامنة'],
  9: ['تسعة', 'تسع', 'التاسعة'],
  10: ['عشرة', 'عشر', 'العاشرة'],
  11: ['أحد عشر', 'احد عشر', 'الحادية عشرة'],
  12: ['اثنا عشر', 'الثانية عشرة'],
};
const EN_HOUR_WORDS = {
  1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six',
  7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve',
};

function hourIsWritten(sourceText, hour) {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const text = normaliseText(sourceText);
  const words = AR_HOUR_WORDS[h12] || [];
  if (words.some((word) => text.includes(normaliseText(word)))) return true;
  const en = EN_HOUR_WORDS[h12];
  return en ? new RegExp('(^|[^a-z])' + en + '([^a-z]|$)').test(text) : false;
}

function clockIsOnPage(sourceText, clock) {
  if (!clock) return false;
  const [h, m] = clock.split(':').map(Number);
  if (textHasNumber(sourceText, `${h}:${String(m).padStart(2, '0')}`)) return true;
  if (m === 0 && textHasNumber(sourceText, h)) return true;
  // 21:00 on the page may be written 9 مساءً
  if (h > 12 && m === 0 && textHasNumber(sourceText, h - 12)) return true;
  return hourIsWritten(sourceText, h);
}

function detectCurrency(sourceText, hint) {
  const text = normaliseText(sourceText);
  const wanted = cleanText(hint, 8);
  if (wanted && /^(SAR|AED|EGP)$/i.test(wanted)) {
    const code = wanted.toUpperCase();
    const words = (CURRENCY_WORDS.find((c) => c[0] === code) || [null, []])[1];
    if (words.some((w) => text.includes(normaliseText(w)))) return code;
  }
  let best = null;
  let bestHits = 0;
  for (const [code, words] of CURRENCY_WORDS) {
    const hits = words.reduce((sum, w) => sum + (text.includes(normaliseText(w)) ? 1 : 0), 0);
    if (hits > bestHits) {
      best = code;
      bestHits = hits;
    }
  }
  return best;
}

function sanitiseDraft(raw, sourceText) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const warnings = [];

  const name = cleanText(data.name, 120);
  const city = cleanText(data.city, 60);
  const address = cleanText(data.address, 200);
  const phone = cleanText(data.phone, 40);

  const draft = {
    name: name && textHasWords(sourceText, name) ? name : null,
    city: city && textHasWords(sourceText, city) ? city : null,
    address: address && textHasWords(sourceText, address) ? address : null,
    phone: phone && textHasPhone(sourceText, phone) ? phone : null,
    currency: detectCurrency(sourceText, data.currency),
    hours: [],
    services: [],
    doctors: [],
    warnings,
  };

  if (name && !draft.name) warnings.push(`اسم العيادة "${name}" ما لقيناه في نص الموقع، فخليناه غير موجود.`);
  if (city && !draft.city) warnings.push(`المدينة "${city}" ما هي مكتوبة في الموقع، فخليناها غير موجودة.`);
  if (phone && !draft.phone) warnings.push(`الرقم "${phone}" ما لقيناه في الموقع، فخليناه غير موجود.`);

  const seenDays = new Set();
  for (const item of Array.isArray(data.hours) ? data.hours : []) {
    const weekday = weekdayOf(item && (item.day != null ? item.day : item.weekday));
    if (weekday == null || seenDays.has(weekday)) continue;
    const open = parseClock(item && (item.open || item.from));
    const close = parseClock(item && (item.close || item.to));
    if (!open || !close || open >= close) continue;
    if (!clockIsOnPage(sourceText, open) || !clockIsOnPage(sourceText, close)) {
      warnings.push(`دوام ${['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][weekday]} (${open} - ${close}) مو مكتوب بوضوح في الموقع، فما أضفناه.`);
      continue;
    }
    seenDays.add(weekday);
    draft.hours.push({ weekday, open, close });
  }
  draft.hours.sort((a, b) => a.weekday - b.weekday);

  const serviceNames = new Set();
  for (const item of Array.isArray(data.services) ? data.services : []) {
    const serviceName = cleanText(item && item.name, 80);
    if (!serviceName) continue;
    const key = normaliseText(serviceName);
    if (serviceNames.has(key)) continue;
    serviceNames.add(key);

    let price = null;
    const rawPrice = item && item.price != null ? Number(String(item.price).replace(/[^\d.]/g, '')) : NaN;
    if (Number.isFinite(rawPrice) && rawPrice > 0) {
      if (textHasNumber(sourceText, rawPrice)) price = rawPrice;
      else warnings.push(`سعر "${serviceName}" (${rawPrice}) مو مكتوب في الموقع، فخليناه فاضي.`);
    }

    let duration = null;
    const rawDuration = item && item.duration_minutes != null ? Number(String(item.duration_minutes).replace(/[^\d]/g, '')) : NaN;
    if (Number.isFinite(rawDuration) && rawDuration > 0 && rawDuration <= 480) {
      if (textHasNumber(sourceText, rawDuration)) duration = rawDuration;
    }

    draft.services.push({ name: serviceName, price, duration_minutes: duration });
  }

  const doctorNames = new Set();
  for (const item of Array.isArray(data.doctors) ? data.doctors : []) {
    const value = typeof item === 'string' ? { name: item } : (item || {});
    const doctorName = cleanText(value.name, 80);
    if (!doctorName) continue;
    const key = normaliseText(doctorName);
    if (doctorNames.has(key)) continue;
    doctorNames.add(key);
    const specialty = cleanText(value.specialty, 80);
    draft.doctors.push({
      name: doctorName,
      specialty: specialty && textHasWords(sourceText, specialty) ? specialty : null,
    });
  }

  draft.missing = {
    name: !draft.name,
    city: !draft.city,
    address: !draft.address,
    phone: !draft.phone,
    hours: draft.hours.length === 0,
    services: draft.services.length === 0,
    doctors: draft.doctors.length === 0,
    prices: draft.services.length > 0 && draft.services.every((s) => s.price == null),
  };

  for (const note of Array.isArray(data.notes) ? data.notes : []) {
    const text = cleanText(note, 160);
    if (text) warnings.push(text);
  }

  return draft;
}

// Ask the model for the JSON, then check it against the page.
async function extractClinic(provider, sourceText) {
  if (!provider) throw new Error('no_provider');
  const res = await provider.chat({
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: `نص الموقع:\n\n${String(sourceText || '').slice(0, 24000)}\n\nرجّع JSON فقط.`,
    }],
    tools: [],
  });
  const data = parseJson(res && res.text);
  if (!data) throw new Error('model_bad_json');
  return sanitiseDraft(data, sourceText);
}

module.exports = {
  extractClinic,
  sanitiseDraft,
  parseJson,
  weekdayOf,
  parseClock,
  detectCurrency,
  textHasNumber,
  textHasPhone,
  textHasWords,
  normaliseText,
  hourIsWritten,
  clockIsOnPage,
  SYSTEM,
};
