'use strict';
// The public API: what another program can do with a clinic's own data.
//
// One key, one clinic. Everything below is scoped to the key's own business_id,
// and a key that is revoked stops working on the next call. The endpoints are
// the ones a clinic's other tools actually ask for: what it offers, who works
// there, what is booked, and taking a booking.

const express = require('express');
const { getDb } = require('../store');
const keys = require('../lib/apikeys');
const booking = require('../lib/booking');
const { nowParts, addDays } = require('../lib/time');

const router = express.Router();

function auth(req, res, next) {
  const db = getDb();
  const who = keys.verify(db, keys.bearer(req));
  if (!who) {
    res.set('WWW-Authenticate', 'Bearer');
    return res.status(401).json({ error: 'unauthorized', message: 'مفتاح غير صالح أو ملغي.' });
  }
  req.api = who;
  next();
}

router.use(auth);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^\d{1,2}:\d{2}$/;

router.get('/ping', (req, res) => {
  const today = nowParts(req.api.timezone).date;
  res.json({ ok: true, clinic: req.api.businessName, today, timezone: req.api.timezone, currency: req.api.currency });
});

router.get('/services', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT id, name, price, duration_minutes FROM services WHERE business_id = ? AND active = 1 ORDER BY sort, id').all(req.api.businessId);
  res.json({ clinic: req.api.businessName, currency: req.api.currency, services: rows });
});

router.get('/doctors', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT id, name, specialty FROM doctors WHERE business_id = ? AND active = 1 ORDER BY name').all(req.api.businessId);
  res.json({ clinic: req.api.businessName, doctors: rows });
});

router.get('/bookings', (req, res) => {
  const db = getDb();
  const today = nowParts(req.api.timezone).date;
  const from = DAY.test(String(req.query.from || '')) ? String(req.query.from) : today;
  const to = DAY.test(String(req.query.to || '')) ? String(req.query.to) : addDays(from, 30);
  const rows = db.prepare(
    `SELECT k.id, k.start_at, k.end_at, k.status, k.source, k.patient_name, k.patient_phone,
            s.name AS service, d.name AS doctor, s.price
       FROM bookings k JOIN services s ON s.id = k.service_id JOIN doctors d ON d.id = k.doctor_id
      WHERE k.business_id = ? AND date(k.start_at) BETWEEN date(?) AND date(?)
      ORDER BY k.start_at LIMIT 500`
  ).all(req.api.businessId, from, to);
  res.json({ clinic: req.api.businessName, from, to, count: rows.length, bookings: rows });
});

router.post('/bookings', (req, res) => {
  const db = getDb();
  const body = req.body || {};
  const doctorId = Number(body.doctor_id);
  const serviceId = Number(body.service_id);
  if (!doctorId || !serviceId) return res.status(400).json({ error: 'missing_fields', message: 'doctor_id و service_id مطلوبين.' });
  if (!DAY.test(String(body.date || ''))) return res.status(400).json({ error: 'bad_date', message: 'التاريخ بصيغة YYYY-MM-DD.' });
  if (!HHMM.test(String(body.time || ''))) return res.status(400).json({ error: 'bad_time', message: 'الوقت بصيغة HH:MM.' });
  if (!String(body.patient_name || '').trim() || !String(body.patient_phone || '').trim()) {
    return res.status(400).json({ error: 'missing_patient', message: 'اسم المريض وجواله مطلوبين.' });
  }
  // The doctor and the service have to belong to this key's clinic, whatever ids
  // were sent: an id from another clinic is a 404, not a booking.
  const owns = (table, id) => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND business_id = ?`).get(id, req.api.businessId));
  if (!owns('doctors', doctorId)) return res.status(404).json({ error: 'no_doctor' });
  if (!owns('services', serviceId)) return res.status(404).json({ error: 'no_service' });

  const out = booking.createBooking(db, {
    businessId: req.api.businessId,
    doctorId, serviceId,
    patientName: String(body.patient_name).trim(),
    patientPhone: String(body.patient_phone).trim(),
    patientEmail: body.patient_email || null,
    date: String(body.date), time: String(body.time),
    source: 'api',
    notes: body.notes || null,
  });
  if (!out.ok) {
    const status = out.error === 'slot_unavailable' || out.error === 'slot_taken' ? 409 : 400;
    return res.status(status).json({ error: out.error });
  }
  res.status(201).json({ ok: true, booking: out.booking });
});

module.exports = router;
