'use strict';
// The bot speaks Gulf Arabic to a Gulf clinic's patients, and some of those
// patients write in English. The path is the same one either way: the flow
// decides what to say, and this file says it in the patient's language. Nothing
// here knows about bookings; it maps the Arabic the flow already produced.
//
// Two layers, because the flow's lines are built, not stored:
//   - exact lines that never change (a question, a label) are a lookup,
//   - lines carrying a name, a date or a price are a pattern, so the Arabic
//     around the value is translated and the value is carried across.
// Anything with no English row stays Arabic on purpose: an Arabic line in an
// English thread is a visible gap, not a silently wrong sentence.

const TIME_WORDS = [[/^ص[،,.؟!?]*$/, 'am'], [/^م[،,.؟!?]*$/, 'pm']];

const PART_OF_DAY = { 'morning': true, 'afternoon': true, 'evening': true };

const WORDS = {
  'السبت': 'Saturday', 'الأحد': 'Sunday', 'الإثنين': 'Monday', 'الاثنين': 'Monday', 'الثلاثاء': 'Tuesday',
  'الأربعاء': 'Wednesday', 'الخميس': 'Thursday', 'الجمعة': 'Friday',
  'يناير': 'January', 'فبراير': 'February', 'مارس': 'March', 'أبريل': 'April', 'مايو': 'May', 'يونيو': 'June',
  'يوليو': 'July', 'أغسطس': 'August', 'سبتمبر': 'September', 'أكتوبر': 'October', 'نوفمبر': 'November', 'ديسمبر': 'December',
  'اليوم': 'today', 'بكرة': 'tomorrow', 'غدًا': 'tomorrow', 'أمس': 'yesterday',
  'صباحًا': 'morning', 'صباحا': 'morning', 'الصباح': 'morning', 'صباح': 'morning',
  'مساءً': 'evening', 'مساء': 'evening', 'المساء': 'evening', 'ظهرًا': 'afternoon', 'ظهرا': 'afternoon', 'بعد الظهر': 'afternoon',
  'ريال': 'SAR', 'دقيقة': 'min', 'دقائق': 'min', 'ساعة': 'hour', 'ساعات': 'hours',
};

const EXACT = {
  'تقدر تسألني عن الأسعار، الدوام، أو تحجز موعد.': 'You can ask me about prices, opening hours, or book an appointment.',
  'أي يوم يناسبك؟ (مثلًا: اليوم، بكرة، أو تاريخ مثل 12 ديسمبر)': 'Which day suits you? (for example: today, tomorrow, or a date like 12 December)',
  'اختر رقم الموعد أو اكتب الوقت.': 'Pick the number of the slot, or type the time.',
  'اختر رقم اليوم، أو اكتب تاريخ مثل 12 ديسمبر.': 'Pick the number of the day, or type a date like 12 December.',
  'تمام. باسم مين الحجز؟': 'Good. What name is the booking under?',
  'بسجّل على الرقم هذا، تمام؟ (نعم / لا)': 'I will book it on this number, is that right? (yes / no)',
  'اكتب رقم جوالك للتأكيد؟': 'What is your mobile number?',
  'أراجع معك:': 'Let me check with you:',
  'أحجز لك؟ (نعم / لا)': 'Shall I book it? (yes / no)',
  'تم حفظ طلبك ✓': 'Your request is saved ✓',
  'تبغى شي ثاني؟': 'Anything else?',
  'الخدمة': 'Service',
  'الطبيب': 'Doctor',
  'الموعد': 'Appointment',
  'الاسم': 'Name',
  'باسم': 'Name',
  'رقم الحجز': 'Booking number',
  'الجوال': 'Mobile',
  'العيادة مقفلة الآن، وموظف الاستقبال يثبّت لك الموعد أول ما يفتح. الموعد محفوظ لك.': 'The clinic is closed right now. Reception will confirm your appointment when it opens; the slot is held for you.',
  'الموعد محفوظ لك، لكنه ما زال ينتظر تأكيد الاستقبال.': 'Your appointment is held, and still waiting for reception to confirm it.',
  'تمام، نبدأ الحجز. أي خدمة تبغى؟': 'Right, let us start. Which service do you want?',
  'ما فيه أطباء متاحين للحجز حاليًا، حولتك للاستقبال.': 'No doctors are available for booking right now. I have passed you to reception.',
  'تبغى تحجز موعد؟ اكتب "أبغى موعد" وأنا أساعدك خطوة بخطوة.': 'Would you like to book? Type "I want an appointment" and I will walk you through it.',
  'أهلًا بك، كيف نقدر نخدمك؟': 'Welcome, how can I help?',
  'العفو، حياك الله في أي وقت.': 'You are welcome any time.',
  'تبغى تحجز؟': 'Would you like to book?',
  'أوقات الدوام:': 'Opening hours:',
  'ما لقيت لك موعد مؤكد قريب بهذا الرقم. لو تبغى، اكتب "أبغى موعد" ونساعدك تحجز.': 'I could not find a confirmed appointment on this number. If you like, type "I want an appointment" and we will book one.',
  'ما لقيت لك موعد مؤكد قريب بهذا الرقم. لو تبغى موعد جديد اكتب "أبغى موعد".': 'I could not find a confirmed appointment on this number. For a new one, type "I want an appointment".',
  'الحين مقفولين.': 'We are closed right now.',
  'اكتب "نعم" وألغيه، أو "لا" وأخليه زي ما هو.': 'Type "yes" to cancel it, or "no" to keep it as it is.',
  'لو تبغى موعد ثاني اكتب "أبغى موعد"، ونساعدك تختار.': 'For another appointment, type "I want an appointment" and we will help you pick one.',
  'ما فيه مواعيد فاضية بهذا اليوم.': 'No times are free on that day.',
  'رد بـ«أكد» ليوصلك الموعد، أو «أبي أغيّره» ونعطيك أقرب وقت ثاني.': 'Reply "confirm" to keep it, or "change it" and we will offer the next time.',
  'رد بـ«أكد» ليوصلك الموعد، أو «أبي أغيّره» ونعطيك أقرب وقت ثاني': 'Reply "confirm" to keep it, or "change it" and we will offer the next time.',
  'اختر رقم الموعد أو اكتب الوقت:': 'Pick the number of the slot, or type the time.',
  'ما لقيت هذي الخدمة. اختر رقم من القائمة اللي فوق، أو اكتب اسم الخدمة مثل «تنظيف».': 'I could not find that service. Pick a number from the list above, or type the service name.',
  'ما فهمت. تقدر تكتب «أبغى موعد» وأنا أساعدك.': 'I did not follow that. Type "I want an appointment" and I will help.',
};

const PATTERNS = [
  { re: /^أهلًا بك في (.+)، كيف نقدر نخدمك؟$/, en: (m) => `Welcome to ${m[1]}, how can I help?` },
  { re: /^(.+) مع (.+) \((.+) ريال\)\.$/, en: (m) => `${m[1]} with ${m[2]} (${m[3]} SAR).` },
  { re: /^(.+) مع (.+) \((.+) ريال\) ومدته (.+) دقيقة\.$/, en: (m) => `${m[1]} with ${m[2]} (${m[3]} SAR), ${m[4]} minutes.` },
  { re: /^المواعيد المتاحة (.+) مع (.+):$/, en: (m) => `Available times on ${m[1]} with ${m[2]}:` },
  { re: /^المواعيد المتاحة (.+):$/, en: (m) => `Available times on ${m[1]}:` },
  { re: /^رقم الحجز: (.+)$/, en: (m) => `Booking number: ${m[1]}` },
  { re: /^هذي خدماتنا وأسعارها:$/, en: () => 'These are our services and prices:' },
  { re: /^(\d+)\) (.+) - (.+) ريال \((\d+) دقيقة\)$/, en: (m) => `${m[1]}) ${m[2]} - ${m[3]} SAR (${m[4]} minutes)` },
  { re: /^هلا (.+)، نذكّرك بموعدك مع (.+) في (.+) يوم (.+) الساعة (.+)\.$/, en: (m) => `Hi ${m[1]}, this is a reminder of your appointment with ${m[2]} at ${m[3]} on ${m[4]} at ${m[5]}.` },
  { re: /^سعر (.+) (.+) ريال، ومدة الجلسة (.+) دقيقة\.$/, en: (m) => `${m[1]} is ${m[2]} SAR, and the session is ${m[3]} minutes.` },
  { re: /^دوام اليوم (.+) - (.+)\.$/, en: (m) => `Today's hours are ${m[1]} - ${m[2]}.` },
  { re: /^الحين مقفولين\. دوام اليوم (.+) - (.+)\.$/, en: (m) => `We are closed right now. Today's hours are ${m[1]} - ${m[2]}.` },
  { re: /^([A-Za-z0-9 .'&-]+) في (.+)$/, en: (m) => `${m[1]} in ${m[2]}` },
  { re: /^تبغى تلغي موعدك: (.+)\؟$/, en: (m) => `Cancel your appointment: ${m[1]}?` },
  { re: /^تم إلغاء موعدك: (.+)\.$/, en: (m) => `Your appointment is cancelled: ${m[1]}.` },
  { re: /^مواعيد (.+) مع (.+):$/, en: (m) => `Available times ${whenPhrase(m[1])} with ${m[2]}:` },
  { re: /^مواعيد (.+):$/, en: (m) => `Available times ${whenPhrase(m[1])}:` },
  { re: /^ما فيه مواعيد (.+) لأن العيادة مقفلة الحين\.$/, en: (m) => `There are no times on ${m[1]} because the clinic is closed then.` },
  { re: /^الحين مقفولين، دوامنا اليوم (.+) - (.+) وأقرب دوام (.+)\.$/, en: (m) => `We are closed right now. Today's hours are ${m[1]} - ${m[2]}, and the next opening is ${m[3]}.` },
  { re: /^(\d+)\) (\d{1,2}:\d{2} ?(?:ص|م)?)$/, en: (m) => `${m[1]}) ${m[2]}` },
  { re: /^(.+): (.+)$/, en: (m) => `${EXACT[m[1]] || m[1]}: ${m[2]}` },
];

// «الصباح السبت 12 ديسمبر» reads as "in the morning on Saturday 12 December",
// not "on morning Saturday": the part of the day is an aside, not a date.
function whenPhrase(value) {
  const parts = String(value).trim().split(/\s+/);
  const first = WORDS[parts[0]];
  if (first && PART_OF_DAY[first]) return `in the ${first} on ${parts.slice(1).join(' ')}`;
  return `on ${value}`;
}

// A date or a time inside a line: «السبت 12 ديسمبر» and «9:00 ص».
function tokens(line) {
  return String(line).split(/(\s+)/).map((part) => {
    const tail = (part.match(/[:،,.]+$/) || [''])[0];
    const bare = tail ? part.slice(0, part.length - tail.length) : part;
    const word = WORDS[part] || (tail ? WORDS[bare] : null);
    if (word) return word + tail;
    for (const [re, replacement] of TIME_WORDS) if (re.test(part)) return replacement;
    return part;
  }).join('');
}

const ARABIC = /[\u0600-\u06FF]/;

function english(line) {
  const text = String(line == null ? '' : line);
  if (!ARABIC.test(text)) return text;
  // A reply is often several lines (a heading, the list, the question). Each
  // line is its own sentence, so each is translated on its own.
  if (text.indexOf('\n') !== -1) return text.split('\n').map(english).join('\n');
  if (EXACT[text]) return tokens(EXACT[text]);
  for (const rule of PATTERNS) {
    const m = text.match(rule.re);
    if (m) {
      // The captured values may themselves carry a date in Arabic («السبت 12
      // ديسمبر»), so the frame is built first and then every token translated.
      return tokens(rule.en(m));
    }
  }
  return text;
}

function lines(list) {
  return Array.isArray(list) ? list.map(english) : list;
}

// The other direction: the patient's English becomes the Arabic the flow
// already understands, so the same engine runs and only the wording changes.
const PHRASES = [
  [/\b(i want to|i'd like to|i would like to|can i|may i|i need to|i want|book me)\b/gi, ' '],
  [/\b(appointment|appointments|booking|reservation)\b/gi, 'موعد'],
  [/\b(book|reserve|schedule)\b/gi, 'أبغى موعد'],
  [/\btomorrow\b/gi, 'بكرة'],
  [/\btoday\b/gi, 'اليوم'],
  [/\b(morning|am)\b/gi, 'صباح'],
  [/\b(afternoon|noon)\b/gi, 'بعد الظهر'],
  [/\b(evening|tonight|pm)\b/gi, 'مساء'],
  [/\b(yes|yeah|yep|ok|okay|sure|correct|right)\b/gi, 'نعم'],
  [/\b(no|nope|not now)\b/gi, 'لا'],
  [/\b(cancel|cancellation)\b/gi, 'إلغاء'],
  [/\b(reschedule|change|move|postpone)\b/gi, 'أغير موعدي'],
  [/\b(price|prices|cost|how much)\b/gi, 'كم السعر'],
  [/\b(open|opening hours|hours|close|closing)\b/gi, 'متى تفتحون'],
  [/\b(doctor|doctors|dentist)\b/gi, 'طبيب'],
  [/\b(where|location|address)\b/gi, 'وين موقعكم'],
  [/\b(thanks|thank you)\b/gi, 'شكرا'],
  [/\b(hello|hi|hey|good morning|good evening)\b/gi, 'السلام عليكم'],
  [/\b(saturday)\b/gi, 'السبت'], [/\b(sunday)\b/gi, 'الأحد'], [/\b(monday)\b/gi, 'الإثنين'],
  [/\b(tuesday)\b/gi, 'الثلاثاء'], [/\b(wednesday)\b/gi, 'الأربعاء'], [/\b(thursday)\b/gi, 'الخميس'],
  [/\b(friday)\b/gi, 'الجمعة'],
  [/\b(january)\b/gi, 'يناير'], [/\b(february)\b/gi, 'فبراير'], [/\b(march)\b/gi, 'مارس'],
  [/\b(april)\b/gi, 'أبريل'], [/\b(may)\b/gi, 'مايو'], [/\b(june)\b/gi, 'يونيو'],
  [/\b(july)\b/gi, 'يوليو'], [/\b(august)\b/gi, 'أغسطس'], [/\b(september)\b/gi, 'سبتمبر'],
  [/\b(october)\b/gi, 'أكتوبر'], [/\b(november)\b/gi, 'نوفمبر'], [/\b(december)\b/gi, 'ديسمبر'],
];

function toArabic(text) {
  let out = String(text == null ? '' : text);
  for (const [re, replacement] of PHRASES) out = out.replace(re, replacement);
  out = out.replace(/\b(a|an|the)\b/gi, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

// Is this message written in English? A single Latin token is not: an email
// address, a name typed in Latin, a code. Two English words are, or one word
// from the little vocabulary a patient actually starts with.
const EN_WORDS = new Set(['hi', 'hello', 'hey', 'book', 'booking', 'appointment', 'appointments', 'yes', 'no', 'ok', 'okay',
  'tomorrow', 'today', 'morning', 'evening', 'price', 'prices', 'cancel', 'change', 'reschedule', 'thanks', 'please', 'help']);

function looksEnglish(text) {
  const raw = String(text == null ? '' : text);
  if (ARABIC.test(raw)) return false;
  // An address or a link is not a sentence: strip them before counting words,
  // or a patient's email would turn the rest of the conversation into English.
  const cleaned = raw.replace(/\S+@\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const words = cleaned.toLowerCase().match(/[a-z]{2,}/g) || [];
  if (!words.length) return false;
  if (words.some((word) => EN_WORDS.has(word))) return true;
  return words.length >= 2;
}

module.exports = { english, lines, toArabic, looksEnglish, ARABIC };
