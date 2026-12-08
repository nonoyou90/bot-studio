'use strict';
// One account per role on the demo clinic, so a visitor (or a reviewer) can be
// each role in turn without touching the database by hand.
//
//   node scripts/demo-logins.js
//
// Passwords come from the environment when set, so the hosted demo can keep
// them out of the repo:
//   DEMO_OWNER_PASSWORD, DEMO_RECEPTION_PASSWORD, DEMO_STAFF_PASSWORD
//
// Idempotent: it finds the person by role and resets their password, and only
// creates a row when that role has nobody yet. Run it as often as you like.

const path = require('path');
const { loadEnv } = require('../src/lib/env');
loadEnv();
const { open } = require('../src/db');
const staff = require('../src/lib/staff');

const DB = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'botstudio.db');
const SERIAL = String(process.env.DEMO_SERIAL || 'BS-100001').trim().toUpperCase();

const ACCOUNTS = [
  {
    role: 'owner',
    name: 'د. ريم العتيبي',
    password: process.env.DEMO_OWNER_PASSWORD || 'DemoOwner2026',
    what: 'the clinic owner: everything in the clinic, including money and the bot',
  },
  {
    role: 'reception',
    name: 'سالم الحربي',
    password: process.env.DEMO_RECEPTION_PASSWORD || 'DemoReception2026',
    what: 'reception: bookings, conversations, patients, waitlist',
  },
  {
    role: 'staff',
    name: 'ريم الشهري',
    password: process.env.DEMO_STAFF_PASSWORD || 'DemoStaff2026',
    what: 'staff: bookings and conversations only',
  },
];

const db = open(DB);
const biz = db.prepare('SELECT * FROM businesses WHERE UPPER(serial) = ?').get(SERIAL);
if (!biz) {
  console.error('No clinic with serial ' + SERIAL + '. Run `npm run seed` first.');
  process.exit(1);
}

const rows = [];
for (const account of ACCOUNTS) {
  // Find the person who already holds this role, so running twice never
  // duplicates a teammate. The name in the table is the real one on the row.
  let row = db.prepare('SELECT * FROM staff_contacts WHERE business_id = ? AND role = ? ORDER BY id LIMIT 1')
    .get(biz.id, account.role);
  if (!row) {
    const id = db.prepare('INSERT INTO staff_contacts (business_id, name, phone, role) VALUES (?, ?, ?, ?)')
      .run(biz.id, account.name, biz.phone, account.role).lastInsertRowid;
    row = db.prepare('SELECT * FROM staff_contacts WHERE id = ?').get(id);
  }
  staff.setPassword(db, biz.id, row.id, account.password);
  rows.push({ role: account.role, name: row.name, password: account.password, what: account.what });
}

const pad = (value, width) => String(value) + ' '.repeat(Math.max(0, width - String(value).length));

console.log('');
console.log('Demo clinic: ' + biz.name + '  ·  serial ' + biz.serial + '  ·  ' + biz.phone);
console.log('');
console.log(pad('ROLE', 12) + pad('NAME', 18) + pad('PASSWORD', 20) + 'WHAT THEY SEE');
console.log('-'.repeat(110));
for (const row of rows) {
  console.log(pad(row.role, 12) + pad(row.name, 18) + pad(row.password, 20) + row.what);
}
console.log('');
console.log('Sign in at /inbox/login with the serial and the password. The platform owner signs in at');
console.log('/admin/login with ADMIN_PASSWORD. The client portal takes the serial plus the clinic phone.');
console.log('After this runs, the clinic phone number is no longer a login key: the password is.');
console.log('');
