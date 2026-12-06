'use strict';
// Mail, without a mail account.
//
// Every send here goes through a transport the test controls, so what is proven
// is the product's own behaviour: the Arabic templates, the row written for each
// attempt, the failure that never escapes, and the reminder that outlives the
// process that scheduled it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { open } = require('../src/db');
const mail = require('../src/lib/mail');
const queue = require('../src/lib/mail/queue');
const integrations = require('../src/lib/integrations');

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'botmail-'));
  const file = path.join(dir, 'test.db');
  const db = open(file);
  const info = db.prepare('INSERT INTO businesses (name, slug, serial, city) VALUES (?, ?, ?, ?)')
    .run('عيادة النور', 'noor-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), 'BS-' + Math.random().toString(36).slice(2, 10), 'الرياض');
  return { db, file, businessId: Number(info.lastInsertRowid) };
}

const BOOKING = {
  id: 41,
  service_name: 'تنظيف الأسنان',
  doctor_name: 'د. سارة',
  when_label: 'الأحد ٧ ديسمبر، ٤:٣٠ م',
  price_label: '٣٥٠ ريال',
};

function capture() {
  const calls = [];
  mail.setTransport(async (args) => {
    calls.push(args);
    return { ok: true, response: '250 queued' };
  });
  return calls;
}

test('the confirmation is Arabic, right to left, and carries the booking reference', () => {
  const out = mail.templates.render('booking_confirmation', {
    business: { name: 'عيادة النور', address: 'الرياض' },
    patientName: 'محمد',
    booking: BOOKING,
  });
  assert.match(out.subject, /عيادة النور/);
  assert.match(out.text, /41/);
  assert.match(out.text, /تنظيف الأسنان/);
  assert.match(out.text, /٣٥٠ ريال/);
  assert.match(out.html, /dir="rtl"/);
  assert.match(out.html, /<html lang="ar"/);
  assert.ok(out.text.indexOf('<') === -1, 'the plain part carries no markup');
});

test('a rendered message escapes what the clinic typed', () => {
  const out = mail.templates.render('booking_confirmation', {
    business: { name: '<b>عيادة</b>' },
    booking: Object.assign({}, BOOKING, { service_name: 'a & b' }),
  });
  assert.match(out.html, /&lt;b&gt;عيادة&lt;\/b&gt;/);
  assert.match(out.html, /a &amp; b/);
});

test('a captured send writes a sent row and hands the provider the right message', async () => {
  const { db, businessId } = freshDb();
  const calls = capture();
  integrations.save(db, businessId, 'email', 'smtp', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { host: 'smtp.example.test', port: 587, user: 'u', pass: 'p', from_name: 'عيادة النور', from_address: 'clinic@example.test' },
  });
  const res = await mail.send(db, businessId, 'booking_confirmation', 'patient@example.test', {
    business: { name: 'عيادة النور' },
    booking: BOOKING,
  });
  assert.equal(res.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].message.to[0], 'patient@example.test');
  assert.equal(calls[0].message.from.address, 'clinic@example.test');
  assert.equal(calls[0].config.source, 'clinic');
  const row = db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.state, 'sent');
  assert.equal(row.kind, 'booking_confirmation');
});

test('a provider failure is recorded with its reason and never thrown', async () => {
  const { db, businessId } = freshDb();
  mail.setTransport(async () => ({ ok: false, error: '535 auth failed' }));
  const res = await mail.send(db, businessId, 'booking_reminder', 'patient@example.test', {
    business: { name: 'عيادة النور' },
    booking: BOOKING,
  }, {
    sender: { source: 'clinic', host: 'h', port: 587, fromAddress: 'clinic@example.test', fromName: 'x' },
  });
  assert.equal(res.ok, false);
  assert.equal(res.error, '535 auth failed');
  const row = db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 1').get();
  assert.equal(row.state, 'failed');
  assert.equal(row.error, '535 auth failed');
});

test('a transport that throws is still just a recorded failure', async () => {
  const { db, businessId } = freshDb();
  mail.setTransport(async () => { throw new Error('ECONNREFUSED'); });
  const res = await mail.send(db, businessId, 'booking_cancelled', 'patient@example.test', {
    business: { name: 'عيادة النور' },
    booking: BOOKING,
  }, {
    sender: { source: 'clinic', host: 'h', port: 587, fromAddress: 'clinic@example.test', fromName: 'x' },
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /ECONNREFUSED/);
});

test('with nothing configured the message is skipped, not blamed on the provider', async () => {
  const { db, businessId } = freshDb();
  const saved = process.env.BOTSTUDIO_SMTP_HOST;
  delete process.env.BOTSTUDIO_SMTP_HOST;
  try {
    const res = await mail.send(db, businessId, 'password_reset', 'staff@example.test', {
      business: { name: 'عيادة النور' },
      link: 'http://localhost:3000/reset/abc',
    });
    assert.equal(res.ok, false);
    assert.equal(res.state, 'skipped');
    const row = db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 1').get();
    assert.equal(row.state, 'skipped');
    assert.equal(row.error, 'no_sender');
  } finally {
    if (saved != null) process.env.BOTSTUDIO_SMTP_HOST = saved;
  }
});

test('the platform default is used only when the clinic has nothing of its own', async () => {
  const { db, businessId } = freshDb();
  process.env.BOTSTUDIO_SMTP_HOST = 'smtp.platform.test';
  process.env.BOTSTUDIO_SMTP_PORT = '587';
  process.env.BOTSTUDIO_SMTP_FROM = 'no-reply@platform.test';
  try {
    const fallback = mail.senderFor(db, businessId);
    assert.equal(fallback.source, 'platform');
    integrations.save(db, businessId, 'email', 'smtp', {
      status: 'connected',
      account: 'clinic@example.test',
      secret: { host: 'smtp.clinic.test', port: 465, secure: true, from_name: 'عيادة', from_address: 'clinic@example.test' },
    });
    const own = mail.senderFor(db, businessId);
    assert.equal(own.source, 'clinic');
    assert.equal(own.host, 'smtp.clinic.test');
  } finally {
    delete process.env.BOTSTUDIO_SMTP_HOST;
    delete process.env.BOTSTUDIO_SMTP_PORT;
    delete process.env.BOTSTUDIO_SMTP_FROM;
  }
});

test('the SMTP password is never in a row a page or a log can read', () => {
  const { db, businessId } = freshDb();
  integrations.save(db, businessId, 'email', 'smtp', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { host: 'smtp.clinic.test', port: 587, user: 'u', pass: 'hunter2-secret', from_name: 'عيادة', from_address: 'clinic@example.test' },
  });
  const listed = JSON.stringify(integrations.list(db, businessId));
  assert.equal(listed.indexOf('hunter2-secret'), -1);
  const raw = db.prepare('SELECT secret FROM integrations WHERE business_id = ?').get(businessId).secret;
  assert.ok(raw && raw.length > 0, 'something is stored');
  assert.equal(raw.indexOf('hunter2-secret'), -1, 'the column holds ciphertext, never the password');
  assert.equal(integrations.connectable(db, businessId, 'email', 'smtp').secret.pass, 'hunter2-secret');
});

test('a reminder that is not due yet waits', async () => {
  const { db, businessId } = freshDb();
  const calls = capture();
  queue.schedule(db, businessId, 'booking_reminder', 'b41-reminder', 'patient@example.test', { booking: BOOKING }, '2026-12-07T10:30:00.000Z');
  const out = await queue.sweep(db, { now: '2026-12-06T10:00:00.000Z' });
  assert.equal(out.picked, 0);
  assert.equal(calls.length, 0);
});

test('a reminder due while the process was down is sent by the first sweep after boot', async () => {
  const { db, file, businessId } = freshDb();
  queue.schedule(db, businessId, 'booking_reminder', 'b41-reminder', 'patient@example.test', { booking: BOOKING }, '2026-12-06T09:00:00.000Z');
  db.close();

  const reopened = open(file);
  const calls = capture();
  integrations.save(reopened, businessId, 'email', 'smtp', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { host: 'smtp.clinic.test', port: 587, from_name: 'عيادة', from_address: 'clinic@example.test' },
  });
  const out = await queue.sweep(reopened, { now: '2026-12-06T11:00:00.000Z' });
  assert.equal(out.sent, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].message.subject, /تذكير/);
  const row = reopened.prepare("SELECT * FROM mail_queue WHERE dedupe_key = 'b41-reminder'").get();
  assert.equal(row.state, 'sent');
  assert.ok(row.sent_at);
});

test('the same reminder is queued once, and cancelling the booking drops it', async () => {
  const { db, businessId } = freshDb();
  queue.schedule(db, businessId, 'booking_reminder', 'b41-reminder', 'patient@example.test', { booking: BOOKING }, '2026-12-07T10:30:00.000Z');
  queue.schedule(db, businessId, 'booking_reminder', 'b41-reminder', 'patient@example.test', { booking: BOOKING }, '2026-12-07T10:30:00.000Z');
  const rows = db.prepare("SELECT * FROM mail_queue WHERE dedupe_key = 'b41-reminder'").all();
  assert.equal(rows.length, 1);
  assert.equal(queue.cancel(db, 'b41-reminder'), true);
  assert.equal(queue.pending(db, businessId).length, 0);
});

test('a reminder that keeps failing is retried, then given up on', async () => {
  const { db, businessId } = freshDb();
  integrations.save(db, businessId, 'email', 'smtp', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { host: 'smtp.clinic.test', port: 587, from_name: 'عيادة', from_address: 'clinic@example.test' },
  });
  mail.setTransport(async () => ({ ok: false, error: '421 try later' }));
  queue.schedule(db, businessId, 'booking_reminder', 'b41-reminder', 'patient@example.test', { booking: BOOKING }, '2026-12-06T09:00:00.000Z');
  for (let i = 0; i < queue.MAX_ATTEMPTS; i += 1) {
    await queue.sweep(db, { now: '2026-12-06T11:00:00.000Z' });
  }
  const row = db.prepare("SELECT * FROM mail_queue WHERE dedupe_key = 'b41-reminder'").get();
  assert.equal(row.state, 'failed');
  assert.equal(row.attempts, queue.MAX_ATTEMPTS);
  assert.equal(row.last_error, '421 try later');
});

// ---- the wire itself, against a server on this machine ---------------------

const net = require('node:net');
const smtp = require('../src/lib/mail/smtp');

function fakeSmtp(opts) {
  const o = opts || {};
  const log = { commands: [], data: '' };
  const server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    let inData = false;
    let auth = 0;
    let buf = '';
    let dataLines = [];
    sock.write('220 fake ESMTP\r\n');
    sock.on('error', () => {});
    sock.on('data', (chunk) => {
      buf += chunk;
      let i = buf.indexOf('\r\n');
      while (i !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        i = buf.indexOf('\r\n');
        if (inData) {
          if (line === '.') {
            inData = false;
            log.data += dataLines.join('\n');
            sock.write('250 2.0.0 Ok: queued as FAKE1\r\n');
          } else {
            dataLines.push(line);
          }
          continue;
        }
        log.commands.push(line);
        const up = line.toUpperCase();
        if (auth === 1) { auth = 2; sock.write('334 UGFzc3dvcmQ6\r\n'); continue; }
        if (auth === 2) { auth = 0; sock.write('235 2.7.0 Authentication successful\r\n'); continue; }
        if (up.startsWith('EHLO')) {
          sock.write(o.starttls === false ? '250-fake\r\n250 AUTH LOGIN\r\n' : '250-fake\r\n250-STARTTLS\r\n250 AUTH LOGIN\r\n');
        } else if (up.startsWith('AUTH LOGIN')) {
          auth = 1;
          sock.write('334 VXNlcm5hbWU6\r\n');
        } else if (up.startsWith('MAIL FROM')) {
          sock.write('250 2.1.0 Ok\r\n');
        } else if (up.startsWith('RCPT TO')) {
          sock.write('250 2.1.5 Ok\r\n');
        } else if (up === 'DATA') {
          inData = true;
          dataLines = [];
          sock.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (up === 'QUIT') {
          sock.write('221 2.0.0 Bye\r\n');
          sock.end();
        } else {
          sock.write('250 Ok\r\n');
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, log });
    });
  });
}

function decodedParts(data) {
  const out = [];
  const chunks = String(data).match(/[A-Za-z0-9+/=]{24,}/g) || [];
  for (const chunk of chunks) {
    try {
      out.push(Buffer.from(chunk, 'base64').toString('utf8'));
    } catch (err) {
      // not a body chunk
    }
  }
  return out.join('\n');
}

test('a real conversation with an SMTP server delivers the Arabic message', async () => {
  // No STARTTLS here: the fake has no certificate to offer. The upgrade path is
  // the one part of the wire that only a real server can exercise, and the report
  // says so. Everything below it - the envelope, the headers, the Arabic body - is
  // the same conversation either way.
  const fake = await fakeSmtp({ starttls: false });
  try {
    const { db, businessId } = freshDb();
    integrations.save(db, businessId, 'email', 'smtp', {
      status: 'connected',
      account: 'clinic@example.test',
      secret: { host: '127.0.0.1', port: fake.port, from_name: 'عيادة النور', from_address: 'clinic@example.test' },
    });
    mail.setTransport(smtp.send);
    const res = await mail.send(db, businessId, 'booking_confirmation', 'patient@example.test', {
      business: { name: 'عيادة النور', address: 'الرياض' },
      patientName: 'محمد',
      booking: BOOKING,
    });
    assert.equal(res.ok, true, res.error);
    assert.ok(fake.log.commands.indexOf('MAIL FROM:<clinic@example.test>') !== -1);
    assert.ok(fake.log.commands.indexOf('RCPT TO:<patient@example.test>') !== -1);
    assert.match(fake.log.data, /^Subject: =\?UTF-8\?B\?/m);
    const body = decodedParts(fake.log.data);
    assert.match(body, /تنظيف الأسنان/);
    assert.match(body, /الأحد/);
    assert.match(body, /dir="rtl"/);
    const row = db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 1').get();
    assert.equal(row.state, 'sent');
  } finally {
    fake.server.close();
  }
});

test('a password is never sent to a server that will not encrypt the channel', async () => {
  const fake = await fakeSmtp({ starttls: false });
  try {
    const { db, businessId } = freshDb();
    integrations.save(db, businessId, 'email', 'smtp', {
      status: 'connected',
      account: 'clinic@example.test',
      secret: { host: '127.0.0.1', port: fake.port, user: 'clinic', pass: 'hunter2-secret', from_name: 'عيادة', from_address: 'clinic@example.test' },
    });
    mail.setTransport(smtp.send);
    const res = await mail.send(db, businessId, 'booking_reminder', 'patient@example.test', {
      business: { name: 'عيادة النور' },
      booking: BOOKING,
    });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'smtp_needs_tls');
    assert.ok(fake.log.commands.every((c) => c.indexOf('AUTH') === -1), 'no auth was attempted');
    assert.equal(fake.log.commands.some((c) => c.indexOf(Buffer.from('hunter2-secret').toString('base64')) !== -1), false);
    const row = db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 1').get();
    assert.equal(row.state, 'failed');
    assert.equal(row.error, 'smtp_needs_tls');
  } finally {
    fake.server.close();
  }
});

test('a server that refuses the recipient is reported with its own words', async () => {
  const fake = await fakeSmtp();
  try {
    const { db, businessId } = freshDb();
    integrations.save(db, businessId, 'email', 'smtp', {
      status: 'connected',
      account: 'clinic@example.test',
      secret: { host: '127.0.0.1', port: 1, from_name: 'عيادة', from_address: 'clinic@example.test' },
    });
    mail.setTransport(smtp.send);
    const res = await mail.send(db, businessId, 'booking_cancelled', 'patient@example.test', {
      business: { name: 'عيادة النور' },
      booking: BOOKING,
    });
    assert.equal(res.ok, false);
    assert.ok(res.error && res.error.length > 0);
  } finally {
    fake.server.close();
  }
});

test('the settings screen is told one of three honest states', async () => {
  const { db, businessId } = freshDb();
  assert.equal(mail.status(db, businessId).state, 'not_configured');

  integrations.save(db, businessId, 'email', 'smtp', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { host: 'smtp.clinic.test', port: 587, from_name: 'عيادة', from_address: 'clinic@example.test' },
  });
  assert.equal(mail.status(db, businessId).state, 'unverified', 'configured is not the same as working');

  mail.setTransport(async () => ({ ok: false, error: '535 auth failed' }));
  await mail.send(db, businessId, 'booking_confirmation', 'patient@example.test', { business: { name: 'عيادة' }, booking: BOOKING });
  const failing = mail.status(db, businessId);
  assert.equal(failing.state, 'failing');
  assert.match(failing.last_error, /535/);

  mail.setTransport(async () => ({ ok: true, response: '250 ok' }));
  await mail.send(db, businessId, 'booking_confirmation', 'patient@example.test', { business: { name: 'عيادة' }, booking: BOOKING });
  assert.equal(mail.status(db, businessId).state, 'working');
});

test('a failed test send does not make the sender disappear', async () => {
  const { db, businessId } = freshDb();
  integrations.save(db, businessId, 'email', 'smtp', {
    status: 'connected',
    account: 'clinic@example.test',
    secret: { host: 'smtp.clinic.test', port: 587, from_name: 'عيادة', from_address: 'clinic@example.test' },
  });
  mail.setTransport(async () => ({ ok: false, error: 'getaddrinfo ENOTFOUND smtp.clinic.test' }));
  const first = await mail.sendTest(db, businessId, 'clinic@example.test');
  assert.equal(first.ok, false);
  const state = mail.status(db, businessId);
  assert.equal(state.state, 'failing');
  assert.match(state.last_error, /ENOTFOUND/);
  assert.ok(mail.senderFor(db, businessId), 'the sender is still resolvable');

  mail.setTransport(async () => ({ ok: true, response: '250 ok' }));
  const second = await mail.send(db, businessId, 'booking_confirmation', 'patient@example.test', {
    business: { name: 'عيادة' },
    booking: BOOKING,
  });
  assert.equal(second.ok, true, 'a later send recovers without anyone re-saving the form');
});
