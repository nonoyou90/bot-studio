'use strict';
// Importing a clinic's own list, from the CSV Excel gives them.
//
// Nothing here writes until apply() is called, and apply() only ever touches the
// clinic it was given. The plan is what the screen shows before anything is
// written: every row, what it will become, and for a row that will not be added
// the reason in words the clinic can act on.

const crm = require('./crm');
const consent = require('./consent');

// A comma file is what Excel writes, but the same export can come out with
// semicolons or tabs depending on the machine's locale, so the delimiter is
// decided from the header line instead of assumed.
function sniff(text) {
  const firstLine = String(text).split(/\r?\n/)[0] || '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const char of firstLine) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char in counts) counts[char] += 1;
  }
  const best = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  return counts[best] ? best : ',';
}

// A real CSV parser: quotes, doubled quotes, commas and newlines inside quotes,
// a byte order mark, and CRLF. Excel exports all of those.
function parse(text) {
  const clean = String(text || '').replace(/^\ufeff/, '');
  const delim = sniff(clean);
  const rows = [];
  let field = '';
  let row = [];
  let quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i];
    if (quoted) {
      if (char === '"') {
        if (clean[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === delim) { row.push(field); field = ''; continue; }
    if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (char === '\r') continue;
    field += char;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
}

const FIELDS = {
  patients: {
    label: 'المرضى', en: 'patients',
    columns: [
      { key: 'name', label: 'الاسم', en: 'Name', required: true, aliases: ['name', 'patient', 'patient name', 'الاسم', 'اسم المريض', 'اسم'] },
      { key: 'phone', label: 'الجوال', en: 'Mobile', required: true, aliases: ['phone', 'mobile', 'phone number', 'الجوال', 'رقم الجوال', 'الهاتف', 'الموبايل', 'تليفون'] },
      { key: 'birth_date', label: 'تاريخ الميلاد (اختياري)', en: 'Birth date (optional)', aliases: ['birth_date', 'birthdate', 'dob', 'date of birth', 'تاريخ الميلاد', 'الميلاد'] },
      { key: 'notes', label: 'ملاحظات (اختياري)', en: 'Notes (optional)', aliases: ['notes', 'note', 'comment', 'ملاحظات', 'ملاحظة', 'تعليق'] },
      { key: 'consent', label: 'موافق على الرسائل التسويقية (اختياري)', en: 'Marketing consent (optional)', aliases: ['marketing consent', 'consent', 'marketing', 'opt in', 'optin', 'opted in', 'الموافقة على الرسائل التسويقية', 'موافقة تسويقية', 'الموافقة', 'موافقة'] },
    ],
  },
  services: {
    label: 'الخدمات', en: 'services',
    columns: [
      { key: 'name', label: 'الخدمة', en: 'Service', required: true, aliases: ['service', 'service name', 'name', 'الخدمة', 'اسم الخدمة', 'اسم'] },
      { key: 'price', label: 'السعر', en: 'Price', required: true, aliases: ['price', 'amount', 'السعر', 'سعر', 'القيمة'] },
      { key: 'duration_minutes', label: 'المدة بالدقائق (اختياري)', en: 'Duration in minutes (optional)', aliases: ['duration', 'duration_minutes', 'minutes', 'المدة', 'مدة', 'الدقائق', 'الدقايق'] },
    ],
  },
};

function normHeader(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[_\-]+/g, ' ');
}

function mapColumns(kind, headerCells) {
  const spec = FIELDS[kind];
  const found = {};
  const used = new Set();
  headerCells.forEach((cell, index) => {
    const norm = normHeader(cell);
    if (!norm) return;
    for (const column of spec.columns) {
      if (found[column.key] != null) continue;
      const hit = column.aliases.some((alias) => normHeader(alias) === norm);
      if (hit) { found[column.key] = index; used.add(index); }
    }
  });
  return { found, used };
}

// The calling code of the clinic's own country. A number typed in local form is
// converted with it before it is stored, so a reminder dials something that
// works and the same patient cannot exist twice under two forms.
const COUNTRIES = {
  SA: { code: '966', label: 'السعودية', en: 'Saudi Arabia' },
  EG: { code: '20', label: 'مصر', en: 'Egypt' },
  AE: { code: '971', label: 'الإمارات', en: 'United Arab Emirates' },
  KW: { code: '965', label: 'الكويت', en: 'Kuwait' },
  QA: { code: '974', label: 'قطر', en: 'Qatar' },
  BH: { code: '973', label: 'البحرين', en: 'Bahrain' },
  OM: { code: '968', label: 'عمان', en: 'Oman' },
  JO: { code: '962', label: 'الأردن', en: 'Jordan' },
};

// A clinic's old system writes a yes in whatever shape its maker liked. The only
// thing this can return is a yes it can actually read: a blank cell, a typo, a
// question mark and a word nobody recognises are all not a yes, because silence
// is not consent and guessing one on a patient's behalf is worse than asking.
const YES = ['y', 'yes', 'true', '1', 'نعم', 'ايوه', 'ايوة', 'ايه', 'اكيد', 'موافق', 'نعم موافق', 'تم'];

function consentYes(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase()
    .replace(/[أإآ]/g, 'ا').replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[.،,!?؟\s]+$/g, '').replace(/\s+/g, ' ').trim();
  return YES.includes(raw);
}

// What a local number of a known country looks like: length and first digits.
const NATIONAL = { SA: { length: 10, prefix: '05' }, EG: { length: 11, prefix: '01' } };

// Digits only, no plus, no spaces, with the country code in front. A number
// that cannot be a phone is refused rather than guessed.
function normalisePhone(value, country) {
  let digits = String(value || '').replace(/[^\d]/g, '').replace(/^00/, '');
  if (digits.length < 8 || digits.length > 15) return null;
  const key = String(country || '').toUpperCase();
  const cc = COUNTRIES[key] ? COUNTRIES[key].code : '';
  if (cc && !digits.startsWith(cc)) {
    if (digits.startsWith('0')) {
      // A local form that cannot be a number of this country is refused rather
      // than given the wrong country code.
      const rule = NATIONAL[key];
      if (rule && (digits.length !== rule.length || !digits.startsWith(rule.prefix))) return null;
      digits = cc + digits.slice(1);
    } else if (digits.length <= 10) digits = cc + digits;
  }
  return digits;
}

function normaliseDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const dmy = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    return dmy[3] + '-' + month + '-' + day;
  }
  return null;
}

function plan(db, businessId, kind, text, options) {
  const country = (options && options.country) || null;
  const spec = FIELDS[kind];
  if (!spec) return { ok: false, error: 'unknown_kind' };
  const table = parse(text);
  if (!table.length) return { ok: false, error: 'empty' };
  const header = table[0];
  const { found } = mapColumns(kind, header);
  const missing = spec.columns.filter((column) => column.required && found[column.key] == null);
  if (missing.length) {
    return { ok: false, error: 'missing_columns', missing: missing.map((column) => column.label), header };
  }

  const existing = new Set(
    kind === 'patients'
      ? db.prepare('SELECT phone_key FROM customers WHERE business_id = ?').all(businessId).map((row) => row.phone_key)
      : db.prepare('SELECT name FROM services WHERE business_id = ?').all(businessId).map((row) => normHeader(row.name))
  );

  const rows = [];
  const seen = new Set();
  for (let i = 1; i < table.length; i += 1) {
    const cells = table[i];
    const line = i + 1;
    const value = (key) => (found[key] == null ? '' : String(cells[found[key]] == null ? '' : cells[found[key]]).trim());
    const name = value('name');
    const base = { line, name };
    if (!name) { rows.push(Object.assign(base, { status: 'bad', reason: 'الاسم فاضي' })); continue; }

    if (kind === 'patients') {
      const phone = normalisePhone(value('phone'), country);
      if (!phone) { rows.push(Object.assign(base, { status: 'bad', reason: 'رقم الجوال مش صحيح: «' + value('phone') + '»' })); continue; }
      const key = crm.phoneKey(phone);
      const birth = normaliseDate(value('birth_date'));
      // The number is stored in one form and shown in the one the clinic typed:
      // the preview is where they check we read their file right, and a string
      // like 966551112233 is not how anyone at a desk writes a mobile.
      const row = Object.assign(base, {
        phone, raw_phone: value('phone'), phone_key: key, birth_date: birth,
        notes: value('notes') || null, marketing: consentYes(value('consent')),
      });
      if (seen.has(key)) { rows.push(Object.assign(row, { status: 'duplicate', reason: 'الرقم متكرر في نفس الملف' })); continue; }
      seen.add(key);
      if (existing.has(key)) { rows.push(Object.assign(row, { status: 'duplicate', reason: 'الرقم موجود عند العيادة' })); continue; }
      rows.push(Object.assign(row, { status: 'add', reason: null }));
      continue;
    }

    const rawPrice = String(value('price')).replace(/[^\d.]/g, '');
    const price = Number(rawPrice);
    if (!rawPrice || !Number.isFinite(price) || price < 0) {
      rows.push(Object.assign(base, { status: 'bad', reason: 'السعر مش رقم: «' + value('price') + '»' }));
      continue;
    }
    const rawDuration = String(value('duration_minutes')).replace(/[^\d]/g, '');
    const duration = rawDuration ? Math.max(5, Math.min(600, Number(rawDuration))) : 30;
    const row = Object.assign(base, { price, duration_minutes: duration });
    const key = normHeader(name);
    if (seen.has(key)) { rows.push(Object.assign(row, { status: 'duplicate', reason: 'الخدمة متكررة في نفس الملف' })); continue; }
    seen.add(key);
    if (existing.has(key)) { rows.push(Object.assign(row, { status: 'duplicate', reason: 'الخدمة موجودة عند العيادة' })); continue; }
    rows.push(Object.assign(row, { status: 'add', reason: null }));
  }

  const counts = {
    total: rows.length,
    add: rows.filter((row) => row.status === 'add').length,
    duplicate: rows.filter((row) => row.status === 'duplicate').length,
    bad: rows.filter((row) => row.status === 'bad').length,
    // What the file is about to assert: the lines that will be added carrying a
    // marketing yes. Read off the same plan the write uses, so the number on the
    // preview is the number of rows that will carry it.
    marketing: kind === 'patients' ? rows.filter((row) => row.status === 'add' && row.marketing).length : 0,
  };
  return { ok: true, kind, label: spec.label, header, mapped: found, columns: spec.columns, rows, counts };
}

// The only place that writes. It takes the plan the person just looked at, and
// every row is inserted under the clinic that asked for the import.
function apply(db, businessId, kind, planned) {
  const result = { added: 0, skipped: 0, granted: 0, held: 0 };
  if (!planned || !planned.ok) return result;
  const insertPatient = db.prepare(
    `INSERT INTO customers (business_id, name, phone, phone_key, birth_date, notes)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const insertService = db.prepare(
    'INSERT INTO services (business_id, name, price, duration_minutes, active) VALUES (?, ?, ?, ?, 1)'
  );
  for (const row of planned.rows) {
    if (row.status !== 'add') { result.skipped += 1; continue; }
    try {
      if (kind === 'patients') {
        insertPatient.run(businessId, row.name, row.phone, row.phone_key, row.birth_date, row.notes);
        if (row.marketing) {
          // The file the clinic made is the evidence, and the line it came from is
          // where the yes can be pointed at. A patient who withdrew earlier is not
          // overwritten by a stale export: the withdrawal stands and the row is
          // counted so the clinic is told.
          const before = consent.state(db, businessId, row.phone);
          if (before.state === consent.WITHDRAWN) result.held += 1;
          else {
            consent.grant(db, {
              businessId, phone: row.phone, scope: consent.SCOPE.marketing, source: 'import',
              note: 'استيراد: سطر ' + row.line,
            });
            result.granted += 1;
          }
        }
      }
      else insertService.run(businessId, row.name, row.price, row.duration_minutes);
      result.added += 1;
    } catch (err) {
      // A number that arrived twice between the preview and the write is a skip,
      // not a crash.
      result.skipped += 1;
    }
  }
  return result;
}

module.exports = { parse, plan, apply, sniff, normalisePhone, normaliseDate, consentYes, FIELDS, COUNTRIES, mapColumns };
