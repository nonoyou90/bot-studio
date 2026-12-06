'use strict';
// The demo clinic: one tenant, clearly marked, seeded with realistic Gulf
// Arabic activity so the product can be shown without a single WhatsApp
// message. Everything it writes belongs to the demo business id; nothing here
// reads or writes another clinic's rows.

const crm = require('./crm');
const insights = require('./insights');
const notifications = require('./notifications');
const metrics = require('./metrics');
const { nowParts, addDays } = require('./time');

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
];

// Real conversations, the way patients actually write them.
const CONVERSATIONS = [
  {
    name: 'سعد الحربي', phone: '0551234567', status: 'closed', daysAgo: 2,
    turns: [
      ['user', 'السلام عليكم، أبغى أحجز تنظيف'],
      ['bot', 'وعليكم السلام ورحمة الله، حياك الله في عيادة الابتسامة. أنا سارة، كيف أقدر أساعدك؟'],
      ['user', 'أبغى موعد تنظيف بكرة الصبح'],
      ['bot', 'تنظيف وتلميع مع د. سارة العتيبي (350 ريال).\nأي يوم يناسبك؟ (مثلًا: اليوم، بكرة، أو تاريخ 12/5)'],
      ['user', 'بكرة الصبح'],
      ['bot', 'مواعيد الصباح مع د. سارة العتيبي:\n1) 9:00 ص\n2) 9:45 ص\n3) 10:30 ص\nاختر رقم الموعد أو اكتب الوقت.'],
      ['user', '2'],
      ['bot', 'أراجع معك:\nالخدمة: تنظيف وتلميع\nالدكتور: د. سارة العتيبي\nالموعد: 10:00 ص\nالاسم: سعد\nالجوال: 0551234567\nأحجز لك؟ (نعم / لا)'],
      ['user', 'نعم'],
      ['bot', 'تم الحجز بنجاح ✓\nالخدمة: تنظيف وتلميع\nالسعر: 350 ريال\nننتظرك في عيادة الابتسامة - الرياض'],
    ],
  },
  {
    name: 'نورة العتيبي', phone: '0554443322', status: 'closed', daysAgo: 1,
    turns: [
      ['user', 'كم سعر التبييض؟'],
      ['bot', 'سعر تبييض بالليزر 1,200 ريال، ومدة الجلسة 60 دقيقة.'],
      ['user', 'طيب أبغى أحجز'],
      ['bot', 'مع أي دكتور تبغى تبييض بالليزر؟\n1) د. سارة العتيبي - طبيبة أسنان عام\n2) د. ريم القحطاني - أخصائية علاج عصب'],
      ['user', 'د. ريم'],
      ['bot', 'تمام، مع د. ريم القحطاني. أي يوم يناسبك؟'],
      ['user', 'الخميس'],
      ['bot', 'المواعيد المتاحة الخميس مع د. ريم القحطاني:\n1) 9:00 ص\n2) 10:00 ص\n3) 11:00 ص'],
      ['user', '1'],
      ['bot', 'أراجع معك: الخدمة تبييض بالليزر، الخميس 9:00 ص، باسم نورة، جوال 0554443322. أحجز؟'],
      ['user', 'ايوه'],
      ['bot', 'تم الحجز بنجاح ✓ رقم الحجز محفوظ، وننتظرك.'],
    ],
  },
  {
    name: 'فهد الدوسري', phone: '0567778888', status: 'needs', daysAgo: 0,
    turns: [
      ['user', 'هل تقبلون تأمين بوبا؟'],
      ['bot', 'ما عندي معلومات عن التأمين المسموح في العيادة، وما أبغى أعطيك معلومة غلط.'],
      ['bot', 'أبشر، وصلتني رسالتك وحولتها لفريق الاستقبال، وبيكلمونك في أقرب وقت.'],
    ],
    handoff: { reason: 'سؤال عن التأمين — ما فيه معلومات تأمين مسجلة', question: 'هل تقبلون تأمين بوبا؟' },
  },
  {
    name: 'منى الزهراني', phone: '0541122334', status: 'needs', daysAgo: 0,
    turns: [
      ['user', 'خدمتكم سيئة جدًا، انتظرت ساعة كاملة أمس'],
      ['bot', 'آسفين على هذي التجربة، وملاحظتك وصلت للإدارة.'],
      ['bot', 'أبشر، وصلتني رسالتك وحولتها لفريق الاستقبال، وبيكلمونك في أقرب وقت.'],
    ],
    handoff: { reason: 'شكوى — تحتاج متابعة من الإدارة', question: 'خدمتكم سيئة جدًا، انتظرت ساعة كاملة أمس' },
  },
  {
    name: 'عبدالله الشمري', phone: '0533216547', status: 'closed', daysAgo: 3,
    turns: [
      ['user', 'متى تفتحون؟'],
      ['bot', 'أوقات الدوام:\nالأحد: 9:00 ص - 9:00 م\nالإثنين: 9:00 ص - 9:00 م\nالثلاثاء: 9:00 ص - 9:00 م\nالأربعاء: 9:00 ص - 9:00 م\nالخميس: 9:00 ص - 9:00 م\nالسبت: 10:00 ص - 6:00 م'],
      ['user', 'والجمعة؟'],
      ['bot', 'الجمعة إجازة، ونفتح السبت 10:00 ص.'],
    ],
  },
  {
    name: 'ريم القحطاني', phone: '0509876543', status: 'closed', daysAgo: 2,
    turns: [
      ['user', 'أبغى أأجل موعدي'],
      ['bot', 'أبشر، نأجل لك موعدك. اكتب رقم الجوال اللي محجوز فيه الموعد.'],
      ['user', '0509876543'],
      ['bot', 'موعدك الحالي: حشو تجميلي مع د. سارة العتيبي — 12:00 م. أي يوم يناسبك بداله؟'],
      ['user', 'بكرة'],
      ['bot', 'المواعيد المتاحة مع د. سارة العتيبي:\n1) 9:00 ص\n2) 10:30 ص\n3) 1:30 م'],
      ['user', '3'],
      ['bot', 'تم تأجيل موعدك ✓ الموعد الجديد: 1:30 م.'],
    ],
  },
  {
    name: 'خالد العمري', phone: '0598765432', status: 'closed', daysAgo: 4,
    turns: [
      ['user', 'ما أقدر أجي اليوم، ألغوا موعدي'],
      ['bot', 'أبشر، ألغي لك موعدك. اكتب رقم الجوال اللي محجوز فيه الموعد.'],
      ['user', '0598765432'],
      ['bot', 'تم إلغاء موعدك: كشف وتشخيص — 6:30 م.'],
      ['user', 'شكرا'],
      ['bot', 'العفو، حياك الله في أي وقت.'],
    ],
  },
  {
    name: 'هند السبيعي', phone: '0555667788', status: 'needs', daysAgo: 1,
    turns: [
      ['user', 'وش رايك في مباراة الهلال أمس؟'],
      ['bot', 'ما فهمت عليك تمام. أقدر أساعدك بالحجز، الأسعار، الدوام، أو أحولك للاستقبال.'],
      ['user', 'طيب عندكم تبييض؟'],
      ['bot', 'سعر تبييض بالليزر 1,200 ريال، ومدة الجلسة 60 دقيقة. تبغى تحجز؟'],
    ],
  },
  {
    name: 'ماجد الغامدي', phone: '0501234567', status: 'closed', daysAgo: 5,
    turns: [
      ['user', 'أبغى موعد مع د. خالد'],
      ['bot', 'تمام، مع د. خالد الدوسري. أي خدمة تبغى؟'],
      ['user', 'تقويم شفاف'],
      ['bot', 'تقويم شفاف (استشارة) مع د. خالد الدوسري (مجانًا). أي يوم يناسبك؟'],
      ['user', 'الأحد'],
      ['bot', 'المواعيد المتاحة الأحد:\n1) 10:00 ص\n2) 11:00 ص\n3) 12:00 م'],
      ['user', '1'],
      ['bot', 'تم الحجز بنجاح ✓ الاستشارة بدون رسوم.'],
    ],
  },
  {
    name: 'سارة المطيري', phone: '0553344556', status: 'needs', daysAgo: 0,
    turns: [
      ['user', 'كم سعر الزراعة؟'],
      ['bot', 'ما عندنا زراعة الأسنان في خدمات عيادة الابتسامة، وما أبغى أعطيك سعر غلط.'],
      ['bot', 'لو تبي خدمة غير المذكورة، أقدر أحولك للاستقبال.'],
    ],
    handoff: { reason: 'سؤال عن خدمة غير متوفرة: زراعة الأسنان', question: 'كم سعر الزراعة؟' },
  },
  {
    name: 'تركي العنزي', phone: '0566655443', status: 'needs', daysAgo: 1,
    turns: [
      ['user', 'هل تسوون تقويم للأطفال عمر ٧ سنوات؟'],
      ['bot', 'ما عندي معلومة عن تقويم الأطفال في النظام، وما أبغى أعطيك جواب غلط.'],
      ['bot', 'أبشر، وصلتني رسالتك وحولتها لفريق الاستقبال.'],
    ],
    handoff: { reason: 'سؤال خارج معلومات العيادة — تقويم أطفال', question: 'هل تسوون تقويم للأطفال عمر ٧ سنوات؟' },
  },
  {
    name: 'لمى الحارثي', phone: '0504455667', status: 'closed', daysAgo: 6,
    turns: [
      ['user', 'أبغى موعد كشف بكرة العصر'],
      ['bot', 'كشف وتشخيص مع د. سارة العتيبي (150 ريال). مواعيد العصر:\n1) 3:00 م\n2) 3:30 م\n3) 4:00 م'],
      ['user', '2'],
      ['bot', 'أراجع معك: كشف وتشخيص، بكرة 3:30 م، باسم لمى. أحجز؟'],
      ['user', 'نعم'],
      ['bot', 'تم الحجز بنجاح ✓'],
    ],
  },
];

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
        bot_name, greeting, bot_notes, insurance_info, vertical, is_demo, bot_enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`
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
  for (const doctorId of doctorIds) {
    for (let wd = 0; wd < 7; wd++) {
      if (wd === 5) continue;
      if (wd === 6) docHours.run(doctorId, wd, '10:00', '18:00');
      else docHours.run(doctorId, wd, '09:00', '21:00');
    }
  }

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
      used.add(key);
      const serviceIndex = Math.floor(random() * serviceIds.length);
      const service = SERVICES[serviceIndex];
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

  // Conversations, with the handoff cards the inbox shows.
  CONVERSATIONS.forEach((convo, index) => {
    const created = stamp(addDays(today, -convo.daysAgo), 9 * 60 + index * 37);
    const sessionId = 'cs_demo_' + String(index + 1).padStart(2, '0');
    db.prepare(
      `INSERT INTO chat_sessions (id, business_id, state, customer_name, customer_phone, created_at, updated_at, status)
       VALUES (?, ?, '{}', ?, ?, ?, ?, ?)`
    ).run(sessionId, bizId, convo.name, convo.phone, created, created, convo.status);
    convo.turns.forEach((turn, i) => {
      db.prepare(
        'INSERT INTO chat_messages (session_id, role, body, created_at) VALUES (?, ?, ?, ?)'
      ).run(sessionId, turn[0], turn[1], stamp(addDays(today, -convo.daysAgo), 9 * 60 + index * 37 + i * 2));
    });
    if (convo.handoff) {
      db.prepare(
        `INSERT INTO handoffs (business_id, session_id, question, context, customer_name, customer_phone, reason, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        bizId, sessionId, convo.handoff.question,
        convo.turns.map((t) => `${t[0] === 'user' ? 'العميل' : 'البوت'}: ${t[1]}`).join('\n'),
        convo.name, convo.phone, convo.handoff.reason, 'open', created
      );
      notifications.emit(db, bizId, {
        kind: 'handoff',
        title: 'مريض يحتاج تدخل',
        body: convo.name + ' — ' + convo.handoff.reason,
        entityType: 'session',
        entityId: sessionId,
        href: '/inbox/c/' + sessionId,
        patientName: convo.name,
      }, { dedupeKey: 'demo-handoff:' + sessionId });
    }
  });

  // The questions the clinic keeps missing, so the reports have something real.
  insights.logEvent(db, bizId, 'unmet_service', 'كم سعر الزراعة؟', { detail: 'زراعة' });
  insights.logEvent(db, bizId, 'unmet_insurance', 'هل تقبلون تأمين ميدغلف؟', { detail: 'تأمين' });
  insights.logEvent(db, bizId, 'unknown_doctor', 'أبغى موعد مع د. فهد', { detail: 'فهد' });
  insights.logEvent(db, bizId, 'unsure', 'هل تسوون تقويم للأطفال؟', { detail: 'children' });

  // A few people waiting for a slot to open.
  const waitlist = db.prepare(
    `INSERT INTO waitlist (business_id, patient_name, patient_phone, phone_key, service_id, state, created_at)
     VALUES (?, ?, ?, ?, ?, 'waiting', ?)`
  );
  [['هند السبيعي', '0555667788'], ['تركي العنزي', '0566655443'], ['لمى الحارثي', '0504455667']]
    .forEach((row, i) => waitlist.run(bizId, row[0], row[1], crm.phoneKey(row[1]), serviceIds[1], stamp(addDays(today, -i), 11 * 60)));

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
