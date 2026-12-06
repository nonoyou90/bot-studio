'use strict';
// The wire.
//
// A small SMTP client, written here rather than pulled in as a dependency: the
// delivered project stays the same four packages it has always been, and every
// byte of this is testable against a local server. It speaks EHLO, upgrades with
// STARTTLS when the server offers it, authenticates with AUTH LOGIN, and refuses
// to hand a password to a server that will not encrypt the channel first.

const net = require('net');
const tls = require('tls');

const DEFAULT_TIMEOUT = 15000;

function b64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

function wrap(value) {
  return String(value).replace(/(.{76})/g, '$1\r\n');
}

// A subject or a name with Arabic in it cannot travel raw in a header.
function header(value) {
  const text = String(value == null ? '' : value);
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return '=?UTF-8?B?' + b64(text) + '?=';
}

function buildMessage(msg) {
  const from = msg.from || {};
  const to = (msg.to || []).map((a) => String(a));
  const domain = String(from.address || 'bot.studio').split('@')[1] || 'bot.studio';
  const boundary = 'bs-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const head = [
    'From: ' + (from.name ? header(from.name) + ' ' : '') + '<' + from.address + '>',
    'To: ' + to.map((address) => '<' + address + '>').join(', '),
    'Subject: ' + header(msg.subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + boundary + '@' + domain + '>',
    'MIME-Version: 1.0',
  ];
  let body;
  if (msg.html) {
    head.push('Content-Type: multipart/alternative; boundary="' + boundary + '"');
    body = [
      '--' + boundary,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrap(b64(msg.text || '')),
      '--' + boundary,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrap(b64(msg.html)),
      '--' + boundary + '--',
    ].join('\r\n');
  } else {
    head.push('Content-Type: text/plain; charset=UTF-8');
    head.push('Content-Transfer-Encoding: base64');
    body = wrap(b64(msg.text || ''));
  }
  return head.join('\r\n') + '\r\n\r\n' + body;
}

class Session {
  constructor(sock) {
    this.sock = sock;
    this.buf = '';
    this.lines = [];
    this.waiters = [];
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => this.onData(chunk));
    sock.on('error', (err) => this.fail(err));
    sock.on('close', () => this.fail(new Error('smtp_connection_closed')));
  }

  onData(chunk) {
    this.buf += chunk;
    let idx = this.buf.indexOf('\n');
    while (idx !== -1) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '');
      this.buf = this.buf.slice(idx + 1);
      this.lines.push(line);
      if (/^\d{3} /.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), text: this.lines.join('\n') };
        this.lines = [];
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(reply);
      }
      idx = this.buf.indexOf('\n');
    }
  }

  fail(err) {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w.reject(err);
  }

  read() {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  write(text) {
    this.sock.write(text);
  }

  async command(line, expectCodes) {
    this.write(line + '\r\n');
    const reply = await this.read();
    if (expectCodes && expectCodes.indexOf(reply.code) === -1) {
      throw new Error('smtp_' + reply.code + ': ' + reply.text.split('\n').slice(-1)[0].slice(4, 160));
    }
    return reply;
  }

  async payload(text, expectCodes) {
    this.write(text);
    const reply = await this.read();
    if (expectCodes && expectCodes.indexOf(reply.code) === -1) {
      throw new Error('smtp_' + reply.code + ': ' + reply.text.split('\n').slice(-1)[0].slice(4, 160));
    }
    return reply;
  }

  async upgrade(host) {
    const old = this.sock;
    old.removeAllListeners('data');
    old.removeAllListeners('error');
    old.removeAllListeners('close');
    const sock = tls.connect({ socket: old, servername: host });
    await new Promise((resolve, reject) => {
      sock.once('secureConnect', resolve);
      sock.once('error', reject);
    });
    return new Session(sock);
  }
}

async function send(args) {
  const cfg = (args && args.config) || {};
  const msg = (args && args.message) || {};
  if (!cfg.host) return { ok: false, error: 'smtp_not_configured' };
  if (!msg.from || !msg.from.address) return { ok: false, error: 'smtp_no_from' };
  const port = Number(cfg.port || 587);
  const secure = cfg.secure === true || port === 465;
  const timeout = Number(cfg.timeoutMs || DEFAULT_TIMEOUT);

  let sock;
  try {
    sock = secure
      ? tls.connect({ host: cfg.host, port, servername: cfg.host })
      : net.connect({ host: cfg.host, port });
    sock.setTimeout(timeout, () => sock.destroy(new Error('smtp_timeout')));
  } catch (err) {
    return { ok: false, error: err.message };
  }

  let session = new Session(sock);
  try {
    await session.read().then((reply) => {
      if (reply.code !== 220) throw new Error('smtp_' + reply.code + ': ' + reply.text.slice(0, 120));
      return reply;
    });
    let ehlo = await session.command('EHLO bot-studio', [250]);
    let encrypted = secure;
    if (!secure && /STARTTLS/.test(ehlo.text)) {
      await session.command('STARTTLS', [220]);
      session = await session.upgrade(cfg.host);
      ehlo = await session.command('EHLO bot-studio', [250]);
      encrypted = true;
    }
    if (cfg.user && !encrypted) {
      // A password does not go over a clear channel, ever. A clinic whose server
      // offers no STARTTLS gets an honest error instead.
      sock.destroy();
      return { ok: false, error: 'smtp_needs_tls' };
    }
    if (cfg.user) {
      await session.command('AUTH LOGIN', [334]);
      await session.command(b64(cfg.user), [334]);
      await session.command(b64(cfg.pass || ''), [235]);
    }
    await session.command('MAIL FROM:<' + msg.from.address + '>', [250]);
    for (const rcpt of msg.to || []) {
      await session.command('RCPT TO:<' + rcpt + '>', [250, 251]);
    }
    await session.command('DATA', [354]);
    const done = await session.payload(buildMessage(msg) + '\r\n.\r\n', [250]);
    session.command('QUIT', [221]).catch(() => {});
    return { ok: true, response: done.text.split('\n').slice(-1)[0].slice(0, 200) };
  } catch (err) {
    try {
      sock.destroy();
    } catch (ignored) {
      // nothing left to close
    }
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

module.exports = { send, buildMessage, header, b64 };
