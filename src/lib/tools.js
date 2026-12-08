'use strict';
const crm = require('./crm');
// The tool set the model must use instead of guessing. Every answer about a
// price, a slot, a doctor or the clinic comes from here (i.e. from SQLite).
const booking = require('./booking');
const bot = require('./bot');
const insights = require('./insights');
const notifications = require('./notifications');
const { nowParts, parseDate, parseTime, formatDateAr, formatTimeAr, AR_WEEKDAYS } = require('./time');

const TOOL_DEFS = [
  {
    name: 'list_services',
    description: 'List every service the clinic offers with its price and duration. Use this when the customer asks what you offer or asks for prices without naming a service.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_price',
    description: 'Get the exact price and duration of one named service. Never answer a price question without calling this.',
    parameters: {
      type: 'object',
      properties: { service: { type: 'string', description: 'Service name as the customer said it, in Arabic' } },
      required: ['service'],
    },
  },
  {
    name: 'get_availability',
    description: 'List free appointment slots for a date, per doctor. Use before offering any time to the customer.',
    parameters: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'Service name, used to know the appointment length' },
        doctor: { type: 'string', description: 'Doctor name if the customer chose one, otherwise omit' },
        date: { type: 'string', description: 'Date the customer asked for, e.g. "بكرة" or "2026-12-06". Omit for the soonest available day.' },
      },
      required: [],
    },
  },
  {
    name: 'book_slot',
    description: 'Create the appointment. Only call after you have the service, the date, the time, the customer name and the phone number.',
    parameters: {
      type: 'object',
      properties: {
        service: { type: 'string' },
        doctor: { type: 'string', description: 'Doctor name, or omit to use the first available doctor' },
        date: { type: 'string', description: 'YYYY-MM-DD or a word like بكرة' },
        time: { type: 'string', description: '24h time, e.g. 10:00' },
        patient_name: { type: 'string' },
        patient_phone: { type: 'string' },
      },
      required: ['service', 'date', 'time', 'patient_name', 'patient_phone'],
    },
  },
  {
    name: 'get_hours',
    description: 'Weekly opening hours of the clinic, per weekday.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_location',
    description: 'Clinic name, city, address and phone number.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'handoff_to_human',
    description: 'Hand the conversation to a human receptionist and record the request. Use when the customer asks for a person, complains, or needs something you cannot do.',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short reason, in Arabic' },
        question: { type: 'string', description: 'What the customer wants, in their own words if possible' },
      },
      required: ['reason'],
    },
  },
  {
    name: 'cancel_appointment',
    description: 'Cancel the customer next confirmed appointment. Call it only after the customer clearly asks to cancel.',
    parameters: {
      type: 'object',
      properties: { patient_phone: { type: 'string', description: 'The phone number the appointment is booked with' } },
      required: ['patient_phone'],
    },
  },
  {
    name: 'confirm_appointment',
    description: 'Confirm the customer is coming to their next appointment, after a reminder. Call it when the customer replies that they will attend, or asks to confirm.',
    parameters: {
      type: 'object',
      properties: { patient_phone: { type: 'string', description: 'The phone number the appointment is booked with' } },
      required: ['patient_phone'],
    },
  },
  {
    name: 'reschedule_appointment',
    description: 'Move the customer next appointment to another time they asked for. Call get_availability first and only pass a time that came back free.',
    parameters: {
      type: 'object',
      properties: {
        patient_phone: { type: 'string', description: 'The phone number the appointment is booked with' },
        date: { type: 'string', description: 'New date as YYYY-MM-DD' },
        time: { type: 'string', description: 'New start time as HH:MM, 24-hour' },
      },
      required: ['patient_phone', 'date', 'time'],
    },
  },
  {
    name: 'join_waitlist',
    description: 'Put the customer on the waitlist when no available slot suits them. The clinic offers them the first freed slot that matches.',
    parameters: {
      type: 'object',
      properties: {
        service: { type: 'string', description: 'Service they want' },
        preferred_days: { type: 'string', description: 'Days or times they said, in their own words' },
        patient_name: { type: 'string' },
        patient_phone: { type: 'string' },
      },
      required: ['patient_name', 'patient_phone'],
    },
  },
  {
    name: 'not_sure',
    description: 'Call this when you do not have the information to answer. Do not guess. After two of these the conversation is handed to a human automatically.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      required: ['reason'],
    },
  },
];

function servicesOf(db, businessId) {
  return db.prepare('SELECT * FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(businessId);
}

function doctorsOf(db, businessId) {
  return db.prepare('SELECT * FROM doctors WHERE business_id = ? AND active = 1 ORDER BY id').all(businessId);
}

function staffOf(db, businessId) {
  return db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? ORDER BY id').all(businessId);
}

function contactsPayload(db, businessId) {
  return staffOf(db, businessId).map((s) => {
    const phone = String(s.phone || '').replace(/[^\d+]/g, '');
    return { name: s.name, phone, whatsapp: 'https://wa.me/' + phone.replace(/^\+/, '') };
  });
}

function resolveService(db, biz, name) {
  const services = servicesOf(db, biz.id);
  if (!name) return null;
  const direct = services.find((s) => s.name === name);
  if (direct) return direct;
  return bot.findService(services, name) || null;
}

function resolveDoctor(db, biz, name) {
  const doctors = doctorsOf(db, biz.id);
  if (!doctors.length) return null;
  if (!name) return doctors[0];
  return bot.findDoctor(doctors, name) || doctors[0];
}

function resolveDate(text, tz) {
  const today = nowParts(tz).date;
  if (!text) return today;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(text))) return String(text);
  return parseDate(String(text), today) || today;
}

function resolveTime(text) {
  if (!text) return null;
  if (/^\d{1,2}:\d{2}$/.test(String(text))) return String(text).padStart(5, '0');
  return parseTime(String(text));
}

function weeklyHours(db, businessId) {
  const rows = db.prepare(
    `SELECT h.weekday, MIN(h.start_time) AS open, MAX(h.end_time) AS close
       FROM doctor_hours h JOIN doctors d ON d.id = h.doctor_id
      WHERE d.business_id = ? AND d.active = 1
      GROUP BY h.weekday ORDER BY h.weekday`
  ).all(businessId);
  return rows.map((r) => ({ day: AR_WEEKDAYS[r.weekday], open: r.open, close: r.close }));
}

function slotsFor(db, biz, doctorId, date, durationMinutes) {
  // every free slot of the day, morning and evening shifts included
  return booking.getSlots(db, { businessId: biz.id, doctorId, date, durationMinutes });
}

function recordHandoff(db, biz, state, args) {
  const recent = db.prepare(
    'SELECT role, body FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 6'
  ).all(state.sessionId).reverse();
  const contextText = recent.map((m) => `${m.role === 'user' ? 'العميل' : 'البوت'}: ${m.body}`).join('\n');
  const fields = handoffFields(db, biz, state, args);
  db.prepare(
    `INSERT INTO handoffs (business_id, session_id, question, context, customer_name, customer_phone,
        service_name, suggested_times, patient_choice, followup, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    biz.id, state.sessionId, args.question || args.reason || 'طلب موظف',
    contextText, state.customer_name || null, state.customer_phone || null,
    fields.service, fields.suggested, fields.choice, fields.followup,
    String(args.reason || 'طلب التحدث مع موظف').slice(0, 160)
  );
  crm.ensureCustomer(db, biz.id, { name: state.customer_name, phone: state.customer_phone });
  notifications.emit(db, biz.id, {
    kind: 'handoff',
    title: 'مريض يحتاج تدخل',
    titleEn: 'A patient needs a person',
    body: (state.customer_name || state.customer_phone || 'زائر') + ' — ' + String(args.question || args.reason || 'طلب موظف').slice(0, 120),
    bodyEn: (state.customer_name || state.customer_phone || 'A visitor') + ' — ' + String(args.question || args.reason || 'asked for a person').slice(0, 120),
    entityType: 'session',
    entityId: state.sessionId,
    href: '/inbox/c/' + state.sessionId,
    patientName: state.customer_name || state.customer_phone || null,
    serviceName: fields.service || null,
  }, { dedupeKey: 'handoff:' + state.sessionId });
}

// What the handoff card says: the service, the times the bot suggested, what
// the patient picked, and the one line the reception still has to do.
function handoffFields(db, biz, state, args) {
  const input = args || {};
  const services = servicesOf(db, biz.id);
  const b = state.booking || {};
  const wanted = b.serviceId ? services.find((s) => s.id === b.serviceId) : null;
  const suggested = (b.slots || []).slice(0, 4).map((t) => formatTimeAr(t)).join(' · ')
    || String(input.suggested_times || '').trim();
  const choice = b.time
    ? `${formatDateAr(b.date)} — ${formatTimeAr(b.time)}`
    : String(input.patient_choice || '').trim();
  return {
    service: (wanted && wanted.name) || String(input.service || '').trim() || null,
    suggested: suggested || null,
    choice: choice || null,
    followup: String(input.reason || input.question || '').trim().slice(0, 200) || null,
  };
}

function runTool(db, biz, state, name, args) {
  const input = args || {};
  switch (name) {
    case 'list_services': {
      const services = servicesOf(db, biz.id);
      return {
        currency: biz.currency,
        services: services.map((s) => ({ name: s.name, price: s.price, duration_minutes: s.duration_minutes })),
      };
    }
    case 'get_price': {
      const service = resolveService(db, biz, input.service);
      if (!service) {
        insights.logEvent(db, biz.id, 'unmet_service', input.service, { sessionId: state.sessionId });
        return {
          found: false,
          message: 'هذه الخدمة غير مسجلة في العيادة. اعرض قائمة الخدمات المتاحة ولا تخترع سعرًا.',
          available_services: servicesOf(db, biz.id).map((s) => s.name),
        };
      }
      return {
        found: true,
        service: service.name,
        price: service.price,
        currency: biz.currency,
        duration_minutes: service.duration_minutes,
      };
    }
    case 'get_availability': {
      const service = resolveService(db, biz, input.service);
      const duration = service ? service.duration_minutes : 30;
      const date = resolveDate(input.date, biz.timezone);
      const doctors = input.doctor
        ? [resolveDoctor(db, biz, input.doctor)].filter(Boolean)
        : doctorsOf(db, biz.id);
      const out = doctors.map((d) => ({
        doctor: d.name,
        slots: slotsFor(db, biz, d.id, date, duration).map((s) => s.time),
      }));
      const anySlots = out.some((d) => d.slots.length > 0);
      if (!anySlots) {
        insights.logEvent(db, biz.id, 'no_availability', service ? service.name : 'أي خدمة', { detail: date, sessionId: state.sessionId });
      }
      return {
        date,
        date_label: formatDateAr(date),
        service: service ? service.name : null,
        duration_minutes: duration,
        doctors: out,
        any_slots: anySlots,
      };
    }
    case 'book_slot': {
      const service = resolveService(db, biz, input.service);
      if (!service) {
        return { ok: false, error: 'unknown_service', available_services: servicesOf(db, biz.id).map((s) => s.name) };
      }
      const doctor = resolveDoctor(db, biz, input.doctor);
      if (!doctor) return { ok: false, error: 'no_doctor' };
      const date = resolveDate(input.date, biz.timezone);
      const time = resolveTime(input.time);
      if (!time) return { ok: false, error: 'bad_time' };
      const result = booking.createBooking(db, {
        businessId: biz.id,
        doctorId: doctor.id,
        serviceId: service.id,
        patientName: input.patient_name,
        patientPhone: input.patient_phone,
        date,
        time,
        source: 'chat-ai',
        hold: booking.closedNow(db, biz.id),
        idempotencyKey: state && state.msg_id ? 'msg:' + state.msg_id : null,
      });
      // A booking taken while the clinic is shut is a hold, and the patient is
      // told one thing about it: a staff member will confirm it in the morning.
      const held = Boolean(result.ok && result.held);
      if (!result.ok) {
        const alternatives = slotsFor(db, biz, doctor.id, date, service.duration_minutes).slice(0, 8).map((s) => s.time);
        return {
          ok: false,
          error: result.error,
          message: result.error === 'slot_taken' || result.error === 'slot_unavailable'
            ? 'الموعد انحجز. اعتذر للعميل واعرض البدائل.'
            : 'تعذر إتمام الحجز.',
          alternatives,
          date,
          date_label: formatDateAr(date),
          doctor: doctor.name,
        };
      }
      state.customer_name = input.patient_name;
      state.customer_phone = input.patient_phone;
      db.prepare('UPDATE chat_sessions SET customer_name = ?, customer_phone = ? WHERE id = ?')
        .run(input.patient_name, input.patient_phone, state.sessionId);
      return {
        ok: true,
        booking_id: result.booking.id,
        service: service.name,
        price: service.price,
        currency: biz.currency,
        doctor: doctor.name,
        date,
        date_label: formatDateAr(date),
        time: result.booking.start_at.slice(11, 16),
        time_label: formatTimeAr(result.booking.start_at.slice(11, 16)),
        patient_name: input.patient_name,
        status: held ? 'held' : 'confirmed',
        patient_line: held
          ? `تم حفظ طلبك لموعد ${formatTimeAr(result.booking.start_at.slice(11, 16))} يوم ${formatDateAr(date)}، وموظف الاستقبال يثبته لك أول ما يفتح — الموعد محفوظ لك.`
          : null,
        instruction: held
          ? 'الموعد محفوظ وليس مؤكدًا. قل للمريض إن موظف الاستقبال يثبته أول الدوام، ولا تقل إنه مؤكد.'
          : null,
      };
    }
    case 'get_hours':
      return { timezone: biz.timezone, hours: weeklyHours(db, biz.id) };
    case 'get_location':
      return { name: biz.name, city: biz.city, address: biz.address, phone: biz.phone, whatsapp: biz.whatsapp };
    case 'handoff_to_human': {
      recordHandoff(db, biz, state, input);
      state.step = 'idle';
      return {
        ok: true,
        message: 'تم تسجيل الطلب وتحويله لفريق الاستقبال. قل للعميل إن الفريق بيكلمه، واعرض أرقام التواصل.',
        contacts: contactsPayload(db, biz.id),
      };
    }
    case 'cancel_appointment': {
      const phone = String(input.patient_phone || state.customer_phone || '').replace(/[^\d+]/g, '');
      if (!phone) return { ok: false, error: 'no_phone', message: 'اطلب رقم الجوال المحجوز فيه الموعد.' };
      const upcoming = booking.upcomingForPhone(db, biz.id, phone);
      if (!upcoming.length) return { ok: false, error: 'no_booking', message: 'ما فيه موعد مؤكد بهذا الرقم. اعتذر للعميل واعرض عليه يحجز موعد جديد.' };
      const one = upcoming[0];
      const result = booking.cancelBooking(db, one.id, biz.id);
      if (!result.ok) return { ok: false, error: result.error };
      const offers = (result.recovery && result.recovery.offers) || [];
      if (offers.length) {
        require('./waitlist').deliver(db, offers).catch(() => {});
      }
      state.step = 'idle';
      state.booking = {};
      return {
        ok: true,
        cancelled: one.service_name,
        date: one.start_at.slice(0, 10),
        date_label: formatDateAr(one.start_at.slice(0, 10)),
        time_label: formatTimeAr(one.start_at.slice(11, 16)),
        waitlist_offers: offers.length,
        message: 'تم الإلغاء. قل للعميل إن الموعد انلغى، وإنه يقدر يكتب "أبغى موعد" لأي وقت ثاني.',
      };
    }
    case 'confirm_appointment': {
      const phone = String(input.patient_phone || state.customer_phone || '').replace(/[^\d+]/g, '');
      if (!phone) return { ok: false, error: 'no_phone', message: 'اطلب رقم الجوال المحجوز فيه الموعد.' };
      const upcoming = booking.upcomingForPhone(db, biz.id, phone);
      if (!upcoming.length) {
        return { ok: false, error: 'no_booking', message: 'ما فيه موعد بهذا الرقم. اعتذر له واعرض عليه يحجز موعد جديد.' };
      }
      const one = upcoming[0];
      const when = formatDateAr(one.start_at.slice(0, 10)) + ' الساعة ' + formatTimeAr(one.start_at.slice(11, 16));
      if (one.status !== 'confirmed') {
        // A hold is not the clinic's promise yet, so the desk still has to pin it.
        require('./notifications').emit(db, biz.id, {
          kind: 'booking',
          title: 'مريض أكّد موعد معلّق',
          titleEn: 'A patient confirmed a held booking',
          body: (one.patient_name || 'مريض') + ' أكّد الحضور لموعد ' + when + '. الموعد لسه معلّق ويحتاج تثبيت من الاستقبال.',
          bodyEn: (one.patient_name || 'The patient') + ' says they are coming to ' + when + '. The booking is still held and the front desk needs to fix it.',
          entityType: 'booking',
          entityId: one.id,
          href: '/bookings/' + one.id,
          patientName: one.patient_name,
        }, { dedupeKey: 'hold_confirm:' + one.id });
        return {
          ok: true,
          held: true,
          date_label: formatDateAr(one.start_at.slice(0, 10)),
          time_label: formatTimeAr(one.start_at.slice(11, 16)),
          message: 'الموعد محفوظ ومعلّق. قل له إن الاستقبال يثبته أول الدوام، ولا تقل إنه مؤكد.',
        };
      }
      booking.logEvent(db, {
        businessId: biz.id,
        bookingId: one.id,
        kind: 'confirmed',
        actor: state.customer_name || 'المريض من المحادثة',
        actorKind: 'person',
        detail: 'أكّد الحضور من المحادثة',
      });
      state.step = 'idle';
      return {
        ok: true,
        already_confirmed: true,
        date_label: formatDateAr(one.start_at.slice(0, 10)),
        time_label: formatTimeAr(one.start_at.slice(11, 16)),
        service: one.service_name,
        doctor: one.doctor_name,
        message: 'الموعد مؤكد. قل له إننا بانتظاره، وذكّره بالوقت والطبيب.',
      };
    }
    case 'reschedule_appointment': {
      const phone = String(input.patient_phone || state.customer_phone || '').replace(/[^\d+]/g, '');
      if (!phone) return { ok: false, error: 'no_phone', message: 'اطلب رقم الجوال المحجوز فيه الموعد.' };
      const upcoming = booking.upcomingForPhone(db, biz.id, phone);
      if (!upcoming.length) {
        return { ok: false, error: 'no_booking', message: 'ما فيه موعد بهذا الرقم ينقل. اعرض عليه يحجز موعد جديد.' };
      }
      const one = upcoming[0];
      const date = String(input.date || '').trim();
      const time = String(input.time || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
        return { ok: false, error: 'bad_time', message: 'تحقق من التاريخ والوقت قبل ما تنقل الموعد.' };
      }
      const moved = booking.rescheduleBooking(db, {
        businessId: biz.id, bookingId: one.id, date, time, by: state.customer_name || 'المريض من المحادثة',
      });
      if (!moved.ok) {
        const why = moved.error === 'slot_unavailable' || moved.error === 'slot_taken'
          ? 'هذا الوقت ما صار متاح. اعرض عليه وقت ثاني من المتاح.'
          : 'ما قدرنا ننقل الموعد. اعرض عليه التحويل للاستقبال.';
        return { ok: false, error: moved.error, message: why };
      }
      state.step = 'idle';
      state.booking = {};
      return {
        ok: true,
        date_label: formatDateAr(date),
        time_label: formatTimeAr(time),
        service: moved.booking.service_name,
        doctor: moved.booking.doctor_name,
        message: 'اننقل الموعد. قل له التاريخ والوقت الجديد والطبيب، وإن الموعد القديم انلغى.',
      };
    }
    case 'join_waitlist': {
      const waitlist = require('./waitlist');
      const service = resolveService(db, biz, input.service);
      const added = waitlist.addEntry(db, biz.id, {
        name: input.patient_name || state.customer_name,
        phone: input.patient_phone || state.customer_phone,
        serviceId: service ? service.id : null,
        preferredDays: input.preferred_days || '',
        source: 'chat',
      });
      if (!added.ok) return { ok: false, error: added.error };
      if (input.patient_name) {
        state.customer_name = input.patient_name;
        state.customer_phone = input.patient_phone;
      }
      return {
        ok: true,
        message: 'تمت إضافته لقائمة الانتظار. قل له إننا بنعرض عليه أول موعد يفضى يناسبه، ويأكد من نفس المحادثة.',
        service: service ? service.name : null,
      };
    }
    case 'not_sure': {
      state.unsure = (state.unsure || 0) + 1;
      const lastUser = db.prepare(
        "SELECT body FROM chat_messages WHERE session_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1"
      ).get(state.sessionId);
      insights.logEvent(db, biz.id, 'unsure', (lastUser && lastUser.body) || input.reason || '', { sessionId: state.sessionId });
      notifications.emit(db, biz.id, {
        kind: 'unanswered',
        title: 'سؤال ما عرف يجاوبه البوت',
        titleEn: 'A question the bot could not answer',
        body: String((lastUser && lastUser.body) || input.reason || '').slice(0, 140),
        bodyEn: String((lastUser && lastUser.body) || input.reason || '').slice(0, 140),
        entityType: 'session',
        entityId: state.sessionId,
        href: '/inbox/c/' + state.sessionId,
        patientName: state.customer_name || null,
      }, { dedupeKey: 'unanswered:' + state.sessionId + ':' + String((lastUser && lastUser.body) || '').slice(0, 40) });
      return {
        ok: true,
        unsure_count: state.unsure,
        guidance: state.unsure >= 2
          ? 'هذه المرة الثانية. حوّل العميل لموظف الآن باستخدام handoff_to_human.'
          : 'اسأل العميل سؤال توضيحي، أو اعرض عليه التحويل لموظف.',
      };
    }
    default:
      return { error: 'unknown_tool', name };
  }
}

module.exports = { TOOL_DEFS, runTool, contactsPayload, servicesOf, doctorsOf, staffOf, weeklyHours, recordHandoff, handoffFields };
