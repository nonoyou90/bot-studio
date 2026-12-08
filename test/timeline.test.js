'use strict';
// The booking's own record.
//
// Every change an appointment can go through writes a line: creation, the
// confirmation, the move, the message that did or did not arrive, the release,
// the cancellation, both conflict decisions, and the doctor's own hours and
// leave when they break it. The lines are written by the code that makes the
// change, so the last test here reads the source and refuses any write to a
// booking that leaves no line behind.

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const DB = path.join('/tmp', 'bot-studio-timeline-' + process.pid + '-' + Date.now() + '.db');
process.env.DB_PATH = DB;

const { open } = require('../src/db');
const app = require('../server');
const booking = require('../src/lib/booking');
const timeline = require('../src/lib/timeline');
const { nowParts, addDays, weekdayOf } = require('../src/lib/time');

const TZ = 'Asia/Riyadh';
const tomorrow = addDays(nowParts(TZ).date, 1);
const SERIAL = 'BS-660001';
const OWNER_PHONE = '0110000001';

function seed() {
  const db = open(DB);
  db.prepare('DELETE FROM businesses').run();
  const biz = db.prepare(
    `INSERT INTO businesses (name, slug, city, address, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة السجل', 'tl', 'الرياض', 'شارع', ?, ?, 'Asia/Riyadh', 'SAR', ?, 'سارة')`
  ).run(OWNER_PHONE, '966110000001', SERIAL).lastInsertRowid;
  db.prepare("INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, 'أم عبدالله', ?, 'owner')")
    .run(biz, OWNER_PHONE);
  const doc = db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(biz, 'د. نورة').lastInsertRowid;
  const svc = db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(biz, 'تنظيف', 200, 30).lastInsertRowid;
  const hours = db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)');
  for (let weekday = 0; weekday < 7; weekday += 1) hours.run(doc, weekday, '00:00', '23:59');
  return { db, biz, doc, svc };
}

function make(db, ctx, time, extra) {
  const out = booking.createBooking(db, Object.assign({
    businessId: ctx.biz, doctorId: ctx.doc, serviceId: ctx.svc,
    patientName: 'نورة', patientPhone: '966500001111', date: tomorrow, time, source: 'chat',
  }, extra || {}));
  assert.equal(out.ok, true, 'booking at ' + time + ' could not be made: ' + out.error);
  return out.booking;
}

// The patient wrote a minute ago, so the free-text window is open and the
// confirmation really is sent instead of being refused before it starts.
function liveSession(db, ctx, phone) {
  const id = 'cs_' + phone;
  db.prepare("INSERT OR REPLACE INTO chat_sessions (id, business_id, state, customer_name, customer_phone) VALUES (?, ?, '{}', 'نورة', ?)")
    .run(id, ctx.biz, phone);
  db.prepare("INSERT INTO chat_messages (session_id, role, body) VALUES (?, 'user', 'أبغى موعد')").run(id);
}

test('the record starts at creation, whoever made the booking', () => {
  const ctx = seed();
  const viaBot = make(ctx.db, ctx, '09:00');
  const viaDesk = make(ctx.db, ctx, '10:00', { source: 'manual', actorName: 'سالم' });

  const first = booking.eventsFor(ctx.db, ctx.biz, viaBot.id, 5)[0];
  assert.equal(first.kind, 'created');
  assert.match(first.detail, /تنظيف/, 'what was booked');
  assert.match(first.detail, /محادثة واتساب/, 'and where it came from');
  assert.equal(first.actor_kind, 'system', 'the bot is not a person');

  const desk = booking.eventsFor(ctx.db, ctx.biz, viaDesk.id, 5)[0];
  assert.equal(desk.kind, 'created');
  assert.equal(desk.actor, 'سالم', 'a booking typed in at the desk names the person');
  assert.match(desk.detail, /إدخال يدوي/);
});

test('confirming a hold is a line, and it says whether the patient heard', async () => {
  const ctx = seed();
  liveSession(ctx.db, ctx, '966500001111');
  const held = make(ctx.db, ctx, '09:00', { hold: true });
  assert.match(booking.eventsFor(ctx.db, ctx.biz, held.id, 5)[0].detail, /بانتظار تأكيد الاستقبال/);

  const out = await booking.confirmBooking(ctx.db, {
    id: held.id, businessId: ctx.biz, staffName: 'سالم', send: async () => ({ ok: true }),
  });
  assert.equal(out.ok, true);
  const confirmed = booking.eventsFor(ctx.db, ctx.biz, held.id, 5).find((ev) => ev.kind === 'confirmed');
  assert.ok(confirmed, 'the confirmation left a line');
  assert.equal(confirmed.actor, 'سالم');
  assert.match(confirmed.detail, /وصل المريض التأكيد/);

  // A second hold, where the message does not go out: the line still exists and
  // it says the patient was not told, in Arabic, with the provider code after it.
  const quiet = make(ctx.db, ctx, '11:00', { hold: true });
  await booking.confirmBooking(ctx.db, {
    id: quiet.id, businessId: ctx.biz, staffName: 'سالم', send: async () => ({ ok: false, error: 'no_template' }),
  });
  const missed = booking.eventsFor(ctx.db, ctx.biz, quiet.id, 5).find((ev) => ev.kind === 'confirmed');
  assert.match(missed.detail, /ما وصل المريض التأكيد/);
  assert.match(missed.detail, /قالب واتساب معتمد/);
  assert.match(missed.detail, /no_template/, 'the technician still gets the raw code');
});

test('moving an appointment keeps the old time on the record', () => {
  const ctx = seed();
  const made = make(ctx.db, ctx, '09:00');
  const moved = booking.rescheduleBooking(ctx.db, {
    businessId: ctx.biz, bookingId: made.id, doctorId: ctx.doc, date: tomorrow, time: '13:00', by: 'سالم', reason: 'طلب المريض',
  });
  assert.equal(moved.ok, true, moved.error);
  const ev = booking.eventsFor(ctx.db, ctx.biz, made.id, 5).find((x) => x.kind === 'rescheduled');
  assert.ok(ev);
  assert.equal(ev.actor, 'سالم');
  assert.match(ev.detail, /9:00 ص/, 'the old time, said the way the desk says it');
  assert.match(ev.detail, /1:00 م/, 'and the new one');
  assert.match(ev.detail, /طلب المريض/);
});

test('the notice that failed and the notice that arrived are both lines', async () => {
  const ctx = seed();
  const held = make(ctx.db, ctx, '09:00', { hold: true });

  const failed = await booking.sendHoldNotice(ctx.db, {
    bookingId: held.id, by: 'سالم', send: async () => ({ ok: false, error: 'no_template' }),
  });
  assert.equal(failed.ok, false);
  const failLine = booking.eventsFor(ctx.db, ctx.biz, held.id, 5).find((ev) => ev.kind === 'notice_failed');
  assert.ok(failLine);
  assert.match(failLine.detail, /المحاولة 1/);
  assert.match(failLine.detail, /قالب واتساب معتمد/);
  assert.match(failLine.detail, /no_template/);
  assert.match(failLine.detail, /إعادة إرسال يدوية/);

  const sent = await booking.sendHoldNotice(ctx.db, {
    bookingId: held.id, by: 'سالم', send: async () => ({ ok: true }),
  });
  assert.equal(sent.ok, true);
  const okLine = booking.eventsFor(ctx.db, ctx.biz, held.id, 5).find((ev) => ev.kind === 'notice_sent');
  assert.ok(okLine);
  assert.equal(okLine.actor, 'سالم');
});

test('releasing a hold and cancelling a booking each leave a line with the reason', async () => {
  const ctx = seed();
  const held = make(ctx.db, ctx, '09:00', { hold: true });
  const released = await booking.releaseHold(ctx.db, {
    businessId: ctx.biz, bookingId: held.id, reason: 'ما ردّ المريض', by: 'سالم', send: async () => ({ ok: true }),
  });
  assert.equal(released.ok, true, released.error);
  const rel = booking.eventsFor(ctx.db, ctx.biz, held.id, 5).find((ev) => ev.kind === 'released');
  assert.match(rel.detail, /ما ردّ المريض/);
  assert.equal(rel.actor, 'سالم');

  const confirmed = make(ctx.db, ctx, '10:00');
  booking.cancelBooking(ctx.db, confirmed.id, ctx.biz, { by: 'ريم', reason: 'المريضة سافرت' });
  const can = booking.eventsFor(ctx.db, ctx.biz, confirmed.id, 5).find((ev) => ev.kind === 'cancelled');
  assert.match(can.detail, /المريضة سافرت/);
  assert.equal(can.actor, 'ريم');
});

test('both conflict decisions are recorded on the booking', () => {
  const ctx = seed();
  // Two appointments for one doctor at the same time, written with the triggers
  // off, the way a database from before the upgrade can hold them.
  ctx.db.exec('DROP TRIGGER IF EXISTS bookings_no_overlap_ins; DROP TRIGGER IF EXISTS bookings_no_overlap_upd;');
  const ins = ctx.db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed', 'chat')`
  );
  const a = ins.run(ctx.biz, ctx.doc, ctx.svc, 'نورة', '966500001111', tomorrow + ' 09:00', tomorrow + ' 09:30').lastInsertRowid;
  const b = ins.run(ctx.biz, ctx.doc, ctx.svc, 'سارة', '966500002222', tomorrow + ' 09:15', tomorrow + ' 09:45').lastInsertRowid;

  const key = a + ':' + b;
  const ack = booking.ackConflict(ctx.db, { businessId: ctx.biz, pairKey: key, by: 'سالم', note: 'حجز مزدوج لزوجين' });
  assert.equal(ack.ok, true, ack.error);
  const ackLine = booking.eventsFor(ctx.db, ctx.biz, a, 5).find((ev) => ev.kind === 'conflict_acknowledged');
  assert.match(ackLine.detail, /حجز مزدوج لزوجين/);
  assert.equal(ackLine.actor, 'سالم');

  const out = booking.cancelBooking(ctx.db, b, ctx.biz, { by: 'سالم', pairKey: key });
  assert.equal(out.ok, true);
  const resolved = booking.eventsFor(ctx.db, ctx.biz, b, 5).find((ev) => ev.kind === 'conflict_resolved');
  assert.ok(resolved, 'the cancellation that resolved the conflict says so');
  assert.match(resolved.detail, /حُلّ التعارض/);
});

test('a doctor\u2019s new hours or a new day off lands on every booking it broke', () => {
  const ctx = seed();
  const made = make(ctx.db, ctx, '09:00');
  const weekday = weekdayOf(tomorrow);

  // The clinic narrows the doctor's day so the 09:00 no longer fits.
  ctx.db.prepare('DELETE FROM doctor_hours WHERE doctor_id = ? AND weekday = ?').run(ctx.doc, weekday);
  ctx.db.prepare('INSERT INTO doctor_hours (doctor_id, weekday, start_time, end_time) VALUES (?, ?, ?, ?)')
    .run(ctx.doc, weekday, '12:00', '20:00');
  const warned = booking.warnAffectedBookings(ctx.db, ctx.biz, ctx.doc, 'outside_hours', { by: 'سالم' });
  assert.equal(warned.count, 1);
  const hoursLine = booking.eventsFor(ctx.db, ctx.biz, made.id, 5).find((ev) => ev.kind === 'hours_changed');
  assert.ok(hoursLine, 'the hours change reached the booking');
  assert.equal(hoursLine.actor, 'سالم');
  assert.match(hoursLine.detail, /ساعات دوام الطبيب تغيّرت/);
  assert.match(hoursLine.detail, /خارج ساعات العمل/);
  assert.match(hoursLine.detail, /ما تغيّر الحجز نفسه/);

  // Then a day off on top of it.
  ctx.db.prepare('INSERT INTO days_off (business_id, doctor_id, date, reason) VALUES (?, ?, ?, ?)')
    .run(ctx.biz, ctx.doc, tomorrow, 'سفر');
  booking.warnAffectedBookings(ctx.db, ctx.biz, ctx.doc, 'day_off', { by: 'سالم' });
  const leaveLine = booking.eventsFor(ctx.db, ctx.biz, made.id, 5).find((ev) => ev.kind === 'leave_added');
  assert.ok(leaveLine, 'the day off reached the booking');
  assert.match(leaveLine.detail, /يوم إجازة للطبيب/);
});

test('no code writes to a booking without leaving a line', () => {
  const WRITE = /(INSERT\s+(?:OR\s+REPLACE\s+)?INTO\s+bookings\b|UPDATE\s+bookings\b)/i;
  // Columns a machine writes about a mirror or a retry timer are not changes a
  // person made to an appointment, so they need no line of their own.
  const MACHINE = /(calendar_state|email_state|hold_notice_|hold_warned_at)/;
  const SEEDS = new Set(['src/lib/demo.js']);
  const root = process.cwd();
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) return ent.name === 'node_modules' ? [] : walk(full);
    return ent.name.endsWith('.js') ? [full] : [];
  });

  const offenders = [];
  for (const full of walk(path.join(root, 'src'))) {
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (SEEDS.has(rel)) continue;
    const lines = fs.readFileSync(full, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!WRITE.test(line)) return;
      const statement = lines.slice(i, i + 4).join(' ');
      if (MACHINE.test(statement)) return;
      const nearby = lines.slice(Math.max(0, i - 8), i + 45).join('\n');
      if (/logEvent\(/.test(nearby)) return;
      offenders.push(rel + ':' + (i + 1) + ' — ' + line.trim().slice(0, 80));
    });
  }
  assert.deepEqual(offenders, [], 'every write to a booking must leave a line in its record');
});

test('every kind the code writes has an Arabic label, never a code', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'booking.js'), 'utf8');
  const found = new Set();
  let from = 0;
  for (;;) {
    const start = src.indexOf('logEvent(db, {', from);
    if (start === -1) break;
    const end = src.indexOf('});', start);
    const call = src.slice(start, end === -1 ? start + 600 : end);
    // A kind can be a literal or chosen by a ternary, so every quoted name that
    // follows the word kind belongs to this call.
    const at = call.indexOf('kind:');
    if (at !== -1) {
      // Only the kind's own line: a ternary that picks between two kinds wraps
      // onto the next line, and nothing after the comma belongs to the kind.
      const lines = call.slice(at).split('\n');
      let line = lines[0];
      if (/[?:]\s*$/.test(line)) line += ' ' + (lines[1] || '');
      for (const hit of line.matchAll(/'([a-z_]+)'/g)) found.add(hit[1]);
    }
    from = start + 12;
  }
  assert.ok(found.size >= 8, 'the scan found ' + found.size + ' kinds');
  for (const kind of found) {
    assert.ok(timeline.knownKind(kind), 'kind "' + kind + '" would reach the desk as a code');
  }
});

/* ------------------------------ the page -------------------------------- */

function request(port, urlPath, options) {
  const opts = Object.assign({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: {} }, options || {});
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function login(port, serial, phone) {
  const body = 'serial=' + encodeURIComponent(serial) + '&phone=' + encodeURIComponent(phone);
  const res = await request(port, '/inbox/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  const cookie = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  return (urlPath) => request(port, urlPath, { headers: { Cookie: cookie } });
}

test('the record page shows the whole chain, and another clinic gets nothing', async (t) => {
  const ctx = seed();
  const made = make(ctx.db, ctx, '09:00', { hold: true });
  await booking.confirmBooking(ctx.db, { id: made.id, businessId: ctx.biz, staffName: 'سالم', send: async () => ({ ok: true }) });
  booking.rescheduleBooking(ctx.db, {
    businessId: ctx.biz, bookingId: made.id, doctorId: ctx.doc, date: tomorrow, time: '13:00', by: 'ريم', reason: 'طلب المريض',
  });

  // A second clinic, with its own booking, so the page can be asked for one it
  // does not own.
  const other = ctx.db.prepare(
    `INSERT INTO businesses (name, slug, city, phone, whatsapp, timezone, currency, serial, bot_name)
     VALUES ('عيادة ثانية', 'tl2', 'جدة', '0110000002', '966110000002', 'Asia/Riyadh', 'SAR', 'BS-660002', 'سارة')`
  ).run().lastInsertRowid;
  const otherDoc = ctx.db.prepare('INSERT INTO doctors (business_id, name) VALUES (?, ?)').run(other, 'د. سارة').lastInsertRowid;
  const otherSvc = ctx.db.prepare('INSERT INTO services (business_id, name, price, duration_minutes) VALUES (?, ?, ?, ?)')
    .run(other, 'فحص', 100, 30).lastInsertRowid;
  const stranger = ctx.db.prepare(
    `INSERT INTO bookings (business_id, doctor_id, service_id, patient_name, patient_phone, start_at, end_at, status, source)
     VALUES (?, ?, ?, 'مريض آخر', '966500009999', ?, ?, 'confirmed', 'chat')`
  ).run(other, otherDoc, otherSvc, tomorrow + ' 09:00', tomorrow + ' 09:30').lastInsertRowid;

  const server = await listen();
  const port = server.address().port;
  t.after(() => { server.closeAllConnections(); server.close(); });

  const get = await login(port, SERIAL, OWNER_PHONE);
  const page = await get('/bookings/' + made.id);
  assert.equal(page.status, 200);
  assert.match(page.body, /نورة/, 'the patient is on the page');
  assert.match(page.body, /سجل الحجز/, 'the record section is there');
  assert.match(page.body, /تأكيد الحجز/, 'the confirmation is a line');
  assert.match(page.body, /نُقل الموعد/, 'so is the move');
  assert.match(page.body, /سالم/, 'with the name of who did it');
  assert.match(page.body, /طلب المريض/, 'and the reason');
  assert.ok(!/notice_failed|conflict_resolved/.test(page.body), 'no raw kind ever reaches the page');

  const foreign = await get('/bookings/' + stranger);
  assert.equal(foreign.status, 302, 'another clinic\u2019s booking is not shown');
  assert.ok(!/مريض آخر/.test(foreign.body || ''));
});
