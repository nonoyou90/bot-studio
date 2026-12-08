'use strict';
// The numbers board: the five things a clinic owner asks about, counted from
// the bookings table and nothing else. Every figure here has a note in NOTES
// that says exactly what it counts and what it leaves out, and the screen shows
// that note under the number. The tests count the same rows by hand, so a
// definition that drifts fails a test instead of quietly changing a report.

const metrics = require('./metrics');
const { weekdayOf } = require('./time');

// A booking that happened: it was confirmed and it either took place or the
// patient did not turn up. A cancelled booking is not one of these, and a hold
// that was never confirmed is not either.
const COUNTED = ['confirmed', 'completed', 'done', 'attended', 'no_show', 'noshow'];

const DAY_LABEL = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const NOTES = {
  bookings: 'كل حجز موعده في الفترة، إلا الملغاة والمعلّقة اللي ما اتأكدتش. الحجز اللي ما حضرش بيتحسب هنا كمان.',
  noShow: 'اللي اتعلّم «لم يحضر» وموعده في الفترة. النسبة من عدد الحجوزات فوق، مش من كل الحجوزات.',
  canceled: 'الحجوزات اللي اتلغت وموعدها كان في الفترة. النسبة من (الحجوزات + الملغاة)، عشان الإلغاء ما يقللش نفسه.',
  newPatients: 'مريض جديد = أول موعد ليه عند العيادة، وموعده في الفترة. اللي له موعد أقدم من كده ما بيتحسبش جديد، واللي أول موعد ليه اتلغى ما بيتحسبش كمان.',
  hours: 'عدد الحجوزات حسب ساعة بداية الموعد، بتوقيت العيادة.',
  weekdays: 'عدد الحجوزات حسب يوم الموعد، بتوقيت العيادة.',
  services: 'مرتبة بعدد الحجوزات. الإيراد = سعر الخدمة × الحجوزات اللي تمت (مؤكدة أو مكتملة)، بدون الملغاة واللي ما حضروش.',
  doctors: 'لكل طبيب: عدد حجوزاته، نسبة عدم الحضور، ومتوسط المدة بين وقت الحجز ووقت الموعد بالأيام.',
};

function round(value, places) {
  const factor = Math.pow(10, places == null ? 0 : places);
  return Math.round(value * factor) / factor;
}

function rate(part, whole) {
  if (!whole) return 0;
  return round((part / whole) * 100);
}

// minutes between a booking being made and the visit starting. A walk-in made
// after the slot began counts as zero, not as a negative wait.
function leadMinutes(row) {
  const made = Date.parse(String(row.created_at || '').replace(' ', 'T') + 'Z');
  const start = Date.parse(String(row.start_at || '').replace(' ', 'T') + 'Z');
  if (!Number.isFinite(made) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.round((start - made) / 60000));
}

function board(db, businessId, from, to, timezone) {
  const tz = timezone || 'Asia/Riyadh';
  const rows = db.prepare(
    `SELECT b.*, s.name AS service_name, s.price AS price, d.name AS doctor_name
       FROM bookings b
       LEFT JOIN services s ON s.id = b.service_id
       LEFT JOIN doctors d ON d.id = b.doctor_id
      WHERE b.business_id = ? AND substr(b.start_at, 1, 10) >= ? AND substr(b.start_at, 1, 10) <= ?
      ORDER BY b.start_at`
  ).all(businessId, from, to);

  const counted = rows.filter((row) => COUNTED.includes(row.status));
  const canceled = rows.filter((row) => metrics.isCanceled(row.status));
  const noShows = counted.filter((row) => metrics.isNoShow(row.status));

  // A patient is new when the booking counted here is the earliest visit this
  // clinic has ever had from that number. Counting inside the counted bookings
  // keeps the figure honest: it can never be larger than the number of bookings
  // above it, and a patient whose first visit was a cancellation or a hold is
  // not "new" on the strength of a visit that never happened.
  const earliest = new Map();
  for (const row of db.prepare(
    'SELECT id, patient_phone, start_at FROM bookings WHERE business_id = ? ORDER BY start_at, id'
  ).all(businessId)) {
    const key = String(row.patient_phone || '');
    if (!key || earliest.has(key)) continue;
    earliest.set(key, row.id);
  }
  const newPatients = counted.filter((row) => earliest.get(String(row.patient_phone || '')) === row.id).length;

  const hours = new Array(24).fill(0);
  const weekdays = DAY_LABEL.map((label, index) => ({ key: index, label, count: 0 }));
  for (const row of counted) {
    const time = String(row.start_at || '').slice(11, 13);
    const hour = Number(time);
    if (Number.isFinite(hour) && hour >= 0 && hour < 24) hours[hour] += 1;
    const day = String(row.start_at || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      const bucket = weekdays[weekdayOf(day)];
      if (bucket) bucket.count += 1;
    }
  }

  const byService = new Map();
  for (const row of counted) {
    const name = row.service_name || 'بدون خدمة';
    if (!byService.has(name)) byService.set(name, { name, count: 0, revenue: 0 });
    const item = byService.get(name);
    item.count += 1;
    // Money only for the visits that happened: a no-show is not revenue.
    if (!metrics.isNoShow(row.status) && Number.isFinite(Number(row.price))) item.revenue += Number(row.price);
  }
  const services = [...byService.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const byDoctor = new Map();
  for (const row of counted) {
    const name = row.doctor_name || 'بدون طبيب';
    if (!byDoctor.has(name)) byDoctor.set(name, { name, bookings: 0, noShows: 0, leadSum: 0, leadCount: 0 });
    const item = byDoctor.get(name);
    item.bookings += 1;
    if (metrics.isNoShow(row.status)) item.noShows += 1;
    const lead = leadMinutes(row);
    if (lead != null) {
      item.leadSum += lead;
      item.leadCount += 1;
    }
  }
  const doctors = [...byDoctor.values()]
    .map((item) => ({
      name: item.name,
      bookings: item.bookings,
      noShows: item.noShows,
      noShowRate: rate(item.noShows, item.bookings),
      avgLeadDays: item.leadCount ? round(item.leadSum / item.leadCount / 1440, 1) : null,
    }))
    .sort((a, b) => b.bookings - a.bookings || a.name.localeCompare(b.name));

  return {
    from,
    to,
    kpi: {
      bookings: counted.length,
      noShow: noShows.length,
      noShowRate: rate(noShows.length, counted.length),
      canceled: canceled.length,
      cancelRate: rate(canceled.length, counted.length + canceled.length),
      newPatients,
    },
    hours,
    weekdays,
    services,
    doctors,
    notes: NOTES,
  };
}

module.exports = { board, NOTES, COUNTED, leadMinutes, DAY_LABEL, rate, round };
