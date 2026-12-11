'use strict';
const plans = require('./plans');
const branchesLib = require('./branches');
const crm = require('./crm');
const crypto = require('crypto');
const {
  normalizeArabic, normalizeDigits, nowParts, formatDateAr, formatTimeAr, parseDate, parseTime,
  toMinutes, AR_WEEKDAYS, weekdayOf, weekdayFromText,
} = require('./time');
const booking = require('./booking');
const insights = require('./insights');
const knowledge = require('./knowledge');
const notifications = require('./notifications');
const mailEvents = require('./mail/events');
const manage = require('./manage');

const MAX_SLOTS_SHOWN = 8;

const RE_HANDOFF = /(موظف|موظفه|انسان|بشري|حد يرد|احد يرد|شخص حقيقي|كلمني|اتصلوا|اتصال|مسؤول|مسئول|شكوى|اشتكي|مدير|استقبال|حولوني|حولني|representative|human|agent)/;
const RE_GREETING = /^(السلام عليكم|سلام عليكم|السلام|سلام|هلا|هلا والله|مرحبا|مرحبا بك|اهلا|اهلين|صباح الخير|مساء الخير|hi|hello|hey)/;
const RE_PRICE = /(^|\s)(كم|بكم|بكام|بكمه|كمه)(\s|$)|سعر|اسعار|سعره|تكلفه|كلفه|price|cost/;
const RE_SERVICES = /(خدمات|الخدمات|وش عندكم|ايش عندكم|ايش تقدمون|وش تقدمون|العلاجات|الخدمه)/;
// "عندكم تبييض؟" / "تسوون تنظيف؟": a service named inside a yes/no question.
const RE_HAS_SERVICE = /(عندكم|تسوون|تسوون|تقدمون|توفرون|فيه)/;
const RE_HOURS = /(دوام|ساعات العمل|مواعيد العمل|متى تفتح|متى تسكر|متى تغلق|وقت العمل|تفتحون|فتحكم|تسكرون)/;
const RE_DOCTORS = /(طبيب|طبيبه|أطباء|طبيب|اطباء|مين عندكم)/;
const RE_LOCATION = /(وين|فين|العنوان|موقعكم|الموقع|مكانكم|فرعكم)/;
const RE_BOOKING = /(احجز|حجز|موعد|مواعيد|ابغي موعد|ابغا موعد|ممكن موعد|عايز موعد|ابي موعد)/;
const RE_THANKS = /(شكرا|مشكور|يعطيك العافيه|الله يعافيك|تسلم)/;
const RE_YES = /^(ايوه|اي|ايه|نعم|تمام|اكيد|اوكي|اوك|ماشي|زين|خلاص|yes|ok|sure|يلا)/;
const RE_NO = /^(لا|لأ|كلا|مو الحين|مو الان|بعدين|no)/;
const RE_RESET = /(الغاء|الغي|ابدا من جديد|من جديد|رجوع|تغيير|غير رايي)/;
const RE_ANY = /(اي وقت|اي طبيب|اي يوم|اللي متاح|الاقرب|اي شي|متاح)/;
// «ما أبغى ألغي موعدي» contains «ألغي», and the cancel path used to read it as
// an order to cancel. A negated cancel verb is the opposite instruction: keep
// the appointment. «ما أقدر أجي» is not in this shape on purpose - that one is
// a real cancellation, and the cancel verb is what has to be negated.
const RE_CANCEL_NEGATED = /(ما|لا|مو|مش)\s*(ابغى|ابغي|ابغا|ابي|اريد|راح|اقدر)?\s*(تلغ|الغ|اغي|الغاء)/;

const RE_CANCEL_APPOINTMENT = /(الغ|الغي|إلغاء|الغاء|ألغ|الغ موعدي|ما اقدر اجي|ما أقدر أجي|ما راح اجي|ما بحضر|ماراح اجي|مو جاي)/;

// Intent patterns written in the shape normalizeArabic() produces: hamza forms
// collapse to alef, ta-marbuta to ha, alef-maqsura to ya.
const RE_RESCHEDULE = /(اجل موعد|ااجل|تاجيل|تاجل موعدي|اقدم موعدي|موعد بدال|بدال موعدي|اغير موعدي|اغيره|اغير الموعد|غير موعدي|اعدل الموعد|تعديل الموعد|موعدي متعارض|reschedul)/;
// The reminder ends with «رد بـ«أكد» ليوصلك الموعد، أو «أبي أغيّره»». Those two
// answers are the only ones it invites, so they have to land somewhere. «تم» is
// left out on purpose: on its own it can mean anything.
const RE_ACK = /^(اكد|اوكد|اكيد بجي|بجي|حاضر|ابشر|موجود|ان شاء الله|انشاء الله)(?![^\s،.,!؟])/;
const RE_COMPLAINT = /(سيي|زفت|مو زين|ما عجبني|عجبني|انتظرت|انتظار طويل|تاخير|تاخرت|سوء|شكوي|اشتكي|مضايق|مزعج|غير محترم|مو محترم|زهقت|تعبان من|ما رضي)/;
const RE_INSURANCE = /(تامين|التامين|بوبا|bupa|تعاونيه|تعاونية|ملاذ|ميدغلف|medgulf|سايكو|وقايه|وقايه|insurance|شركه التامين)/;

// Time-of-day words narrow the slots instead of dead-ending the flow.
const DAYPARTS = [
  { key: 'صباح', label: 'الصباح', from: '06:00', to: '12:00', words: ['صباح', 'الصباح', 'الصبح', 'صبح', 'بدري', 'بكور', 'الفجر'] },
  { key: 'ظهر', label: 'الظهر', from: '12:00', to: '15:00', words: ['الظهر', 'ظهر'] },
  { key: 'عصر', label: 'العصر', from: '15:00', to: '18:00', words: ['بعد الظهر', 'العصر', 'عصر'] },
  { key: 'مساء', label: 'المساء', from: '18:00', to: '23:59', words: ['المساء', 'مساء', 'بالليل', 'الليل', 'ليل', 'المغرب', 'مغرب'] },
];

const SERVICE_LABELS = {
  زراعه: 'زراعة الأسنان',
  تقويم: 'التقويم',
  تبييض: 'التبييض',
  حشو: 'الحشو',
  تنظيف: 'التنظيف',
  خلع: 'الخلع',
  ليزر: 'الليزر',
  بشره: 'العناية بالبشرة',
  فيلر: 'الفيلر والبوتوكس',
  كشف: 'الكشف',
  جلسه: 'الجلسات',
};

const DOCTOR_STOPWORDS = [
  'اسنان', 'الاسنان', 'عام', 'تقويم', 'جلديه', 'باطنيه', 'نساء', 'ولاده',
  'جراحه', 'اطفال', 'الاطفال', 'اي', 'ايش', 'اللي', 'متاح', 'موجود', 'شاطر',
];

function parseDayPart(text) {
  const t = normalizeArabic(text);
  // «بعد الظهر» contains «الظهر», and the longer phrase is the one the patient
  // means, so the longest matching word wins instead of the first table row.
  let best = null;
  let bestLen = 0;
  for (const part of DAYPARTS) {
    for (const w of part.words) {
      const n = normalizeArabic(w);
      if (n.length > bestLen && t.includes(n)) { best = part; bestLen = n.length; }
    }
  }
  return best;
}

// A service the patient named that this clinic does not have. Returns the
// normalised keyword so the reply can say plainly what is missing.
function unmatchedServiceWord(services, text) {
  const t = normalizeArabic(text);
  for (const [key, synonyms] of SERVICE_KEYWORDS) {
    const mentioned = t.includes(key) || synonyms.some((syn) => t.includes(normalizeArabic(syn)));
    if (!mentioned) continue;
    if (services.some((s) => normalizeArabic(s.name).includes(key))) continue;
    return key;
  }
  return null;
}

// The name the patient used after "د." / "طبيب". Used to say plainly that we
// do not have that doctor instead of quietly booking someone else.
function doctorAttempt(text) {
  const t = normalizeArabic(text);
  const m = /(?:^|\s)(?:د\.?\s*|طبيبه?\s+|دكتر\s+|طبيب\s+|طبيبه\s+)([\u0621-\u064A]{2,}(?:\s+[\u0621-\u064A]{2,})?)/.exec(t);
  if (!m) return null;
  const name = m[1].trim();
  if (DOCTOR_STOPWORDS.includes(name.split(' ')[0])) return null;
  return name;
}

const SERVICE_KEYWORDS = [
  ['تنظيف', ['تنظيف', 'تنظيفه', 'جير', 'تلميع', 'سكيلينج']],
  ['حشو', ['حشو', 'حشوه', 'حشوات', 'تسوس']],
  ['تبييض', ['تبييض', 'بلانش', 'وايت']],
  ['تقويم', ['تقويم', 'بريس', 'انفزلاين', 'فينير', 'فينيرات']],
  ['خلع', ['خلع', 'قلع', 'ضرس', 'ضروس']],
  ['كشف', ['كشف', 'فحص', 'استشاره', 'معاينه', 'مراجعه']],
  ['زراعه', ['زراعه', 'زرع', 'امبلانت']],
  ['ليزر', ['ليزر', 'شعر', 'شعيرات']],
  ['بشره', ['بشره', 'حبوب', 'هيدرافيشل', 'تنظيف بشره']],
  ['فيلر', ['فيلر', 'بوتوكس', 'تجميل']],
  ['جلسه', ['جلسه', 'جلسات']],
];

// A patient describes the problem, not the service: «وجع في ضرسي», «ورمة في
// اللثة», «سن مكسور». Each symptom names the services that treat it, in the
// order a clinic would offer them, and the words are the ones people actually
// type — including the Egyptian and Gulf forms of the same complaint.
const SYMPTOMS = [
  {
    label: 'ألم في الضرس',
    words: ['وجع', 'الم', 'بيوجعني', 'بتوجعني', 'توجعني', 'بوجعني', 'وجعاني', 'يعورني', 'بتعورني', 'مغص', 'حساسيه', 'حساسية', 'يضرب'],
    services: ['كشف', 'حشو', 'خلع', 'علاج'],
  },
  {
    label: 'ورمة أو التهاب في اللثة',
    words: ['ورمه', 'ورمة', 'بورمه', 'بورمة', 'ورمت', 'تورم', 'انتفاخ', 'خراج', 'التهاب', 'لثه', 'لثة', 'نزيف', 'نزف', 'بتنزف', 'تنزف', 'ينزف'],
    services: ['كشف', 'تنظيف', 'علاج', 'خلع'],
  },
  {
    label: 'سن مكسور',
    words: ['مكسور', 'مكسورة', 'مكسوره', 'انكسر', 'كسر', 'متكسر', 'تكسير'],
    services: ['كشف', 'حشو', 'خلع', 'تلبيس'],
  },
  {
    label: 'خلع ضرس',
    words: ['اشيل', 'أشيل', 'اشلع', 'أشلع', 'نشيل', 'قلع', 'خلع'],
    services: ['خلع', 'جراحه', 'كشف'],
  },
];

// The clinic's own service for that complaint, or the complaint with no service:
// the caller decides what to say, but it is never «ما فهمت عليك».
function readSymptom(services, text) {
  const t = normalizeArabic(text);
  for (const symptom of SYMPTOMS) {
    const said = symptom.words.some((word) => t.includes(normalizeArabic(word)));
    if (!said) continue;
    for (const key of symptom.services) {
      const service = services.find((row) => normalizeArabic(row.name).includes(normalizeArabic(key)));
      if (service) return { label: symptom.label, service };
    }
    return { label: symptom.label, service: null };
  }
  return null;
}

// The patient's dialect, followed without changing a single fact.
//
// Only the bot's own scaffolding lines are written in the patient's dialect:
// the questions it asks and the asides it adds. Prices, times, dates, service
// names and the booking number are the same words in both, because those are
// the facts the clinic is responsible for.
const DIALECT_WORDS = {
  eg: ['عايز', 'عاوز', 'عايزه', 'عاوزة', 'ايه', 'ازاي', 'دلوقتي', 'كده', 'كدا', 'مش', 'بتاع', 'خالص', 'اوي', 'حضرتك', 'عندكوا', 'معلش', 'بكام', 'فين', 'امتى', 'لسه', 'برضه', 'عشان', 'النهارده', 'النهاردة', 'يعني', 'بقى', 'تحب', 'ايوه', 'أطباء'],
  // «عندكم» is not here on purpose: Egyptians write it too, and one shared word
  // must not decide which dialect the bot answers in.
  gulf: ['ابغى', 'ابي', 'ابا', 'وش', 'الحين', 'زين', 'تبغى', 'تبون', 'خلاص', 'يالله', 'وشلون', 'عساك', 'حياك', 'بغيت', 'ابشر'],
};

function dialectScore(text) {
  const t = normalizeArabic(text);
  let eg = 0;
  let gulf = 0;
  for (const word of DIALECT_WORDS.eg) if (t.includes(normalizeArabic(word))) eg += 1;
  for (const word of DIALECT_WORDS.gulf) if (t.includes(normalizeArabic(word))) gulf += 1;
  return { eg, gulf };
}

// One clear word is enough to set the conversation's dialect; a tie says nothing.
function detectDialect(text) {
  const { eg, gulf } = dialectScore(text);
  if (!eg && !gulf) return null;
  if (eg === gulf) return null;
  return eg > gulf ? 'eg' : 'gulf';
}

// The bot's own lines, in Egyptian. Anything not listed is left exactly as it
// is, which is what keeps the facts identical between the two.
const EGYPTIAN = [
  [/^أي يوم يناسبك؟/, 'تحب تحجز أنهي يوم؟'],
  [/^اختر رقم الموعد أو اكتب الوقت/, 'اختار رقم الموعد أو اكتب الوقت'],
  [/^تمام\. باسم مين الحجز؟$/, 'تمام. الحجز باسم مين؟'],
  [/^و رقم جوالك للتأكيد؟$/, 'ورقم موبايلك للتأكيد؟'],
  [/^أحجز لك؟/, 'أحجزلك؟'],
  [/^تبغى شي ثاني؟$/, 'تحب حاجة تانية؟'],
  [/^تقدر تسألني عن الأسعار، الدوام، أو تحجز موعد\.$/, 'تقدر تسألني عن الأسعار، المواعيد، أو تحجز.'],
  [/^تمام، اختر يوم ثاني\.$/, 'تمام، اختار يوم تاني.'],
  [/^تمام، نختار وقت ثاني\.$/, 'تمام، نختار وقت تاني.'],
  [/^تمام، نبدأ الحجز\. أي خدمة تبغى؟$/, 'تمام، نبدأ الحجز. عايز أنهي خدمة؟'],
  [/(مثلًا: )اليوم/, '$1النهارده'],
  [/^بسجّل على الرقم هذا، تمام؟/, 'هحجز على الرقم ده، تمام؟'],
  [/\(نعم \/ لا\)/, '(أيوه / لأ)'],
  [/^ما فهمت اليوم\./, 'ما فهمتش اليوم.'],
  [/^أبشر، وصلتني رسالتك وحولتها لفريق الاستقبال وبيكلمونك في أقرب وقت\./, 'تمام، وصلتني رسالتك وحوّلتها لفريق الاستقبال وهيكلموك في أقرب وقت.'],
  [/^المواعيد المتاحة /, 'المواعيد الفاضية '],
  [/^ما فيه مواعيد فاضية /, 'ما فيه مواعيد فاضية '],
];

function egyptian(line) {
  let out = String(line);
  for (const [pattern, replacement] of EGYPTIAN) {
    if (pattern.test(out)) out = out.replace(pattern, replacement);
  }
  return out;
}

function speak(lines, dialect, lang) {
  if (!Array.isArray(lines)) return lines;
  const said = dialect === 'eg' ? lines.map(egyptian) : lines;
  // The flow decided what to say; the patient's language decides the words.
  return lang === 'en' ? patientCopy.lines(said) : said;
}

const patientCopy = require('./patient-copy');
const moneyLib = require('./money');
const optoutLib = require('./optout');
const consentLib = require('./consent');

function money(biz, amount) {
  return moneyLib.fmt(amount, biz.currency, 'ar');
}

// A zero price is a free consultation, not "0 ريال".
function priceLabel(biz, amount) {
  const n = Number(amount || 0);
  return n > 0 ? money(biz, n) : 'مجانًا';
}

function servicesOf(db, businessId) {
  return db.prepare('SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(businessId);
}
function doctorsOf(db, businessId) {
  return db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(businessId);
}
function staffOf(db, businessId) {
  return db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? ORDER BY id').all(businessId);
}

function findService(services, text) {
  // A clinic may write its service names in English ("Cleaning"), and a patient
  // may type them in any case; the name is a name, not a case-sensitive key.
  const t = normalizeArabic(text).toLowerCase();
  let best = null;
  let bestScore = 0;
  for (const s of services) {
    const name = normalizeArabic(s.name).toLowerCase();
    let score = 0;
    if (name && t.includes(name)) score += 10;
    for (const word of name.split(' ')) {
      if (word.length > 2 && t.includes(word)) score += 3;
    }
    for (const [key, synonyms] of SERVICE_KEYWORDS) {
      if (name.includes(key)) {
        for (const syn of synonyms) {
          if (t.includes(normalizeArabic(syn))) score += 6;
        }
      }
    }
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return bestScore >= 3 ? best : null;
}

function findDoctor(doctors, text) {
  const t = normalizeArabic(text);
  for (const d of doctors) {
    const name = normalizeArabic(d.name).replace(/^(د|طبيب|طبيبه)\s*/, '');
    const parts = name.split(' ').filter((w) => w.length > 2);
    if (name && t.includes(name)) return d;
    if (parts.some((p) => t.includes(p))) return d;
  }
  return null;
}

function slotsText(slots) {
  return slots.map((s, i) => `${i + 1}) ${formatTimeAr(s.time)}`).join('\n');
}

function listServicesText(biz, services) {
  if (!services.length) return 'ما عندنا خدمات مضافة حاليًا.';
  const lines = services.map((s, i) => {
    const dur = s.duration_minutes ? ` (${s.duration_minutes} دقيقة)` : '';
    return `${i + 1}) ${s.name} - ${priceLabel(biz, s.price)}${dur}`;
  });
  return `هذي خدماتنا وأسعارها:\n${lines.join('\n')}`;
}

// The clinic's own hours first: business_hours is what the owner typed on the
// settings screen. Doctor hours are only a fallback for older clinics.
function weeklyHoursRows(db, businessId) {
  const own = db.prepare(
    'SELECT weekday, is_open, start_time, end_time FROM business_hours WHERE business_id = ? ORDER BY weekday'
  ).all(businessId);
  if (own.length) {
    return own
      .filter((r) => r.is_open !== 0 && r.start_time && r.end_time)
      .map((r) => ({ weekday: r.weekday, open: r.start_time, close: r.end_time }));
  }
  return db.prepare(
    `SELECT h.weekday, MIN(h.start_time) AS open, MAX(h.end_time) AS close
       FROM doctor_hours h JOIN doctors d ON d.id = h.doctor_id
      WHERE d.business_id = ? AND d.active = 1
      GROUP BY h.weekday ORDER BY h.weekday`
  ).all(businessId);
}

function openState(db, biz) {
  const rows = weeklyHoursRows(db, biz.id);
  const now = nowParts(biz.timezone);
  if (!rows.length) return { known: false, open: true, now, today: null };
  const today = rows.find((r) => r.weekday === now.weekday) || null;
  if (!today) return { known: true, open: false, now, today: null };
  return { known: true, open: now.time >= today.open && now.time < today.close, now, today };
}

// The next date the clinic opens, as a date the booking flow can use.
function nextOpenDate(db, biz, now) {
  const rows = weeklyHoursRows(db, biz.id);
  if (!rows.length) return null;
  const base = new Date(now.date + 'T00:00:00Z').getTime();
  for (let i = 1; i <= 7; i += 1) {
    const wd = (now.weekday + i) % 7;
    if (!rows.find((r) => r.weekday === wd)) continue;
    return new Date(base + i * 86400000).toISOString().slice(0, 10);
  }
  return null;
}

// A day the clinic does not work at all, by its own hours or a holiday it saved.
function isShutDay(db, biz, date, doctorId) {
  const rows = weeklyHoursRows(db, biz.id);
  if (!rows.length) return false;
  if (!rows.some((r) => r.weekday === weekdayOf(date))) return true;
  return booking.isDayOff(db, biz.id, doctorId, date);
}

// The next day the clinic is open, counted from the day the patient named.
function nextOpenAfter(db, biz, date) {
  const rows = weeklyHoursRows(db, biz.id);
  if (!rows.length) return null;
  const weekday = weekdayOf(date);
  const base = new Date(date + 'T00:00:00Z').getTime();
  for (let i = 1; i <= 7; i += 1) {
    if (!rows.some((r) => r.weekday === (weekday + i) % 7)) continue;
    return new Date(base + i * 86400000).toISOString().slice(0, 10);
  }
  return null;
}

function nextOpenDayLabel(db, biz, now) {
  const rows = weeklyHoursRows(db, biz.id);
  if (!rows.length) return '';
  for (let i = 1; i <= 7; i++) {
    const wd = (now.weekday + i) % 7;
    const row = rows.find((r) => r.weekday === wd);
    if (row) return `${AR_WEEKDAYS[wd]} ${formatTimeAr(row.open)}`;
  }
  return '';
}

// Said once, plainly, when the clinic is closed right now. The bot still takes
// the booking; it just does not pretend somebody is at the desk.
function closedNote(db, biz) {
  const state = openState(db, biz);
  if (!state.known || state.open) return null;
  const next = nextOpenDayLabel(db, biz, state.now);
  if (state.today) {
    return `الحين مقفولين، دوامنا اليوم ${formatTimeAr(state.today.open)} - ${formatTimeAr(state.today.close)}` +
      (next ? `، وأقرب دوام ${next}.` : '.');
  }
  return 'اليوم ما فيه دوام' + (next ? `، وأقرب دوام ${next}.` : '.');
}

// One weekday's hours, or plainly that it is a day off. Used when the patient
// names a day on its own ("والجمعة؟") instead of asking for the whole week.
function dayHoursText(db, biz, weekday) {
  const day = AR_WEEKDAYS[weekday];
  const row = weeklyHoursRows(db, biz.id).find((r) => r.weekday === weekday);
  if (!row) return `${day} إجازة، ما فيه دوام.`;
  return `${day}: ${formatTimeAr(row.open)} - ${formatTimeAr(row.close)}.`;
}

function hoursText(db, bizOrId) {
  const biz = (bizOrId && typeof bizOrId === 'object')
    ? bizOrId
    : db.prepare('SELECT * FROM businesses WHERE id = ?').get(bizOrId);
  if (!biz) return 'الدوام ما انحدد بعد.';
  const rows = weeklyHoursRows(db, biz.id);
  if (!rows.length) return 'الدوام ما انحدد بعد. الاستقبال يفيدك بأوقات الدوام.';
  const lines = rows.map((r) => `${AR_WEEKDAYS[r.weekday]}: ${formatTimeAr(r.open)} - ${formatTimeAr(r.close)}`);
  const state = openState(db, biz);
  let todayLine;
  if (state.open) todayLine = `الحين مفتوحين، ونقفل ${formatTimeAr(state.today.close)}.`;
  else if (state.today) todayLine = `الحين مقفولين. دوام اليوم ${formatTimeAr(state.today.open)} - ${formatTimeAr(state.today.close)}.`;
  else todayLine = 'الحين مقفولين، وما فيه دوام اليوم.';
  return `أوقات الدوام:\n${lines.join('\n')}\n${todayLine}`;
}

function doctorLines(ctx) {
  return ctx.doctors.map((d, i) => `${i + 1}) ${d.name}${d.specialty ? ' - ' + d.specialty : ''}`).join('\n');
}

function doctorsReply(ctx) {
  if (!ctx.doctors.length) return ['ما فيه أطباء مسجلين حاليًا.'];
  return ['فريقنا:\n' + doctorLines(ctx), 'تبغى تحجز مع أحدهم؟'];
}

function locationText(biz) {
  return `${biz.name} في ${biz.city || ''}${biz.address ? ' - ' + biz.address : ''}`.trim();
}

function greetingReply(db, biz) {
  const lines = [biz.greeting || `وعليكم السلام ورحمة الله، حياك الله في ${biz.name}. أنا ${biz.bot_name}، كيف أقدر أساعدك؟`];
  const note = closedNote(db, biz);
  if (note) lines.push(note);
  lines.push('تقدر تسألني عن الأسعار، الدوام، أو تحجز موعد.');
  return lines;
}

// The two day-of lines the clinic owns. Written by the owner, said by the bot,
// and silent when the owner has not written them: a made-up "come ten minutes
// early" is the clinic promising something it never agreed to.
function arriveLine(biz) {
  const minutes = Number(biz && biz.arrive_minutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  return `تعال قبل الموعد بـ ${minutes} دقيقة.`;
}

function bringLine(biz) {
  const note = String((biz && biz.bring_note) || '').trim();
  return note ? `هات معك: ${note}` : '';
}

function bookingSummary(db, biz, bookingRow, service, doctor) {
  const facts = [
    `الخدمة: ${service.name}`,
    `الطبيب: ${doctor.name}`,
    `الموعد: ${formatDateAr(bookingRow.start_at.slice(0, 10))} - ${formatTimeAr(bookingRow.start_at.slice(11, 16))}`,
  ];
  // A hold is not a confirmed appointment, and the patient must not read it as
  // one. It still carries its booking number, so a morning call can find it.
  if (bookingRow.status === 'pending') {
    return [
      'تم حفظ طلبك ✓',
      ...facts,
      `باسم: ${bookingRow.patient_name}`,
      `رقم الحجز: ${bookingRow.id}`,
      'العيادة مقفلة الآن، وموظف الاستقبال يثبّت لك الموعد أول ما يفتح. الموعد محفوظ لك.',
      // The patient's own page, when the deployment has a public address. A
      // link nobody can open is worse than no link, so an empty line drops out.
      manage.line(db, bookingRow),
    ].filter(Boolean).join('\n');
  }
  const lines = [
    'تم الحجز بنجاح ✓',
    ...facts,
    `السعر: ${priceLabel(biz, service.price)}`,
    `باسم: ${bookingRow.patient_name}`,
    `رقم الحجز: ${bookingRow.id}`,
    manage.line(db, bookingRow),
  ].filter(Boolean);
  const arrive = arriveLine(biz);
  if (arrive) lines.push(arrive);
  const bring = bringLine(biz);
  if (bring) lines.push(bring);
  lines.push(`ننتظرك في ${biz.name} - ${biz.city || ''}`.trim());
  return lines.join('\n');
}

function handoff(db, biz, state, text, ctx, reason) {
  // One handoff per thread. A patient who keeps writing after the bot has handed
  // the conversation over was getting the same paragraph and the same number on
  // every message; the second time it is a short line, and no new card for the
  // reception to read.
  const open = db.prepare(
    "SELECT id FROM handoffs WHERE session_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1"
  ).get(state.sessionId);
  if (open) {
    state.step = 'idle';
    state.booking = {};
    state.misses = 0;
    return ['وصلت رسالتك، وفريق الاستقبال بيكلمك في أقرب وقت.'];
  }
  const staff = ctx.staff;
  const recent = db.prepare(
    'SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 6'
  ).all(state.sessionId).reverse();
  const contextText = recent.map((m) => `${m.role === 'user' ? 'العميل' : 'البوت'}: ${m.body}`).join('\n');

  // The structured card the reception reads: what was asked, what the bot
  // offered, and what the patient actually picked.
  const b = state.booking || {};
  const wanted = b.serviceId ? ctx.services.find((s) => s.id === b.serviceId) : null;
  const suggested = (b.slots || []).slice(0, 4).map((t) => formatTimeAr(t)).join(' · ');
  const choice = b.time ? `${formatDateAr(b.date)} — ${formatTimeAr(b.time)}` : (b.date ? formatDateAr(b.date) : '');
  // Why the bot gave up, in one line the reception can read at a glance.
  const why = String(reason || 'طلب التحدث مع موظف').slice(0, 160);

  db.prepare(
    `INSERT INTO handoffs (business_id, session_id, question, context, customer_name, customer_phone,
        service_name, suggested_times, patient_choice, followup, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    biz.id, state.sessionId, text, contextText, state.customer_name || null, state.customer_phone || null,
    wanted ? wanted.name : null, suggested || null, choice || null, String(text || '').slice(0, 200), why
  );
  crm.ensureCustomer(db, biz.id, { name: state.customer_name, phone: state.customer_phone });

  notifications.emit(db, biz.id, {
    kind: 'handoff',
    title: 'مريض يحتاج تدخل',
    titleEn: 'A patient needs a person',
    body: (state.customer_name || state.customer_phone || 'زائر') + ' — ' + why.slice(0, 120),
    bodyEn: (state.customer_name || state.customer_phone || 'A visitor') + ' — ' + why.slice(0, 120),
    entityType: 'session',
    entityId: state.sessionId,
    href: '/inbox/c/' + state.sessionId,
    patientName: state.customer_name || state.customer_phone || null,
    serviceName: wanted ? wanted.name : null,
  }, { dedupeKey: 'handoff:' + state.sessionId });

  // One contact, not a directory: the first person on the reception list who has
  // a number, and the clinic's own number when nobody is on the list. A patient
  // handed three numbers calls none of them.
  const reachable = staff.find((row) => String(row.phone || '').trim());
  // wa.me wants the international form: a reception number saved as 0111111111
  // opens nothing. The clinic's own number carries the country code.
  const local = String(reachable ? reachable.phone : '').replace(/[^\d]/g, '').replace(/^0+/, '');
  const country = (String(biz.whatsapp || '').replace(/[^\d]/g, '').match(/^\d{2,3}/) || [''])[0];
  const intl = local && local.length <= 10 && country ? country + local : local;
  const contactLine = reachable
    ? `تقدر تكلم ${reachable.name} على ${String(reachable.phone).trim()} أو واتساب: https://wa.me/${intl}`
    : `أو كلمنا على ${biz.phone || biz.whatsapp || 'رقم الاستقبال'}`;
  state.step = 'idle';
  state.booking = {};
  state.misses = 0;
  // One message: what happened, and the one number to call.
  return [`أبشر، وصلتني رسالتك وحولتها لفريق الاستقبال وبيكلمونك في أقرب وقت.\n${contactLine}`];
}

// One number for the whole clinic: the branch comes before the service, so the
// doctor, the slot and the address all belong to the place the patient picked.
function branchQuestion(db, biz, state, pending) {
  const options = branchesLib.list(db, biz.id);
  state.branchOptions = options.map((b) => b.id);
  state.branchPending = pending || {};
  state.step = 'branch';
  const lines = options.map((b, i) => `${i + 1}) ${b.name}${b.city ? ' - ' + b.city : ''}`);
  return [`أي فرع يناسبك؟\n${lines.join('\n')}`];
}

function branchStep(db, biz, state, rawText) {
  const text = normalizeArabic(rawText);
  const options = branchesLib.list(db, biz.id);
  const digits = normalizeDigits(text).replace(/[^\d]/g, '');
  const order = state.branchOptions && state.branchOptions.length ? state.branchOptions : options.map((b) => b.id);
  let chosen = null;
  if (digits) {
    const want = Number(order[Number(digits) - 1]);
    chosen = options.find((b) => b.id === want) || null;
  }
  if (!chosen) chosen = options.find((b) => b.name && text.includes(normalizeArabic(b.name))) || null;
  if (!chosen) {
    const lines = options.map((b, i) => `${i + 1}) ${b.name}`);
    return [`ما وصلني الفرع. اكتب رقمه من القائمة:\n${lines.join('\n')}`];
  }
  state.branchId = chosen.id;
  state.step = 'idle';
  const pending = state.branchPending || {};
  delete state.branchPending;
  const branchRow = db.prepare('SELECT * FROM businesses WHERE id = ?').get(chosen.id);
  const ctx = buildContext(db, branchRow);
  // What the patient already said carries over by name: the same service and
  // doctor exist in the branch as copies, with their own ids.
  const svc = pending.serviceName ? ctx.services.find((s) => s.name === pending.serviceName) || null : null;
  const doc = pending.doctorName ? ctx.doctors.find((d) => d.name === pending.doctorName) || null : null;
  return startBooking(db, branchRow, state, ctx, svc, doc, pending.when || null);
}

// The hours the clinic keeps on a date, or null when it is shut that day.
function dayRange(db, biz, date) {
  const row = weeklyHoursRows(db, biz.id).find((r) => r.weekday === weekdayOf(date));
  if (!row) return null;
  return { open: row.open, close: row.close };
}

// A time the patient named that the clinic cannot keep. Saying nothing reads as
// agreement, and she walks away believing she booked 3 am.
function closedTimeNote(db, biz, date, time) {
  const at = toMinutes(time);
  if (at == null) return '';
  const range = dayRange(db, biz, date);
  if (!range) {
    const after = nextOpenAfter(db, biz, date);
    return `ما فيه دوام ${formatDateAr(date)}.${after ? ` أقرب دوام ${formatDateAr(after)}.` : ''}`;
  }
  const open = toMinutes(range.open);
  const close = toMinutes(range.close);
  if (at < open) {
    return `ما نفتح ${formatTimeAr(time)}. دوامنا ${formatDateAr(date)} من ${formatTimeAr(range.open)} إلى ${formatTimeAr(range.close)}، وأقرب وقت ${formatTimeAr(range.open)}.`;
  }
  if (at >= close) {
    const after = nextOpenAfter(db, biz, date);
    return `نسكّر ${formatTimeAr(range.close)}. دوامنا ${formatDateAr(date)} من ${formatTimeAr(range.open)} إلى ${formatTimeAr(range.close)}${after ? `، وأقرب دوام ${formatDateAr(after)}` : ''}.`;
  }
  return '';
}

function startBooking(db, biz, state, ctx, service, doctor, when) {
  const w = when || {};
  // Ask which branch first, unless this is a reschedule of a booking that
  // already has one.
  if (!state.branchId && !(state.booking && state.booking.rescheduleOf) && branchesLib.needsChoice(db, biz)) {
    return branchQuestion(db, biz, state, {
      serviceName: service ? service.name : null,
      doctorName: doctor ? doctor.name : null,
      when: when || null,
    });
  }
  state.booking = {
    serviceId: service ? service.id : null,
    doctorId: doctor ? doctor.id : null,
    date: w.date || null,
    dayPart: w.dayPart || null,
  };
  // Closed hours come first, then the booking carries on: the patient still
  // books a future slot in the same breath, and the note is said once, not
  // stapled to the end of every reply.
  const note = closedNote(db, biz);
  const lead = note && !state.closedSaid ? [note] : [];
  if (note) state.closedSaid = true;
  // The patient named a time: answer it now, in the same breath.
  const shut = w.time && w.date ? closedTimeNote(db, biz, w.date, w.time) : '';
  if (shut) lead.push(shut);
  if (!service) {
    state.step = 'service';
    const ask = doctor ? `تمام، مع ${doctor.name}. أي خدمة تبغى؟` : 'تمام، نبدأ الحجز. أي خدمة تبغى؟';
    return lead.concat([ask + '\n' + listServicesText(biz, ctx.services)]);
  }
  return lead.concat(afterServiceChosen(db, biz, state, ctx));
}

function afterServiceChosen(db, biz, state, ctx) {
  const service = ctx.services.find((s) => s.id === state.booking.serviceId);
  // The patient already named a doctor: do not ask again.
  const named = state.booking.doctorId
    ? ctx.doctors.find((d) => d.id === state.booking.doctorId)
    : null;
  if (named) {
    if (state.booking.date) return showSlotsFor(db, biz, state, ctx, state.booking.date);
    state.step = 'date';
    return [
      `${service.name} مع ${named.name} (${priceLabel(biz, service.price)}).`,
      'أي يوم يناسبك؟ (مثلًا: اليوم، بكرة، أو تاريخ مثل 12 ديسمبر)',
    ];
  }
  if (!ctx.doctors.length) {
    state.step = 'idle';
    return ['ما فيه أطباء متاحين للحجز حاليًا، حولتك للاستقبال.'];
  }
  if (ctx.doctors.length === 1) {
    state.booking.doctorId = ctx.doctors[0].id;
    if (state.booking.date) return showSlotsFor(db, biz, state, ctx, state.booking.date);
    state.step = 'date';
    return [
      `${service.name} مع ${ctx.doctors[0].name} (${priceLabel(biz, service.price)}).`,
      'أي يوم يناسبك؟ (مثلًا: اليوم، بكرة، أو تاريخ مثل 12 ديسمبر)',
    ];
  }
  state.step = 'doctor';
  const lines = ctx.doctors.map((d, i) => `${i + 1}) ${d.name}${d.specialty ? ' - ' + d.specialty : ''}`);
  return [`مع أي طبيب تبغى ${service.name}؟\n${lines.join('\n')}`];
}

function showSlotsFor(db, biz, state, ctx, date) {
  const service = ctx.services.find((s) => s.id === state.booking.serviceId);
  const doctor = ctx.doctors.find((d) => d.id === state.booking.doctorId);
  const slots = booking.getSlots(db, {
    businessId: biz.id, doctorId: doctor.id, date,
    durationMinutes: service.duration_minutes,
  });
  if (!slots.length) {
    insights.logEvent(db, biz.id, 'no_availability', service.name, { detail: date, sessionId: state.sessionId });
    // Closed for the rest of the day: the slots are gone because the clinic is
    // shut, not because it is full. Say that, and show the next open day instead
    // of queueing the patient for a slot that cannot exist today.
    const open = openState(db, biz);
    const nextDate = nextOpenDate(db, biz, open.now);
    if (!state.booking.rescheduleOf && open.known && !open.open && date <= open.now.date && nextDate && nextDate !== date) {
      return [`ما فيه مواعيد ${formatDateAr(date)} لأن العيادة مقفلة الحين.`]
        .concat(showSlotsFor(db, biz, state, ctx, nextDate));
    }
    // A day the clinic does not work at all: say it in the same words the free
    // chat uses, and move the patient to the next day it opens, instead of
    // queueing them for a day that will never have a slot.
    if (!state.booking.rescheduleOf && isShutDay(db, biz, date, state.booking.doctorId)) {
      const after = nextOpenAfter(db, biz, date);
      if (after) {
        return [`${formatDateAr(date)} إجازة، ما فيه دوام.`].concat(showSlotsFor(db, biz, state, ctx, after));
      }
    }
    // Moving an existing appointment: the day they named is gone, so ask for
    // another one instead of queueing them behind their own booking.
    if (state.booking.rescheduleOf) {
      return [
        `ما فيه مواعيد فاضية ${formatDateAr(date)} مع ${doctor.name}.`,
        'تبغى يوم ثاني؟ اكتب التاريخ أو "بكرة".',
      ];
    }
    state.booking.date = date;
    const part = state.booking.dayPart
      ? DAYPARTS.find((d) => d.key === state.booking.dayPart) || null
      : null;
    state.waitlist = { date, part };
    return offerWaitlist(state, `ما فيه مواعيد فاضية ${formatDateAr(date)} مع ${doctor.name}.`);
  }
  state.booking.date = date;
  state.step = 'slot';
  // A time of day the patient already mentioned ("بكرة الصبح") narrows the list.
  const wanted = state.booking.dayPart
    ? DAYPARTS.find((part) => part.key === state.booking.dayPart)
    : null;
  if (wanted) {
    const inWindow = slots.filter((s) => toMinutes(s.time) >= toMinutes(wanted.from) && toMinutes(s.time) < toMinutes(wanted.to));
    if (inWindow.length) {
      state.booking.slots = inWindow.slice(0, MAX_SLOTS_SHOWN).map((s) => s.time);
      return [
        `مواعيد ${wanted.label} ${formatDateAr(date)} مع ${doctor.name}:\n${slotsText(inWindow.slice(0, MAX_SLOTS_SHOWN))}`,
        'اختر رقم الموعد أو اكتب الوقت.',
      ];
    }
    // The window they named is full. Say it in the patient's own word, and show
    // the nearest times in the same day — a list that quietly ignores "الصبح"
    // reads as if the bot did not hear them.
    const after = slots.filter((s) => toMinutes(s.time) >= toMinutes(wanted.to));
    const alt = (after.length ? after : slots).slice(0, MAX_SLOTS_SHOWN);
    state.booking.dayPart = null;
    state.booking.slots = alt.map((s) => s.time);
    return [
      `${wanted.label} مليان ${formatDateAr(date)} مع ${doctor.name}.`,
      `أقرب مواعيد نفس اليوم:\n${slotsText(alt)}`,
      'اختر رقم الموعد أو اكتب الوقت، أو اكتب يوم ثاني.',
    ];
  }
  state.booking.slots = slots.slice(0, MAX_SLOTS_SHOWN).map((s) => s.time);
  return [
    `المواعيد المتاحة ${formatDateAr(date)} مع ${doctor.name}:\n${slotsText(slots.slice(0, MAX_SLOTS_SHOWN))}`,
    'اختر رقم الموعد أو اكتب الوقت.',
  ];
}

function parseChoiceIndex(text, length) {
  const m = /^\s*(\d{1,2})\s*$/.exec(normalizeArabic(text));
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= length ? n - 1 : null;
}

// The read-back the patient approves before anything is created.
// Email is only worth asking for when this clinic can actually send. A clinic
// that never configured a sender never sees the question.
function emailEnabled(db, biz) {
  try {
    return mailEvents.settings(db, biz.id).enabled;
  } catch (err) {
    return false;
  }
}

function reviewSummary(ctx, b) {
  const service = ctx.services.find((s) => s.id === b.serviceId);
  const doctor = ctx.doctors.find((d) => d.id === b.doctorId);
  const emailLine = b.email ? `\nالبريد: ${b.email}` : '';
  return [
    `أراجع معك:\nالخدمة: ${service ? service.name : ''}\nالطبيب: ${doctor ? doctor.name : ''}\nالموعد: ${formatDateAr(b.date)} - ${formatTimeAr(b.time)}\nالاسم: ${b.name}\nالجوال: ${b.phone}${emailLine}`,
    'أحجز لك؟ (نعم / لا)',
  ];
}

// The number the WhatsApp thread came from, when this is that thread. The
// website chat has none, so it keeps asking: there is nothing to offer there.
function offeredPhone(db, state) {
  if (!state.sessionId) return null;
  const row = db.prepare('SELECT channel, customer_phone FROM chat_sessions WHERE id = ?').get(state.sessionId);
  if (!row || row.channel !== 'whatsapp') return null;
  const digits = String(row.customer_phone || '').replace(/[^\d+]/g, '');
  return digits.replace(/\D/g, '').length >= 8 ? digits : null;
}

// Asking for the number the patient is already writing from makes them type
// what WhatsApp shows on the screen. On WhatsApp the bot offers that number in
// one line and takes a tap; everywhere else the question stays as it was.
function askForPhone(db, state, b) {
  if (offeredPhone(db, state)) {
    state.booking = b;
    state.step = 'phone_confirm';
    return ['بسجّل على الرقم هذا، تمام؟ (نعم / لا)'];
  }
  state.step = 'phone';
  return ['اكتب رقم جوالك للتأكيد؟'];
}

// The rest of the booking once a number is settled, whichever way it arrived.
function afterPhone(db, biz, state, ctx, b) {
  if (!b.time) {
    // they gave the number before picking a time: go back to the times
    state.step = 'slot';
    return ['تمام، سجلت جوالك.', retryText(db, biz, state, ctx)];
  }
  // One short question, once, and only when it can lead somewhere. Any
  // answer that is not an address moves straight on to the review.
  if (!b.emailAsked && emailEnabled(db, biz)) {
    b.emailAsked = true;
    state.booking = b;
    state.step = 'email';
    return ['تحب يوصلك التأكيد والتذكير على بريدك؟ اكتب البريد، أو «تخطى».'];
  }
  state.step = 'confirm';
  return reviewSummary(ctx, b);
}

// A patient often types their name or number before being asked. Keep it
// instead of counting it as a miss.
function captureIdentity(rawText) {
  const text = normalizeArabic(rawText);
  const out = {};
  const trimmed = String(rawText).trim();
  const digits = trimmed.replace(/[^\d+]/g, '');
  if (/^[\d+\s()\-]+$/.test(trimmed) && digits.replace(/\D/g, '').length >= 8) {
    out.phone = digits;
  }
  const m = /(?:^|\s)(?:اسمي|انا|معك|باسم)\s+([\u0621-\u064A]+(?:\s+[\u0621-\u064A]+)?)/.exec(text);
  if (m) {
    const name = m[1].trim();
    if (name.length >= 2 && name.split(' ').length <= 3) out.name = name;
  }
  return Object.keys(out).length ? out : null;
}

const STEP_PROMPTS = {
  service: 'اختر رقم الخدمة من القائمة أو اكتب اسمها.',
  doctor: 'اختر رقم الطبيب من القائمة أو اكتب اسمه.',
  date: 'اكتب اليوم اللي يناسبك: اليوم، بكرة، السبت، أو تاريخ مثل 12 ديسمبر.',
  slot: 'اختر رقم الموعد من القائمة أو اكتب الوقت مثل 10:00.',
  name: 'اكتب اسمك لو تكرمت.',
  phone: 'اكتب رقم جوالك كامل (مثلًا 0551234567).',
  confirm: 'اكتب "نعم" للتأكيد أو "لا" للتغيير.',
  cancel_phone: 'اكتب رقم الجوال اللي محجوز فيه الموعد.',
  reschedule_phone: 'اكتب رقم الجوال اللي محجوز فيه الموعد.',
  reschedule_pick: 'اختر رقم الموعد اللي تبغى تأجله.',
  reschedule_date: 'اكتب اليوم الجديد اللي يناسبك.',
  cancel_confirm: 'اكتب "نعم" وألغي الموعد، أو "لا" وأخليه.',
  cancel_pick: 'اختر رقم الموعد اللي تبغى تلغيه.',
  reschedule_confirm: 'اكتب "نعم" لتأكيد التأجيل أو "لا" للتغيير.',
  waitlist_ask: 'أضيفك لقائمة الانتظار؟ اكتب "نعم" أو "لا".',
  waitlist_name: 'اكتب اسمك الكامل عشان أضيفك لقائمة الانتظار.',
};

const STEP_LABELS = {
  service: 'اختيار الخدمة', doctor: 'اختيار الطبيب', date: 'اختيار اليوم', slot: 'اختيار الوقت',
  name: 'كتابة الاسم', phone: 'كتابة الجوال', confirm: 'تأكيد الحجز',
  cancel_phone: 'إلغاء موعد', reschedule_phone: 'تأجيل موعد', reschedule_pick: 'اختيار الموعد',
  reschedule_date: 'اختيار اليوم الجديد', reschedule_confirm: 'تأكيد التأجيل',
  cancel_confirm: 'تأكيد الإلغاء', cancel_pick: 'اختيار الموعد الملغى',
  waitlist_ask: 'قائمة الانتظار', waitlist_name: 'اسم قائمة الانتظار',
};

// The step's own question, repeated with whatever list the patient needs to see.
function retryText(db, biz, state, ctx) {
  const step = state.step;
  // The list is in the message just above. Sending it again reads as a bot
  // talking to itself, so the retry says what shape of answer is wanted.
  if (step === 'service') return 'ما لقيت هذي الخدمة. اختر رقم من القائمة اللي فوق، أو اكتب اسم الخدمة مثل «تنظيف».';
  if (step === 'doctor') return 'ما لقيت الطبيب. اختر رقم من القائمة اللي فوق، أو اكتب «أي طبيب».';
  if (step === 'date' || step === 'reschedule_date') {
    return 'ما فهمت اليوم. اكتب مثلًا: اليوم، بكرة، السبت، أو 12 ديسمبر';
  }
  if (step === 'slot') {
    const slots = (state.booking && state.booking.slots) || [];
    if (!slots.length) return 'اكتب الوقت اللي يناسبك مثل 10:00.';
    return 'اختر رقم الموعد أو اكتب الوقت:\n' + slotsText(slots.map((t) => ({ time: t })));
  }
  if (step === 'reschedule_pick') {
    const list = state.rescheduleList || [];
    const lines = list.map((r, i) => `${i + 1}) ${r.service_name} — ${formatDateAr(r.start_at.slice(0, 10))} ${formatTimeAr(r.start_at.slice(11, 16))}`);
    return 'اختر رقم الموعد:\n' + lines.join('\n');
  }
  return STEP_PROMPTS[step] || 'ما فهمت عليك، تقدر تعيد؟';
}

// The step's own question plus the list it needs, without the "I did not find
// it" wording that only fits a failed answer.
function stepQuestion(db, biz, state, ctx) {
  const step = state.step;
  if (step === 'doctor') return 'اختر طبيب من القائمة:\n' + doctorLines(ctx);
  if (step === 'slot') {
    const slots = (state.booking && state.booking.slots) || [];
    if (slots.length) return 'اختر رقم الموعد أو اكتب الوقت:\n' + slotsText(slots.map((t) => ({ time: t })));
  }
  return STEP_PROMPTS[step] || '';
}

// The closing question a full answer ends with ("تبغى تحجز؟"). Inside a step it
// is dropped: the step's own question comes next, and two questions in a row
// read as a bot talking to itself.
const CLOSER_LINES = ['تبغى تحجز؟', 'تبغى أحجز لك موعد؟', 'تبغى تحجز مع أحدهم؟', 'تبغى تحجز أي خدمة؟'];
function withoutCloser(lines) {
  return lines.filter((line) => !CLOSER_LINES.includes(String(line).trim()));
}

// Price of one service, or a plain "we do not have that" instead of a menu dump.
function priceReply(db, biz, state, rawText, ctx) {
  const text = normalizeArabic(rawText);
  state.unmetService = false;
  const service = findService(ctx.services, text);
  if (service) {
    const price = Number(service.price || 0);
    const head = price > 0 ? `سعر ${service.name} ${money(biz, price)}` : `${service.name} بدون رسوم`;
    const dur = service.duration_minutes ? `، ومدة الجلسة ${service.duration_minutes} دقيقة` : '';
    return [`${head}${dur}.`, 'تبغى تحجز؟'];
  }
  if (!ctx.services.length) return ['ما عندنا قائمة أسعار حاليًا، حولتك للاستقبال.'];
  const missing = unmatchedServiceWord(ctx.services, text);
  if (missing) {
    // The flow in progress was for another service: the caller starts over.
    state.unmetService = true;
    insights.logEvent(db, biz.id, 'unmet_service', rawText, { sessionId: state.sessionId, detail: missing });
    return [
      `ما عندنا ${SERVICE_LABELS[missing] || missing} في خدمات ${biz.name}، وما أبغى أعطيك سعر غلط.`,
      listServicesText(biz, ctx.services),
      'لو تبي خدمة غير المذكورة، أقدر أحولك للاستقبال.',
    ];
  }
  state.unmetService = true;
  insights.logEvent(db, biz.id, 'unmet_service', rawText, { sessionId: state.sessionId });
  return [listServicesText(biz, ctx.services), 'تبغى تحجز أي خدمة؟'];
}

function insuranceReply(db, biz, state, rawText, ctx) {
  const info = String(biz.insurance_info || '').trim();
  if (info) return [`التأمين: ${info}`, 'تبغى أحجز لك موعد؟'];
  insights.logEvent(db, biz.id, 'unmet_insurance', rawText, { sessionId: state.sessionId });
  return ['ما عندي معلومات عن التأمين المسموح في العيادة، وما أبغى أعطيك معلومة غلط.']
    .concat(handoff(db, biz, state, rawText, ctx, 'سؤال عن التأمين — ما فيه معلومات تأمين مسجلة'));
}

function complaintReply(db, biz, state, rawText, ctx) {
  insights.logEvent(db, biz.id, 'complaint', rawText, { sessionId: state.sessionId });
  // One destination, said once: the handoff line already names who has it.
  return ['آسفين على هذي التجربة.']
    .concat(handoff(db, biz, state, rawText, ctx, 'شكوى — تحتاج متابعة من الإدارة'));
}

function appointmentLabel(one) {
  return `${one.service_name} — ${formatDateAr(one.start_at.slice(0, 10))} ${formatTimeAr(one.start_at.slice(11, 16))}`;
}

// «أكد» from a patient the reminder asked. The same tool the assistant calls
// does the work, so the rules path and the model path leave the same event on
// the booking and a held appointment still reaches the desk.
function ackForPhone(db, biz, state) {
  const phone = state.customer_phone || '';
  if (!phone) return null;
  // Required here, not at the top: tools.js loads bot.js.
  const out = require('./tools').runTool(db, biz, state, 'confirm_appointment', { patient_phone: phone });
  if (!out || !out.ok) return null;
  state.step = 'idle';
  state.misses = 0;
  if (out.held) {
    return [
      'تم، وصلنا تأكيدك ✓',
      `موعدك ${out.date_label} الساعة ${out.time_label}، ولسه معلّق عند الاستقبال — يثبتونه أول الدوام ويبلغونك.`,
    ];
  }
  return [
    'تم، وصلنا تأكيدك ✓',
    `موعدك ${out.service ? out.service + ' — ' : ''}${out.date_label} الساعة ${out.time_label}${out.doctor ? ' مع ' + out.doctor : ''}. بانتظارك.`,
  ];
}

// Cancelling is the one place where doing nothing is safe and doing something is
// not: a misread message or a fat finger costs the patient her slot and the
// clinic a booking, and she is the one who has to phone to get it back. So the
// appointment is named, and the patient says yes before anything is cancelled.
function cancelForPhone(db, biz, state, phone) {
  const upcoming = booking.upcomingForPhone(db, biz.id, phone);
  if (!upcoming.length) {
    state.step = 'idle';
    return ['ما لقيت لك موعد مؤكد قريب بهذا الرقم. لو تبغى، اكتب "أبغى موعد" ونساعدك تحجز.'];
  }
  if (upcoming.length > 1) {
    state.cancelList = upcoming.slice(0, 6).map((one) => ({ id: one.id, label: appointmentLabel(one) }));
    state.step = 'cancel_pick';
    return [
      'عندك أكثر من موعد. أي واحد تبغى تلغي؟\n' + state.cancelList.map((one, i) => `${i + 1}) ${one.label}`).join('\n'),
      'اختر رقم الموعد.',
    ];
  }
  const one = upcoming[0];
  state.booking = Object.assign({}, state.booking, { cancelOf: one.id, cancelLabel: appointmentLabel(one) });
  state.step = 'cancel_confirm';
  return [
    `تبغى تلغي موعدك: ${appointmentLabel(one)}؟`,
    'اكتب "نعم" وألغيه، أو "لا" وأخليه زي ما هو.',
  ];
}

// The cancel itself, only after the patient said yes.
function cancelNow(db, biz, state) {
  const id = state.booking && state.booking.cancelOf;
  const label = state.booking && state.booking.cancelLabel;
  const result = id ? booking.cancelBooking(db, id, biz.id) : { ok: false };
  state.step = 'idle';
  state.booking = {};
  if (!result.ok) return ['ما قدرنا نلغي الموعد. حوّلتك للاستقبال.'];
  return [
    `تم إلغاء موعدك: ${label || ''}.`.replace(': .', '.'),
    'لو تبغى موعد ثاني اكتب "أبغى موعد"، ونساعدك تختار.',
  ];
}

// The days the patient can actually move to, as a list she can answer with a
// number. The booking flow shows times; this one used to show nothing at all.
function rescheduleDayQuestion(db, biz, state, ctx, lead) {
  const service = ctx.services.find((s) => s.id === state.booking.serviceId);
  const days = booking.nextOpenDays(db, {
    businessId: biz.id, doctorId: state.booking.doctorId,
    durationMinutes: service ? service.duration_minutes : 30, count: 5,
  });
  state.rescheduleDays = days.map((day) => day.date);
  const out = (lead || []).slice();
  if (!days.length) {
    out.push('ما فيه أيام فيها مواعيد فاضية قريبة. اكتب التاريخ اللي تبغاه وأشوف لك.');
    return out;
  }
  out.push('أي يوم يناسبك بداله؟\n' + days.map((day, i) => `${i + 1}) ${formatDateAr(day.date)}`).join('\n'));
  out.push('اختر رقم اليوم، أو اكتب تاريخ مثل 12 ديسمبر.');
  return out;
}

function pickReschedule(db, biz, state, phone) {
  const upcoming = booking.upcomingForPhone(db, biz.id, phone);
  if (!upcoming.length) {
    state.step = 'idle';
    return ['ما لقيت لك موعد مؤكد قريب بهذا الرقم. لو تبغى موعد جديد اكتب "أبغى موعد".'];
  }
  if (upcoming.length === 1) {
    const one = upcoming[0];
    state.booking = { serviceId: one.service_id, doctorId: one.doctor_id, rescheduleOf: one.id };
    state.step = 'reschedule_date';
    return rescheduleDayQuestion(db, biz, state, buildContext(db, biz), [
      `موعدك الحالي: ${one.service_name} مع ${one.doctor_name} — ${formatDateAr(one.start_at.slice(0, 10))} ${formatTimeAr(one.start_at.slice(11, 16))}.`,
    ]);
  }
  state.rescheduleList = upcoming.slice(0, 6).map((r) => ({
    id: r.id, service_id: r.service_id, doctor_id: r.doctor_id,
    service_name: r.service_name, start_at: r.start_at,
  }));
  state.step = 'reschedule_pick';
  const lines = state.rescheduleList.map((r, i) => `${i + 1}) ${r.service_name} — ${formatDateAr(r.start_at.slice(0, 10))} ${formatTimeAr(r.start_at.slice(11, 16))}`);
  return ['عندك أكثر من موعد. أي واحد تبغى تأجله؟\n' + lines.join('\n')];
}

function startReschedule(db, biz, state) {
  const phone = state.customer_phone || '';
  state.booking = {};
  if (phone) return pickReschedule(db, biz, state, phone);
  state.step = 'reschedule_phone';
  return ['أبشر، نأجل لك موعدك. اكتب رقم الجوال اللي محجوز فيه الموعد.'];
}

// A day with nothing free used to end the booking with "pick another day". The
// waitlist already hands a freed slot to the right patient, so the rules bot
// puts them on it instead, remembering the day and the part of the day they
// asked for.
function offerWaitlist(state, head) {
  state.step = 'waitlist_ask';
  return [
    head,
    'أضيفك لقائمة الانتظار؟ أول موعد يفضى يناسبك نعرضه عليك هنا، وتثبته بالرد بكلمة "نعم".',
  ];
}

// The rules bot has no join_waitlist tool; this is the same entry the model
// path creates, built from what the patient already told the bot.
function joinWaitlist(db, biz, state, ctx) {
  const waitlist = require('./waitlist');
  const b = state.booking || {};
  const wl = state.waitlist || {};
  if (!state.customer_name) {
    state.step = 'waitlist_name';
    return ['أبشر. اكتب اسمك الكامل وأضيفك لقائمة الانتظار.'];
  }
  const service = ctx.services.find((s) => s.id === b.serviceId);
  const doctor = ctx.doctors.find((d) => d.id === b.doctorId);
  // The weekday, not the date: the slot that frees up is rarely that same day.
  const day = wl.date ? AR_WEEKDAYS[weekdayOf(wl.date)] : null;
  const times = wl.part ? `${wl.part.from}-${wl.part.to}` : null;
  const added = waitlist.addEntry(db, biz.id, {
    name: state.customer_name,
    phone: state.customer_phone,
    serviceId: service ? service.id : null,
    doctorId: doctor ? doctor.id : null,
    preferredDays: day,
    preferredTimes: times,
    notes: wl.date ? formatDateAr(wl.date) : null,
    source: 'chat',
  });
  state.step = 'idle';
  state.waitlist = null;
  state.booking = {};
  state.misses = 0;
  if (!added.ok) {
    insights.logEvent(db, biz.id, 'waitlist_failed', String(added.error || ''), { sessionId: state.sessionId });
    return ['ما قدرت أضيفك لقائمة الانتظار. حولت طلبك للاستقبال وبيتواصلون معك.'];
  }
  const what = [
    service ? service.name : null,
    day ? 'يوم ' + day : null,
    times ? `من ${formatTimeAr(times.slice(0, 5))} إلى ${formatTimeAr(times.slice(6))}` : null,
  ].filter(Boolean).join(' · ');
  return [
    `تم، أضفتك لقائمة الانتظار${what ? ' — ' + what : ''}.`,
    'أول موعد يفضى يناسبك نعرضه عليك هنا، وتثبته بالرد بكلمة "نعم".',
  ];
}

// The window the patient asked for is full: show the nearest day that has one
// instead of leaving them stuck.
function offerNextDay(db, biz, state, ctx, part) {
  const service = ctx.services.find((s) => s.id === state.booking.serviceId);
  const duration = service ? service.duration_minutes : 30;
  const current = state.booking.date;
  const days = booking.nextOpenDays(db, {
    businessId: biz.id, doctorId: state.booking.doctorId, durationMinutes: duration, count: 5,
  });
  for (const day of days) {
    if (day.date === current) continue;
    const inWindow = part
      ? day.slots.filter((s) => toMinutes(s.time) >= toMinutes(part.from) && toMinutes(s.time) < toMinutes(part.to))
      : day.slots;
    if (!inWindow.length) continue;
    state.booking.date = day.date;
    state.booking.slots = inWindow.slice(0, MAX_SLOTS_SHOWN).map((s) => s.time);
    state.step = 'slot';
    return [
      `ما فيه مواعيد ${part ? part.label + ' ' : ''}${formatDateAr(current)}. أقرب مواعيد ${formatDateAr(day.date)}:\n${slotsText(inWindow.slice(0, MAX_SLOTS_SHOWN))}`,
      'اختر رقم الموعد أو اكتب الوقت.',
    ];
  }
  // Nothing in the next five days either: the queue is the honest answer.
  state.waitlist = { date: null, part: part || null };
  return offerWaitlist(state, `ما فيه مواعيد فاضية ${part ? part.label + ' ' : ''}قريبة.`);
}

// One attempt at the current step. Returns the replies, or null when this text
// is not an answer to the step (the caller then tries side questions, then a
// retry, then a handoff).
function stepAnswer(db, biz, state, rawText, text, ctx, b) {
  const now = nowParts(biz.timezone);
  switch (state.step) {
    case 'service': {
      const anyPick = RE_ANY.test(text) || RE_YES.test(text);
      const service = findService(ctx.services, text) || (anyPick ? ctx.services[0] : null);
      const idx = parseChoiceIndex(text, ctx.services.length);
      const chosen = service || (idx != null ? ctx.services[idx] : null);
      if (!chosen) return null;
      b.serviceId = chosen.id;
      state.booking = b;
      return afterServiceChosen(db, biz, state, ctx);
    }
    case 'doctor': {
      const anyPick = RE_ANY.test(text) || RE_YES.test(text);
      const doctor = findDoctor(ctx.doctors, text) || (anyPick ? ctx.doctors[0] : null);
      const idx = parseChoiceIndex(text, ctx.doctors.length);
      const chosen = doctor || (idx != null ? ctx.doctors[idx] : null);
      const date = parseDate(text, now.date);
      if (!chosen && date) {
        // answered with a day instead of a doctor: take the first doctor and keep going
        b.doctorId = ctx.doctors[0].id;
        state.booking = b;
        return showSlotsFor(db, biz, state, ctx, date);
      }
      if (!chosen) return null;
      b.doctorId = chosen.id;
      state.booking = b;
      if (b.date) return showSlotsFor(db, biz, state, ctx, b.date);
      state.step = 'date';
      return ['أي يوم يناسبك؟ (اليوم، بكرة، أو تاريخ مثل 12 ديسمبر)'];
    }
    case 'date': {
      const date = parseDate(text, now.date);
      if (!date) return null;
      // "بكرة الصبح" names a day and a window. Keep the window: the list answers
      // the morning, and says so when the morning is full.
      const part = parseDayPart(text);
      state.booking.dayPart = part ? part.key : null;
      return showSlotsFor(db, biz, state, ctx, date);
    }
    case 'waitlist_ask': {
      if (RE_YES.test(text)) return joinWaitlist(db, biz, state, ctx);
      if (RE_NO.test(text)) {
        state.waitlist = null;
        state.step = 'date';
        return ['تمام. اكتب اليوم اللي يناسبك وأشوف لك.'];
      }
      // A day typed here is a patient who does want an appointment, just not on
      // the waitlist: show that day instead of repeating the question.
      const otherDay = parseDate(text, now.date);
      if (otherDay) {
        state.waitlist = null;
        return showSlotsFor(db, biz, state, ctx, otherDay);
      }
      return null;
    }
    case 'waitlist_name': {
      const name = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (name.length < 2 || /\d/.test(name)) return null;
      state.customer_name = name;
      return joinWaitlist(db, biz, state, ctx);
    }
    case 'slot': {
      const slots = (b.slots || []).map((t) => ({ time: t }));
      const idx = parseChoiceIndex(text, slots.length);
      const picked = idx != null ? slots[idx].time : parseTime(text);
      const part = picked ? null : parseDayPart(text);
      const service = ctx.services.find((s) => s.id === b.serviceId);
      const duration = service ? service.duration_minutes : 30;
      const live = booking.getSlots(db, {
        businessId: biz.id, doctorId: b.doctorId, date: b.date, durationMinutes: duration,
      });

      // "العصر" / "بعد الظهر" / "الصبح": narrow the list instead of dead-ending.
      if (part) {
        const inWindow = live.filter((s) => toMinutes(s.time) >= toMinutes(part.from) && toMinutes(s.time) < toMinutes(part.to));
        if (inWindow.length) {
          state.booking.slots = inWindow.slice(0, MAX_SLOTS_SHOWN).map((s) => s.time);
          state.step = 'slot';
          return [
            `مواعيد ${part.label} ${formatDateAr(b.date)}:\n${slotsText(inWindow.slice(0, MAX_SLOTS_SHOWN))}`,
            'اختر رقم الموعد أو اكتب الوقت.',
          ];
        }
        // Full today: say it, then the nearest times today, and only then
        // another day — the patient is standing in today.
        const after = live.filter((s) => toMinutes(s.time) >= toMinutes(part.to));
        if (after.length) {
          state.booking.slots = after.slice(0, MAX_SLOTS_SHOWN).map((s) => s.time);
          state.step = 'slot';
          return [
            `${part.label} مليان ${formatDateAr(b.date)}.\nأقرب مواعيد نفس اليوم:\n${slotsText(after.slice(0, MAX_SLOTS_SHOWN))}`,
            'اختر رقم الموعد أو اكتب الوقت، أو اكتب يوم ثاني.',
          ];
        }
        return offerNextDay(db, biz, state, ctx, part);
      }
      if (!picked) {
        // A patient answering the slot list with a day ("بكرة" / "الأحد") moves
        // the day, not the conversation into "ما فهمت".
        const otherDay = parseDate(text, now.date);
        if (otherDay === b.date) {
          return [`هذي أوقات ${formatDateAr(b.date)} نفسها اللي فوق. اختر رقم الموعد، أو اكتب يوم ثاني.`];
        }
        if (otherDay) return showSlotsFor(db, biz, state, ctx, otherDay);
        return null;
      }

      if (!live.some((s) => s.time === picked)) {
        const free = live.slice(0, MAX_SLOTS_SHOWN);
        if (!free.length) return offerNextDay(db, biz, state, ctx, null);
        state.booking.slots = free.map((s) => s.time);
        return ['للأسف هذا الوقت انحجز قبلك. هذي المواعيد الفاضية:\n' + slotsText(free)];
      }
      b.time = picked;
      b.dayPart = null;
      state.booking = b;
      if (b.rescheduleOf) {
        const doctor = ctx.doctors.find((d) => d.id === b.doctorId);
        state.step = 'reschedule_confirm';
        return [
          `أراجع معك التأجيل:\nالخدمة: ${service ? service.name : ''}\nالطبيب: ${doctor ? doctor.name : ''}\nالموعد الجديد: ${formatDateAr(b.date)} - ${formatTimeAr(b.time)}`,
          'أأجل موعدك؟ (نعم / لا)',
        ];
      }
      if (b.name && b.phone) {
        state.step = 'confirm';
        return reviewSummary(ctx, b);
      }
      if (b.name) {
        return [`تمام ${b.name}.`].concat(askForPhone(db, state, b));
      }
      state.step = 'name';
      return ['تمام. باسم مين الحجز؟'];
    }
    case 'name': {
      const name = String(rawText).trim()
        .replace(/^(اسمي|انا|أنا|معك|باسم)\s+/, '')
        .slice(0, 80);
      const looksLikeQuestion = /[?؟]/.test(name) || name.split(' ').length > 4 ||
        RE_PRICE.test(text) || RE_HOURS.test(text) || RE_SERVICES.test(text) ||
        RE_DOCTORS.test(text) || RE_INSURANCE.test(text);
      if (looksLikeQuestion || name.length < 2) return null;
      b.name = name;
      state.booking = b;
      return askForPhone(db, state, b);
    }
    case 'phone_confirm': {
      // One tap: the number is the one this thread is writing from.
      const offered = offeredPhone(db, state);
      if (!offered) {
        state.step = 'phone';
        return ['تمام، اكتب رقم جوالك للتأكيد.'];
      }
      const digits = String(rawText).replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length >= 8) {
        b.phone = digits;
        state.booking = b;
        return afterPhone(db, biz, state, ctx, b);
      }
      if (RE_NO.test(text)) {
        state.step = 'phone';
        return ['تمام، اكتب رقم جوالك للتأكيد.'];
      }
      if (!RE_YES.test(text)) return null;
      b.phone = offered;
      state.booking = b;
      return afterPhone(db, biz, state, ctx, b);
    }
    case 'phone': {
      const digits = String(rawText).replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length < 8) return null;
      b.phone = digits;
      state.booking = b;
      return afterPhone(db, biz, state, ctx, b);
    }
    case 'email': {
      const typed = String(rawText).trim();
      const looksLikeEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(typed);
      b.email = looksLikeEmail ? typed.toLowerCase() : null;
      b.emailAsked = true;
      state.booking = b;
      state.step = 'confirm';
      return reviewSummary(ctx, b);
    }
    case 'confirm': {
      if (RE_NO.test(text)) {
        // Declining the review usually means the time is wrong, not the day: the
        // same day's free slots come back so the patient can pick another one,
        // instead of a bare "choose a day" that then rejects a slot number.
        if (b.date) return ['تمام، نختار وقت ثاني.'].concat(showSlotsFor(db, biz, state, ctx, b.date));
        state.step = 'date';
        return ['تمام، اختر يوم ثاني.'];
      }
      if (!RE_YES.test(text)) return null;
      const result = booking.createBooking(db, {
        businessId: biz.id, doctorId: b.doctorId, serviceId: b.serviceId,
        patientName: b.name, patientPhone: b.phone, patientEmail: b.email || null,
        date: b.date, time: b.time, source: 'chat',
        hold: booking.closedNow(db, biz.id),
      });
      if (!result.ok) {
        if (result.error === 'slot_unavailable' || result.error === 'slot_taken') {
          state.step = 'date';
          return ['للأسف الوقت انحجز قبل ثواني. اختر يوم أو وقت ثاني.'];
        }
        state.step = 'idle';
        return ['صار خطأ في الحجز، حولتك للاستقبال.'];
      }
      db.prepare('UPDATE chat_sessions SET customer_name = ?, customer_phone = ? WHERE id = ?')
        .run(b.name, b.phone, state.sessionId);
      state.customer_name = b.name;
      state.customer_phone = b.phone;
      state.step = 'idle';
      state.booking = {};
      return [bookingSummary(db, biz, result.booking, result.service, result.doctor), 'تبغى شي ثاني؟'];
    }
    case 'cancel_phone': {
      const digits = String(rawText).replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length < 8) return null;
      state.customer_phone = digits;
      db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(digits, state.sessionId);
      return cancelForPhone(db, biz, state, digits);
    }
    case 'reschedule_phone': {
      const digits = String(rawText).replace(/[^\d+]/g, '');
      if (digits.replace(/\D/g, '').length < 8) return null;
      state.customer_phone = digits;
      db.prepare('UPDATE chat_sessions SET customer_phone = ? WHERE id = ?').run(digits, state.sessionId);
      return pickReschedule(db, biz, state, digits);
    }
    case 'reschedule_pick': {
      const list = state.rescheduleList || [];
      const idx = parseChoiceIndex(text, list.length);
      if (idx == null) {
        // "العصر" or "الصبح" narrows which appointment they mean.
        const part = parseDayPart(text);
        if (part) {
          const inWindow = list.filter((r) => {
            const mins = toMinutes(r.start_at.slice(11, 16));
            return mins != null && mins >= toMinutes(part.from) && mins < toMinutes(part.to);
          });
          if (inWindow.length === 1) {
            const one = inWindow[0];
            state.booking = { serviceId: one.service_id, doctorId: one.doctor_id, rescheduleOf: one.id };
            state.step = 'reschedule_date';
            return rescheduleDayQuestion(db, biz, state, ctx, [
              `موعدك الحالي: ${one.service_name} — ${formatDateAr(one.start_at.slice(0, 10))} ${formatTimeAr(one.start_at.slice(11, 16))}.`,
            ]);
          }
          if (inWindow.length > 1) {
            state.rescheduleList = inWindow;
            const lines = inWindow.map((r, i) => `${i + 1}) ${r.service_name} — ${formatDateAr(r.start_at.slice(0, 10))} ${formatTimeAr(r.start_at.slice(11, 16))}`);
            return [`مواعيد ${part.label}:\n` + lines.join('\n'), 'اختر رقم الموعد.'];
          }
        }
        return null;
      }
      const one = list[idx];
      state.booking = { serviceId: one.service_id, doctorId: one.doctor_id, rescheduleOf: one.id };
      state.step = 'reschedule_date';
      return rescheduleDayQuestion(db, biz, state, ctx, [
        `موعدك الحالي: ${one.service_name} — ${formatDateAr(one.start_at.slice(0, 10))} ${formatTimeAr(one.start_at.slice(11, 16))}.`,
      ]);
    }
    case 'cancel_pick': {
      const list = state.cancelList || [];
      const idx = parseChoiceIndex(text, list.length);
      if (idx == null) return null;
      const one = list[idx];
      state.booking = Object.assign({}, state.booking, { cancelOf: one.id, cancelLabel: one.label });
      state.step = 'cancel_confirm';
      return [`تبغى تلغي موعدك: ${one.label}؟`, 'اكتب "نعم" وألغيه، أو "لا" وأخليه زي ما هو.'];
    }
    case 'cancel_confirm': {
      if (RE_NO.test(text)) {
        state.step = 'idle';
        state.booking = {};
        return ['تمام، ما ألغيت شي. موعدك باقي زي ما هو.'];
      }
      if (!RE_YES.test(text)) return null;
      return cancelNow(db, biz, state);
    }
    case 'reschedule_date': {
      // A number picks from the days the bot just offered.
      const dayList = state.rescheduleDays || [];
      const dayIdx = parseChoiceIndex(text, dayList.length);
      if (dayIdx != null) return showSlotsFor(db, biz, state, ctx, dayList[dayIdx]);
      const date = parseDate(text, now.date);
      if (!date) return null;
      return showSlotsFor(db, biz, state, ctx, date);
    }
    case 'reschedule_confirm': {
      if (RE_NO.test(text)) {
        state.step = 'reschedule_date';
        return ['تمام، اختر يوم ثاني.'];
      }
      if (!RE_YES.test(text)) return null;
      const result = booking.rescheduleBooking(db, {
        businessId: biz.id, bookingId: b.rescheduleOf, doctorId: b.doctorId, date: b.date, time: b.time,
      });
      if (!result.ok) {
        if (result.error === 'slot_unavailable' || result.error === 'slot_taken') {
          state.step = 'reschedule_date';
          return ['للأسف هذا الوقت انحجز قبلك. اختر يوم أو وقت ثاني.'];
        }
        state.step = 'idle';
        state.booking = {};
        return ['ما قدرنا نأجل الموعد. حوّلتك للاستقبال.'];
      }
      state.step = 'idle';
      state.booking = {};
      const row = result.booking;
      return [
        `تم تأجيل موعدك ✓\nالخدمة: ${row.service_name || ''}\nالموعد الجديد: ${formatDateAr(row.start_at.slice(0, 10))} - ${formatTimeAr(row.start_at.slice(11, 16))}\nرقم الحجز: ${row.id}`,
        'ننتظرك، ولو احتجت شي ثاني أنا موجودة.',
      ];
    }
    default:
      return null;
  }
}

// A question that does not belong to the current step but must not be ignored.
function sideAnswer(db, biz, state, rawText, ctx) {
  const text = normalizeArabic(rawText);
  if (RE_THANKS.test(text)) return ['العفو، حياك الله.'];
  if (RE_INSURANCE.test(text)) return insuranceReply(db, biz, state, rawText, ctx);
  if (RE_PRICE.test(text)) return priceReply(db, biz, state, rawText, ctx);
  // «الخميس متى تفتحون؟» names a day: answer that day. The whole-week list is
  // the answer to «متى تفتحون؟» alone.
  const askedDay = weekdayFromText(text);
  if (askedDay != null && RE_HOURS.test(text)) return [dayHoursText(db, biz, askedDay)];
  if (RE_HOURS.test(text)) return [hoursText(db, biz)];
  if (askedDay != null) return [dayHoursText(db, biz, askedDay)];
  if (RE_SERVICES.test(text)) return [listServicesText(biz, ctx.services), 'تبغى تحجز؟'];
  if (RE_DOCTORS.test(text)) return doctorsReply(ctx);
  if (RE_LOCATION.test(text)) return [locationText(biz)];
  if (RE_GREETING.test(text)) return greetingReply(db, biz);
  return null;
}

function runStep(db, biz, state, rawText, ctx) {
  const text = normalizeArabic(rawText);
  const b = state.booking || {};

  if (state.step === 'branch') return branchStep(db, biz, state, rawText);

  if (RE_RESET.test(text)) {
    state.step = 'idle';
    state.booking = {};
    state.misses = 0;
    return ['خلاص، ألغيت الحجز الجاري. كيف أقدر أساعدك؟'];
  }

  const direct = stepAnswer(db, biz, state, rawText, text, ctx, b);
  if (direct) {
    state.misses = 0;
    return direct;
  }

  // The patient asked something else in the middle of the flow: answer it and
  // come back to the step instead of repeating the same prompt forever.
  const side = sideAnswer(db, biz, state, rawText, ctx);
  if (side) {
    const replies = withoutCloser(side);
    // A service this clinic does not offer means the booking in progress is not
    // what they want: start the choice again from the real list instead of
    // pushing on with a doctor for a service they never asked about.
    if (state.unmetService) {
      state.unmetService = false;
      state.booking = {};
      state.step = 'service';
      return replies.concat(['أي خدمة من اللي عندنا تحب تحجز؟']);
    }
    state.misses = 0;
    const again = state.step && state.step !== 'idle' ? stepQuestion(db, biz, state, ctx) : '';
    return again ? replies.concat([again]) : replies;
  }

  // Name or phone volunteered before it was asked for: keep it, do not miss.
  const captured = captureIdentity(rawText);
  if (captured) {
    const merged = Object.assign({}, state.booking || {}, captured);
    state.booking = merged;
    if (captured.name) state.customer_name = captured.name;
    if (captured.phone) state.customer_phone = captured.phone;
    const ack = captured.name && captured.phone
      ? `تمام ${captured.name}، سجلت اسمك وجوالك.`
      : (captured.name ? `تمام ${captured.name}.` : 'تمام، سجلت جوالك.');
    if (merged.serviceId && merged.doctorId && merged.date && merged.time) {
      state.step = 'confirm';
      return [ack].concat(reviewSummary(ctx, merged));
    }
    state.misses = 0;
    return [ack, retryText(db, biz, state, ctx)];
  }

  state.misses = (state.misses || 0) + 1;
  if (state.misses >= 2) {
    const step = state.step;
    state.misses = 0;
    insights.logEvent(db, biz.id, 'unsure', rawText, { sessionId: state.sessionId, detail: step });
    return handoff(db, biz, state, rawText, ctx,
      'البوت ما قدر يكمل المحادثة: توقف عند ' + (STEP_LABELS[step] || step));
  }
  return [retryText(db, biz, state, ctx)];
}

// One clear answer to a plain question, or null when nothing here matches. The
// caller owns the miss counter, so an answered question does not leave a mark
// that pushes the next one into a handoff.
function intentAnswer(db, biz, state, rawText, text, ctx) {
  // «ما أبغى ألغي» / «لا تلغون موعدي»: the patient is telling the bot to keep
  // the appointment, not to cancel it.
  if (RE_CANCEL_NEGATED.test(text)) {
    return ['تمام، ما ألغيت موعدك. موعدك باقي زي ما هو، وإذا تبغى تغيّره اكتب «أبغى أغير موعدي».'];
  }

  // Cancelling an appointment frees the slot, and the waitlist takes it from there.
  if (RE_CANCEL_APPOINTMENT.test(text)) {
    const phone = state.customer_phone || '';
    if (phone) return cancelForPhone(db, biz, state, phone);
    state.step = 'cancel_phone';
    return ['أبشر، ألغي لك موعدك. اكتب رقم الجوال اللي محجوز فيه الموعد.'];
  }

  // The reminder's own two words, answered at last. Only when there is a booking
  // to answer about; otherwise «حاضر» stays the greeting it was.
  if (RE_ACK.test(text)) {
    const acked = ackForPhone(db, biz, state);
    if (acked) return acked;
  }

  // Moving an existing booking, not making a second one.
  if (RE_RESCHEDULE.test(text)) return startReschedule(db, biz, state);

  if (RE_BOOKING.test(text)) {
    const service = findService(ctx.services, text);
    const named = findDoctor(ctx.doctors, text);
    const attempt = doctorAttempt(text);
    // «أبغى أحجز تقويم» when the clinic has no تقويم: say so before starting a
    // flow whose first question the patient already answered wrongly.
    const missing = service ? null : unmatchedServiceWord(ctx.services, text);
    if (missing) {
      state.misses = 0;
      return [
        `ما عندنا ${missing} في ${biz.name}.`,
        listServicesText(biz, ctx.services),
        'أي واحدة منها تحب؟',
      ];
    }
    if (attempt && !findDoctor(ctx.doctors, attempt) && !service) {
      insights.logEvent(db, biz.id, 'unknown_doctor', rawText, { sessionId: state.sessionId, detail: attempt });
      return [
        `ما لقيت طبيب باسم «${attempt}» عندنا.`,
        'فريقنا:\n' + doctorLines(ctx),
        'لو تبي طبيب غير المذكور، أقدر أحولك للاستقبال.',
      ];
    }
    const when = {
      date: parseDate(text, nowParts(biz.timezone).date) || null,
      dayPart: (parseDayPart(text) || {}).key || null,
      time: parseTime(text) || null,
    };
    return startBooking(db, biz, state, ctx, service, named, when);
  }

  if (RE_INSURANCE.test(text)) return insuranceReply(db, biz, state, rawText, ctx);

  if (RE_PRICE.test(text)) return priceReply(db, biz, state, rawText, ctx);

  if (RE_SERVICES.test(text)) return [listServicesText(biz, ctx.services), 'تبغى تحجز؟'];

  // "عندكم تبييض؟" — a service named inside a yes/no question is a price
  // question. A question about children or pregnancy is not: the bot does not
  // know the clinic's rule for that case, so it says so and hands off.
  // A complaint, not a service name: offer the clinic's service for it and start
  // the booking, or say plainly that the clinic has nothing for it and hand off.
  // A complaint reads as a symptom even when the service keyword also matched:
  // «وجع في ضرسي» contains «ضرس», and the clinic's extraction service is not the
  // answer to pain.
  const symptom = readSymptom(ctx.services, rawText);
  if (symptom && symptom.service) {
    insights.logEvent(db, biz.id, 'symptom', rawText, { sessionId: state.sessionId, detail: symptom.label + ' → ' + symptom.service.name });
    const when = {
      date: parseDate(text, nowParts(biz.timezone).date) || null,
      dayPart: (parseDayPart(text) || {}).key || null,
    };
    return [`أفهم إن عندك ${symptom.label}.`].concat(startBooking(db, biz, state, ctx, symptom.service, null, when));
  }
  if (symptom && !symptom.service) {
    insights.logEvent(db, biz.id, 'symptom_unmet', rawText, { sessionId: state.sessionId, detail: symptom.label });
    return [`أفهم إن عندك ${symptom.label}، وما عندنا خدمة مسجلة للحالة دي في ${biz.name}.`]
      .concat(handoff(db, biz, state, rawText, ctx, 'عَرَض يحتاج تقييم: ' + symptom.label));
  }

  const special = /اطفال|طفل|عمر|سن |حامل|حمل/.test(text) ? findService(ctx.services, text) : null;
  if (special) {
    insights.logEvent(db, biz.id, 'unsure', rawText, { sessionId: state.sessionId, detail: 'special_case' });
    return [`ما عندي معلومات عن ${special.name} للأطفال أو الحالات الخاصة، وما أبغى أعطيك جواب غلط.`]
      .concat(handoff(db, biz, state, rawText, ctx, 'سؤال عن حالة خاصة (أطفال أو حمل) — يحتاج تأكيد من الاستقبال'));
  }
  if (RE_HAS_SERVICE.test(text)) {
    const named = findService(ctx.services, text);
    if (named) return priceReply(db, biz, state, rawText, ctx);
  }

  // A weekday with the hours question («الخميس متى تفتحون؟») is that day's
  // hours; a weekday on its own ("والجمعة؟") is the same answer.
  const askedDay = weekdayFromText(text);
  if (askedDay != null) return [dayHoursText(db, biz, askedDay)];
  if (RE_HOURS.test(text)) return [hoursText(db, biz)];

  if (RE_DOCTORS.test(text)) return doctorsReply(ctx);

  if (RE_LOCATION.test(text)) return [locationText(biz)];

  if (RE_GREETING.test(text)) return greetingReply(db, biz);

  if (RE_THANKS.test(text)) return ['العفو، حياك الله في أي وقت.'];

  if (RE_YES.test(text) || RE_NO.test(text)) {
    return ['تبغى تحجز موعد؟ اكتب "أبغى موعد" وأنا أساعدك خطوة بخطوة.'];
  }

  return null;
}

function runIntent(db, biz, state, rawText, ctx) {
  const text = normalizeArabic(state.lang === 'en' ? patientCopy.toArabic(rawText) : rawText);
  const answer = intentAnswer(db, biz, state, rawText, text, ctx);
  if (answer) {
    state.misses = 0;
    return answer;
  }

  // The clinic's own knowledge base, quoted as the clinic wrote it. This is the
  // only way a rules-only bot can answer a policy question, so it runs before
  // the miss counter turns the question into a handoff.
  const known = knowledge.answerFor(db, biz.id, rawText);
  if (known) {
    state.misses = 0;
    insights.logEvent(db, biz.id, 'kb_answer', rawText, { sessionId: state.sessionId, detail: known.title });
    return [known.text];
  }

  // A bare service name is a patient trying to book: «تنظيف». After a handoff
  // the session is idle, and without this the same sentence went to the
  // reception a second time and the thread could never book again.
  if (!state.step || state.step === 'idle') {
    const named = findService(ctx.services, text);
    if (named) return startBooking(db, biz, state, ctx, named, null, { date: null, dayPart: null });
    // A day or a doctor, with no service yet: still a patient booking. Ask the
    // one question the flow needs instead of handing the thread to reception.
    const day = parseDate(text, nowParts(biz.timezone).date);
    const doc = findDoctor(ctx.doctors, text);
    // A day or a doctor with no booking in progress starts one. It used to say
    // «تمام، نكمل الحجز» as if a booking were already open, which reads like the
    // bot lost the thread it never had; the day the patient gave is kept.
    if (day || doc) return startBooking(db, biz, state, ctx, null, doc, { date: day, dayPart: null });
  }

  // One unknown question is enough. The patient asked something the clinic's bot
  // cannot answer, so a person takes it from here in the same message — a second
  // «ما فهمت» only costs them a turn.
  state.misses = 0;
  insights.logEvent(db, biz.id, 'unsure', rawText, { sessionId: state.sessionId });
  return handoff(db, biz, state, rawText, ctx, 'سؤال خارج معلومات العيادة — البوت ما عرف يجاوب');
}

function buildContext(db, biz) {
  return {
    services: servicesOf(db, biz.id),
    doctors: doctorsOf(db, biz.id),
    staff: staffOf(db, biz.id),
  };
}

// The closed-hours line is said once per conversation, wherever it came from:
// the greeting says it, and the booking that follows does not repeat it.
function respond(db, biz, state, rawText) {
  // The dialect the patient writes in is kept for the conversation, so a reply
  // does not switch style halfway through a booking.
  const said = detectDialect(rawText);
  if (said) {
    const score = dialectScore(rawText);
    const markers = said === 'eg' ? score.eg : score.gulf;
    // A conversation keeps its dialect: one word from the other style (عندكم is
    // used in Egypt too) does not flip the bot halfway through a booking. A
    // patient who really switches says two clear markers.
    if (!state.dialect || state.dialect === said || markers >= 2) state.dialect = said;
  }
  // A patient who writes English gets English back. Pinned to the conversation
  // like the dialect, so a later "yes" or "tomorrow" does not flip it back.
  if (patientCopy.looksEnglish(rawText)) state.lang = 'en';
  const replies = respondInner(db, biz, state, rawText);
  const note = closedNote(db, biz);
  if (note && Array.isArray(replies) && replies.includes(note)) state.closedSaid = true;
  return speak(replies, state.dialect, state.lang);
}

function respondInner(db, biz, state, rawText) {
  const ctx = buildContext(db, biz);
  // Same engine, same flow: an English message is read as the Arabic it means,
  // and the reply is worded in English on the way out.
  const text = normalizeArabic(state.lang === 'en' ? patientCopy.toArabic(rawText) : rawText);

  // «لا ترسلون لي عروض» was honoured on WhatsApp and ignored everywhere else, so
  // the consent record depended on which channel the patient used. Only when no
  // booking is in progress: mid-flow «إلغاء» means cancel this booking.
  if ((!state.step || state.step === 'idle') && optoutLib.isStopMessage(rawText)) {
    consentLib.recordStop(db, {
      businessId: biz.id, phone: state.customer_phone || '', channel: 'chat', conversationId: state.sessionId,
    });
    return ['تم، ما بنرسل لك رسائل تسويقية بعد. لو احتجت موعد كلمنا.'];
  }

  // A complaint is not a generic handoff: it gets its own apology and reason.
  if (RE_COMPLAINT.test(text)) return complaintReply(db, biz, state, rawText, ctx);

  // Human handoff always wins.
  if (RE_HANDOFF.test(text)) return handoff(db, biz, state, rawText, ctx, 'طلب التحدث مع موظف');

  // A cancel or reschedule request in the middle of a booking starts that flow
  // instead of being swallowed by the step we are on.
  if (state.step && state.step !== 'idle') {
    // A bare "إلغاء" mid-booking cancels what we were doing. Only a request
    // that names the appointment cancels a real booking.
    const wantsCancel = RE_CANCEL_APPOINTMENT.test(text) && state.step !== 'cancel_phone' &&
      /موعد|حجز|موعدي|حجزي/.test(text);
    const wantsReschedule = RE_RESCHEDULE.test(text) && !/^reschedule/.test(state.step);
    if (wantsCancel || wantsReschedule) {
      state.booking = {};
      state.step = 'idle';
    }
  }

  if (state.step && state.step !== 'idle') {
    const stepped = runStep(db, biz, state, rawText, ctx);
    if (stepped) return stepped;
  }
  return runIntent(db, biz, state, rawText, ctx);
}

function createSession(db, businessId) {
  const id = 'cs_' + crypto.randomBytes(9).toString('hex');
  db.prepare('INSERT INTO chat_sessions (id, business_id, state) VALUES (?, ?, ?)').run(id, businessId, '{}');
  return id;
}

// One conversation per patient. The phone is the identity, whatever shape it was
// typed in, and the WhatsApp thread is the one that owns the number: a thread
// that later learns the phone is folded into it. Messages and handoffs move, so
// nothing is lost, and the empty thread is marked merged instead of deleted, so
// a link someone already has still resolves.
function mergeSessions(db, intoId, fromIds) {
  const ids = (fromIds || []).filter((id) => id && id !== intoId);
  if (!ids.length) return intoId;
  const tx = db.transaction(() => {
    for (const id of ids) {
      db.prepare('UPDATE chat_messages SET session_id = ? WHERE session_id = ?').run(intoId, id);
      db.prepare('UPDATE handoffs SET session_id = ? WHERE session_id = ?').run(intoId, id);
      db.prepare("UPDATE chat_sessions SET status = 'merged', state = ?, updated_at = datetime('now') WHERE id = ?")
        .run(JSON.stringify({ mergedInto: intoId }), id);
    }
    db.prepare("UPDATE chat_sessions SET updated_at = datetime('now') WHERE id = ?").run(intoId);
  });
  tx();
  return intoId;
}

// Called once a turn is finished, so a thread that just learned the patient's
// phone joins the thread that number already owns.
function foldIntoPhoneThread(db, sessionId) {
  const session = getSession(db, sessionId);
  if (!session || !session.customer_phone) return sessionId;
  const key = crm.phoneKey(session.customer_phone);
  if (!key) return sessionId;
  const others = db.prepare(
    `SELECT * FROM chat_sessions
      WHERE business_id = ? AND id <> ? AND status <> 'merged'
        AND customer_phone IS NOT NULL AND TRIM(customer_phone) <> ''
      ORDER BY (channel = 'whatsapp') DESC, updated_at DESC`
  ).all(session.business_id, sessionId).filter((row) => crm.phoneKey(row.customer_phone) === key);
  if (!others.length) return sessionId;
  if (session.channel === 'whatsapp') {
    return mergeSessions(db, sessionId, others.filter((row) => row.channel !== 'whatsapp').map((row) => row.id));
  }
  const canonical = others.find((row) => row.channel === 'whatsapp');
  if (!canonical) return sessionId;
  return mergeSessions(db, canonical.id, [sessionId]);
}

function getSession(db, sessionId) {
  return db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId);
}

function messagesOf(db, sessionId) {
  return db.prepare('SELECT role, body, created_at, author FROM chat_messages WHERE session_id = ? ORDER BY id').all(sessionId);
}

function addMessage(db, sessionId, role, body, extra) {
  const more = extra || {};
  const info = db.prepare('INSERT INTO chat_messages (session_id, role, body, channel, status) VALUES (?, ?, ?, ?, ?)')
    .run(sessionId, role, body, more.channel || null, more.status || 'local');
  return Number(info.lastInsertRowid);
}

function handleMessage(db, sessionId, rawText) {
  const session = getSession(db, sessionId);
  if (!session) return { ok: false, error: 'session_not_found' };
  const biz = db.prepare('SELECT * FROM businesses WHERE id = ?').get(session.business_id);
  if (!biz) return { ok: false, error: 'business_not_found' };
  if (!biz.bot_enabled) {
    return { ok: false, error: 'bot_disabled', messages: ['البوت متوقف حاليًا لهذا النشاط.'] };
  }
  // Same plan gate as the AI path: a clinic over its limit, out of trial or
  // suspended gets one polite message and no answer.
  const gate = plans.canRespond(db, biz.id);
  if (!gate.ok) {
    addMessage(db, sessionId, 'user', String(rawText).slice(0, 2000));
    addMessage(db, sessionId, 'bot', gate.message);
    return { ok: true, replies: [gate.message], blocked: true, reason: gate.reason };
  }
  const state = JSON.parse(session.state || '{}');
  state.sessionId = sessionId;
  if (session.customer_name) state.customer_name = session.customer_name;
  if (session.customer_phone) state.customer_phone = session.customer_phone;

  // The patient picked a branch earlier in this thread: the rest of the
  // conversation is that branch, if it still belongs to this account.
  if (state.branchId && state.branchId !== biz.id && branchesLib.inGroup(db, biz.id, state.branchId)) {
    const chosen = db.prepare('SELECT * FROM businesses WHERE id = ?').get(state.branchId);
    if (chosen) biz = chosen;
  }

  addMessage(db, sessionId, 'user', String(rawText).slice(0, 2000));
  const replies = respond(db, biz, state, String(rawText));
  for (const body of replies) addMessage(db, sessionId, 'bot', body);

  db.prepare('UPDATE chat_sessions SET state = ?, customer_name = ?, customer_phone = ?, updated_at = datetime(\'now\') WHERE id = ?')
    .run(JSON.stringify(state), state.customer_name || null, state.customer_phone || null, sessionId);

  return { ok: true, replies, state };
}

module.exports = {
  respond, handleMessage, createSession, getSession, messagesOf, addMessage, mergeSessions, foldIntoPhoneThread,
  findService, findDoctor, listServicesText, money, hoursText, bookingSummary,
};
