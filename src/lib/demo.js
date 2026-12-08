'use strict';
// The demo clinic: one tenant, clearly marked, seeded with realistic Gulf
// Arabic activity so the product can be shown without a single WhatsApp
// message. Everything it writes belongs to the demo business id; nothing here
// reads or writes another clinic's rows.

const crm = require('./crm');
const metrics = require('./metrics');
const { nowParts, addDays, toMinutes } = require('./time');
const bot = require('./bot');
const personas = require('./personas');

const SLUG = 'demo-clinic';
const MARK = 'عرض تجريبي';

// A small deterministic generator so the demo looks the same on every reset.
function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SERVICES = [
  ['كشف وتشخيص', 150, 30],
  ['تنظيف وتلميع', 350, 45],
  ['حشو تجميلي', 450, 60],
  ['علاج عصب', 900, 90],
  ['تبييض بالليزر', 1200, 60],
  ['خلع ضرس العقل', 600, 45],
  ['تقويم شفاف (استشارة)', 0, 30],
];

const DOCTORS = [
  ['د. سارة العتيبي', 'طبيبة أسنان عام'],
  ['د. خالد الدوسري', 'أخصائي تقويم'],
  ['د. ريم القحطاني', 'أخصائية علاج عصب'],
];

const CUSTOMERS = [
  ['سعد الحربي', '0551234567'],
  ['نورة العتيبي', '0554443322'],
  ['فهد الدوسري', '0567778888'],
  ['ريم القحطاني', '0509876543'],
  ['عبدالله الشمري', '0533216547'],
  ['منى الزهراني', '0541122334'],
  ['خالد العمري', '0598765432'],
  ['هند السبيعي', '0555667788'],
  ['ماجد الغامدي', '0501234567'],
  ['سارة المطيري', '0553344556'],
  ['تركي العنزي', '0566655443'],
  ['لمى الحارثي', '0504455667'],
  ['سلطان المالكي', '0503334455'],
];

// Real conversations, the way patients actually write them. Only the patient's
// side is written here: the bot's answers are produced at seed time by the same
// engine that answers WhatsApp, against the demo clinic's own rows. So the demo
// can never show behaviour the product no longer has, and a change to the engine
// shows up in the demo the next time it is seeded.
const CONVERSATIONS = [
  {
    name: 'سعد الحربي', phone: '0551234567', daysAgo: 2,
    close: 'تمام، أشوفكم الأحد',
    say: ['السلام عليكم', 'أبغى أحجز تنظيف بكرة الصبح', 'مع د. سارة', '1', 'اسمي سعد', '0551234567', 'نعم', 'شكرا'],
  },
  {
    name: 'نورة العتيبي', phone: '0554443322', daysAgo: 1,
    close: 'طيب كم أدفع عند الوصول؟',
    say: ['كم سعر التبييض؟', 'طيب أبغى أحجز', 'تبييض بالليزر', 'د. ريم', 'بكرة', '1', 'اسمي نورة', '0554443322', 'نعم'],
  },
  {
    name: 'فهد الدوسري', phone: '0567778888', daysAgo: 0,
    close: 'أبغى موعد بكرة الصبح',
    say: ['هل تقبلون تأمين بوبا؟', 'وميدغلف؟', 'شكرا'],
  },
  {
    name: 'منى الزهراني', phone: '0541122334', daysAgo: 0,
    close: 'أبغى أكلم المسؤولة',
    say: ['خدمتكم سيئة جدًا، انتظرت ساعة كاملة أمس'],
  },
  {
    name: 'عبدالله الشمري', phone: '0533216547', daysAgo: 3,
    close: 'أبغى أحجز أول موعد الخميس',
    say: ['متى تفتحون؟', 'والجمعة؟', 'شكرا'],
  },
  {
    name: 'ريم القحطاني', phone: '0509876543', daysAgo: 2,
    close: 'كم سعر تبييض الأسنان؟',
    say: ['أبغى أأجل موعدي', 'بكرة', '1', 'نعم'],
  },
  {
    name: 'خالد العمري', phone: '0598765432', daysAgo: 4,
    close: 'ألغيت موعدي أمس، أبغى أعيد الحجز',
    say: ['ما أقدر أجي، ألغوا موعدي', 'شكرا'],
  },
  {
    name: 'هند السبيعي', phone: '0555667788', daysAgo: 1,
    close: 'طيب عندكم تقويم شفاف؟',
    say: ['وش رايك في مباراة الهلال أمس؟', 'طيب عندكم تبييض؟', 'شكرا'],
  },
  {
    name: 'ماجد الغامدي', phone: '0501234567', daysAgo: 5,
    close: 'أبغى أأكد موعد الأحد',
    say: ['أبغى موعد مع د. خالد', 'تقويم شفاف', 'الأحد', '1', 'اسمي ماجد', '0501234567', 'نعم'],
  },
  {
    name: 'سارة المطيري', phone: '0553344556', daysAgo: 0,
    close: 'وكم ياخذ وقت الزراعة؟',
    say: ['كم سعر الزراعة؟'],
  },
  {
    name: 'تركي العنزي', phone: '0566655443', daysAgo: 1,
    close: 'وين موقعكم بالضبط؟',
    say: ['أبغى موعد مع د. فهد', 'طيب حولوني على الاستقبال'],
  },
  {
    name: 'سلطان المالكي', phone: '0503334455', daysAgo: 2,
    close: 'وكم سعر التقويم للأطفال؟',
    say: ['هل تسوون تقويم للأطفال عمر ٧ سنوات؟'],
  },
  {
    name: 'لمى الحارثي', phone: '0504455667', daysAgo: 1,
    close: 'أبغى موعد بكرة العصر',
    say: ['أبغى أحجز كشف بكرة العصر', 'أبغى أكلم موظف'],
  },
  {
    name: 'ناصر الشهري', phone: '0501112233', daysAgo: 6,
    close: 'أبغى أغير الموعد ليوم ثاني',
    say: ['ابغى احجز تنظيف باكر', 'مع د سارة', '1', 'ناصر', '0501112233', 'ايوه'],
  },
];

// The engine says things that are true right now ("we are closed at the
// moment"). A thread dated days back must not carry them, so those lines are
// dropped from the seeded history; the live chat still gets them.
function withoutLiveState(body) {
  const kept = String(body).split('\n').filter((line) => {
    const t = line.trim();
    return !/^الحين (مقفولين|مفتوحين)/.test(t) && !/^اليوم ما فيه دوام/.test(t);
  });
  return kept.join('\n').trim();
}

// A timestamp in the clinic's own clock, `minutesAgo` minutes before now. The
// seeded threads are dated backwards from this moment, so a thread is never
// stamped in the future and never says "just now".
function stampAgo(timezone, minutesAgo) {
  const when = new Date(Date.now() - Math.round(minutesAgo) * 60000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(when).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}`;
}

function demoBusiness(db) {
  return db.prepare('SELECT * FROM businesses WHERE is_demo = 1 ORDER BY id LIMIT 1').get() || null;
}

function isDemo(biz) {
  return Boolean(biz && Number(biz.is_demo) === 1);
}

function clear(db) {
  const biz = demoBusiness(db);
  if (!biz) return null;
  db.prepare('DELETE FROM businesses WHERE id = ? AND is_demo = 1').run(biz.id);
  return biz.id;
}

function stamp(date, minutes) {
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${date} ${hh}:${mm}`;
}

function seed(db) {
  const now = nowParts('Asia/Riyadh');
  const today = now.date;

  const bizId = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial,
        bot_name, greeting, bot_notes, insurance_info, vertical, is_demo, bot_enabled, reply_length)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'متوسط')`
  ).run(
    'عيادة الابتسامة التخصصية — ' + MARK, SLUG, 'الرياض', 'حي الياسمين، طريق الملك عبدالعزيز',
    '0112223333', '966500000001', 'Asia/Riyadh', 'SAR', 'DEMO-0001', 'سارة',
    'وعليكم السلام ورحمة الله، حياك الله في عيادة الابتسامة. أنا سارة، كيف أقدر أساعدك؟',
    'ما نحجز لأطفال أقل من 6 سنوات بدون موافقة ولي الأمر. المواعيد المتأخرة تتأجل ربع ساعة كحد أقصى.',
    'نتعامل مع بوبا، تكافل الراجحي، وتعاونية. ميدغلف وملاذ ما نتعامل معهم.',
    'clinic'
  ).lastInsertRowid;

  const serviceIds = SERVICES.map((row, i) => db.prepare(
    'INSERT INTO services (business_id, name, price, duration_minutes, sort) VALUES (?, ?, ?, ?, ?)'
  ).run(bizId, row[0], row[1], row[2], i).lastInsertRowid);

  const doctorIds = DOCTORS.map((row) => db.prepare(
    'INSERT INTO doctors (business_id, name, specialty) VALUES (?, ?, ?)'
  ).run(bizId, row[0], row[1]).lastInsertRowid);

  // Sunday to Thursday 9-9, Saturday 10-6, Friday closed.
  const bizHours = db.prepare('INSERT INTO business_hours (business_id, weekday, is_open, start_time, end_time) VALUES (?, ?, ?, ?, ?)');
  for (let wd = 0; wd < 7; wd++) {
    if (wd === 5) bizHours.run(bizId, wd, 0, '09:00', '21:00');
    else if (wd === 6) bizHours.run(bizId, wd, 1, '10:00', '18:00');
    else bizHours.run(bizId, wd, 1, '09:00', '21:00');
  }
  const docHours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  // Real shifts inside the clinic's hours. A doctor is never at the clinic
  // before it opens or after it closes, demo or not.
  const shifts = [
    { doctor: doctorIds[0], weekdays: [0, 1, 2, 3, 4], start: '09:00', end: '19:00' },
    { doctor: doctorIds[0], weekdays: [6], start: '10:00', end: '14:00' },
    { doctor: doctorIds[1], weekdays: [0, 1, 2, 3, 4], start: '10:00', end: '18:00' },
    { doctor: doctorIds[1], weekdays: [6], start: '14:00', end: '18:00' },
  ];
  for (const shift of shifts) {
    for (const wd of shift.weekdays) docHours.run(shift.doctor, wd, shift.start, shift.end);
  }

  // One saved personality, applied, so Personas shows a preset that is doing
  // something rather than an empty card. It carries the demo's own greeting and
  // reply length, so applying it does not quietly change the voice the rest of
  // the demo was seeded with.
  const persona = personas.create(db, bizId, {
    name: 'سارة الودودة',
    bot_name: 'سارة',
    tone: 'ودود',
    dialect: 'خليجي',
    greeting: 'وعليكم السلام ورحمة الله، حياك الله في عيادة الابتسامة. أنا سارة، كيف أقدر أساعدك؟',
    reply_length: 'متوسط',
    use_emoji: true,
    shared: false,
  });
  if (persona) personas.apply(db, bizId, persona.id, 'أ. عبدالعزيز السالم');

  db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)')
    .run(bizId, 'أ. ريم الحربي', '966555000111', 'staff');
  db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)')
    .run(bizId, 'أ. عبدالعزيز السالم', '966555000112', 'owner');
  db.prepare("INSERT INTO channels (business_id, kind, status) VALUES (?, 'whatsapp', 'connected')").run(bizId);
  db.prepare("INSERT INTO subscriptions (business_id, plan_key, status) VALUES (?, 'growth', 'active')").run(bizId);

  for (const [name, phone] of CUSTOMERS) crm.ensureCustomer(db, bizId, { name, phone });

  // Bookings across the last three weeks and the next two.
  const random = rng(20261206);
  const used = new Set();
  // One doctor cannot hold two appointments at once, whatever the service
  // length. The demo clinic obeys the same rule the database enforces.
  const busy = new Map();
  const fits = (doctorId, date, start, end) => {
    const list = busy.get(doctorId + ':' + date) || [];
    return !list.some(([from, to]) => start < to && end > from);
  };
  const take = (doctorId, date, start, end) => {
    const key = doctorId + ':' + date;
    const list = busy.get(key) || [];
    list.push([start, end]);
    busy.set(key, list);
  };

  // Two pinned appointments, so the reschedule and cancel threads work on a
  // real booking the visitor can find in the demo clinic.
  const pin = (patient, phone, daysAhead, time, serviceName, doctorName) => {
    const serviceIndex = SERVICES.findIndex((row) => row[0] === serviceName);
    const doctorIndex = DOCTORS.findIndex((row) => row[0] === doctorName);
    const service = SERVICES[serviceIndex];
    const date = addDays(today, daysAhead);
    const minutes = toMinutes(time);
    used.add(doctorIds[doctorIndex] + ':' + date + ':' + minutes);
    take(doctorIds[doctorIndex], date, minutes, minutes + service[2]);
    db.prepare(
      `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', 'chat')`
    ).run(bizId, doctorIds[doctorIndex], serviceIds[serviceIndex], patient, phone,
      stamp(date, minutes), stamp(date, minutes + service[2]));
  };
  pin('ريم القحطاني', '0509876543', 3, '13:00', 'حشو تجميلي', 'د. سارة العتيبي');
  pin('خالد العمري', '0598765432', 4, '18:30', 'كشف وتشخيص', 'د. سارة العتيبي');
  const pick = (list) => list[Math.floor(random() * list.length)];
  let inserted = 0;
  for (let offset = -21; offset <= 14; offset++) {
    const date = addDays(today, offset);
    const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
    if (weekday === 5) continue;
    const open = weekday === 6 ? 10 * 60 : 9 * 60;
    const close = weekday === 6 ? 18 * 60 : 21 * 60;
    const slots = [];
    for (let m = open; m + 45 <= close; m += 45) slots.push(m);
    const count = offset < 0 ? 3 + Math.floor(random() * 5) : 2 + Math.floor(random() * 4);
    for (let i = 0; i < count; i++) {
      const doctorId = pick(doctorIds);
      const slot = pick(slots);
      const key = doctorId + ':' + date + ':' + slot;
      if (used.has(key)) continue;
      const serviceIndex = Math.floor(random() * serviceIds.length);
      const service = SERVICES[serviceIndex];
      if (!fits(doctorId, date, slot, slot + service[2])) continue;
      used.add(key);
      take(doctorId, date, slot, slot + service[2]);
      const [name, phone] = pick(CUSTOMERS);
      const startAt = stamp(date, slot);
      const endAt = stamp(date, slot + service[2]);
      let status = 'confirmed';
      if (offset < 0) {
        const roll = random();
        status = roll > 0.88 ? (roll > 0.95 ? metrics.NO_SHOW[0] : metrics.CANCELED[0]) : metrics.COMPLETED[0];
      } else if (offset === 0 && slot < now.minutes) {
        status = metrics.COMPLETED[0];
      }
      db.prepare(
        `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(bizId, doctorId, serviceIds[serviceIndex], name, phone, startAt, endAt, status, 'chat');
      inserted++;
    }
  }

  // Conversations: the patient's script goes through the real engine, and the
  // bot's answers are whatever it answers today. Nothing on the bot side is
  // written by hand.
  CONVERSATIONS.forEach((convo, index) => {
    const startAgo = convo.daysAgo * 1440 + 45 + index * 13;
    const sessionId = 'cs_demo_' + String(index + 1).padStart(2, '0');
    db.prepare(
      `INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone, created_at, updated_at, status)
       VALUES (?, ?, '{}', ?, ?, ?, ?, 'closed')`
    ).run(sessionId, bizId, convo.name, convo.phone, stampAgo('Asia/Riyadh', startAgo), stampAgo('Asia/Riyadh', startAgo));
    for (const text of convo.say) bot.handleMessage(db, sessionId, text);

    // The engine stamped these "now"; the thread happened days ago.
    let clock = startAgo;
    const rows = db.prepare('SELECT id, role, body FROM chat_messages WHERE session_id = ? ORDER BY id').all(sessionId);
    for (const row of rows) {
      const body = row.role === 'bot' ? withoutLiveState(row.body) : row.body;
      if (!body) {
        db.prepare('DELETE FROM chat_messages WHERE id = ?').run(row.id);
        continue;
      }
      if (body !== row.body) db.prepare('UPDATE chat_messages SET body = ? WHERE id = ?').run(body, row.id);
      db.prepare('UPDATE chat_messages SET created_at = ? WHERE id = ?').run(stampAgo('Asia/Riyadh', clock), row.id);
      clock -= row.role === 'user' ? 1 : 2;
    }
    // The patient gets the last word, the way a real thread usually ends: one
    // more question or confirmation after the bot's answer. This is the patient's
    // side, which is the side written by hand here; the bot's side never is.
    if (convo.close) {
      clock -= 1;
      db.prepare("INSERT INTO chat_messages (session_id, role, body, status, created_at) VALUES (?, 'user', ?, 'local', ?)")
        .run(sessionId, convo.close, stampAgo('Asia/Riyadh', clock));
    }
    const last = stampAgo('Asia/Riyadh', clock);
    db.prepare('UPDATE handoffs SET created_at = ? WHERE session_id = ?').run(last, sessionId);
    const handed = db.prepare('SELECT id FROM handoffs WHERE session_id = ?').get(sessionId);
    // The name on the profile, not the first name the bot wrote down.
    db.prepare('UPDATE chat_sessions SET status = ?, updated_at = ?, customer_name = ?, customer_phone = ? WHERE id = ?')
      .run(handed ? 'needs' : 'closed', last, convo.name, convo.phone, sessionId);
  });

  // A few people waiting for a slot to open.
  const waitlist = db.prepare(
    `INSERT INTO waitlist (business_id, patient_name, patient_phone, phone_key, service_id, state, created_at)
     VALUES (?, ?, ?, ?, ?, 'waiting', ?)`
  );
  [['هند السبيعي', '0555667788'], ['تركي العنزي', '0566655443'], ['لمى الحارثي', '0504455667']]
    .forEach((row, i) => waitlist.run(bizId, row[0], row[1], crm.phoneKey(row[1]), serviceIds[1], stamp(addDays(today, -i), 11 * 60)));

  // One campaign that already went out, so the Campaigns screen is a module that
  // works and has nothing new to send, not four zeros. Three patients in the
  // segment: two got the message, one of them answered, and one had asked to be
  // left alone. Every number on the screen is read from these rows.
  const TAG = 'تذكير تنظيف';
  const sentAt = stampAgo('Asia/Riyadh', 60 * 24 * 3 + 5);
  const campaignId = db.prepare(
    `INSERT INTO campaigns (business_id, name, message, segment, status, created_by, created_at, sent_at)
     VALUES (?, ?, ?, ?, 'sent', 'أ. عبدالعزيز السالم', ?, ?)`
  ).run(
    bizId,
    'تذكير بتنظيف الأسنان',
    'هلا {{name}}، عندنا مواعيد فاضية هذا الأسبوع في {{clinic}}. تحب نحجز لك؟',
    JSON.stringify({ tag: TAG, noVisitDays: null, serviceId: null, noShow: false }),
    stampAgo('Asia/Riyadh', 60 * 24 * 3 + 4),
    sentAt
  ).lastInsertRowid;
  db.prepare('UPDATE customers SET tags = ? WHERE business_id = ? AND phone IN (?, ?, ?)')
    .run(TAG, bizId, '0551234567', '0501234567', '0567778888');
  db.prepare("INSERT INTO opt_outs (business_id, phone, reason, created_at) VALUES (?, ?, 'طلب إلغاء من واتساب', ?)")
    .run(bizId, '0567778888', stampAgo('Asia/Riyadh', 60 * 24 * 4));
  const target = db.prepare(
    `INSERT INTO campaign_targets (campaign_id, business_id, phone, phone_key, name, status, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // سعد wrote two days ago, after the campaign went out: he is the answered one.
  target.run(campaignId, bizId, '0551234567', crm.phoneKey('0551234567'), 'سعد الحربي', 'sent', null, sentAt);
  // ماجد last wrote five days ago, before it: he has not answered.
  target.run(campaignId, bizId, '0501234567', crm.phoneKey('0501234567'), 'ماجد الغامدي', 'sent', null, sentAt);
  // فهد asked to be left alone, so he was skipped, not failed.
  target.run(campaignId, bizId, '0567778888', crm.phoneKey('0567778888'), 'فهد الدوسري', 'skipped', 'opted_out', sentAt);

  return {
    businessId: bizId,
    services: serviceIds.length,
    doctors: doctorIds.length,
    bookings: inserted,
    conversations: CONVERSATIONS.length,
  };
}

// Always the tenant row: callers read its name, timezone and currency.
function ensure(db) {
  const existing = demoBusiness(db);
  if (existing) return existing;
  seed(db);
  return demoBusiness(db);
}

function reset(db) {
  clear(db);
  return seed(db);
}

module.exports = { SLUG, MARK, ensure, seed, clear, reset, demoBusiness, isDemo };
