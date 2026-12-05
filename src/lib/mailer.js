'use strict';
// A small SMTP sender for notification email: no dependencies, no queue. It is
// only used when MAIL_HOST is set; without it send() answers not_configured and
// the caller logs that instead of pretending the mail went out.

const net = require('net');
const tls = require('tls');

function config(env) {
  const e = env || process.env;
  if (!e.MAIL_HOST) return null;
  return {
    host: String(e.MAIL_HOST),
    port: Number(e.MAIL_PORT || 587),
    user: String(e.MAIL_USER || ''),
    pass: String(e.MAIL_PASS || ''),
    from: String(e.MAIL_FROM || e.MAIL_USER || 'no-reply@localhost'),
    secure: String(e.MAIL_SECURE || '') === '1',
    timeout: Number(e.MAIL_TIMEOUT_MS || 8000),
  };
}

const b64 = (text) => Buffer.from(String(text), 'utf8').toString('base64');
const address = (value) => {
  const text = String(value || '').trim();
  const m = text.match(/<([^>]+)>/);
  return (m ? m[1] : text).trim();
};

function encodeHeader(text) {
  const value = String(text || '');
  return /^[\x20-\x7e]*$/.test(value) ? value : '=?UTF-8?B?' + b64(value) + '?=';
}

function buildMessage(message, cfg) {
  const headers = [
    'From: ' + (String(cfg.from).includes('<') ? cfg.from : '<' + cfg.from + '>'),
    'To: <' + address(message.to) + '>',
    'Subject: ' + encodeHeader(message.subject || 'اشعار'),
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  return headers.join('\r\n') + '\r\n\r\n' + b64(message.text || '') + '\r\n';
}

function connect(cfg) {
  return new Promise((resolve, reject) => {
    const socket = cfg.secure
      ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : net.connect({ host: cfg.host, port: cfg.port });
    socket.setTimeout(cfg.timeout);
    let buffer = '';
    const waiters = [];
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index = buffer.indexOf('\r\n');
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (/^\d{3} /.test(line)) {
          const waiter = waiters.shift();
          if (waiter) waiter.resolve(line);
        }
        index = buffer.indexOf('\r\n');
      }
    });
    socket.once('error', reject);
    socket.once('timeout', () => reject(new Error('smtp_timeout')));
    socket.once('connect', () => resolve({
      socket,
      next: () => new Promise((res, rej) => {
        waiters.push({ resolve: res, reject: rej });
        if (socket.destroyed) rej(new Error('smtp_closed'));
      }),
      write: (line) => socket.write(line + '\r\n'),
      close: () => { try { socket.end(); } catch (err) { /* already closed */ } },
    }));
  });
}

async function send(message, options) {
  const opts = options || {};
  const cfg = config(opts.env);
  if (!cfg) return { ok: false, error: 'not_configured' };
  if (!message || !address(message.to)) return { ok: false, error: 'no_recipient' };

  let client = null;
  try {
    client = await connect(cfg);
    const expect = async (codes, step) => {
      const line = await client.next();
      const code = Number(line.slice(0, 3));
      if (!codes.includes(code)) throw new Error(step + '_' + code);
      return line;
    };
    await expect([220], 'greeting');
    client.write('EHLO bot-studio');
    const ehlo = await expect([250], 'ehlo');
    if (cfg.user) {
      client.write('AUTH LOGIN');
      await expect([334], 'auth');
      client.write(b64(cfg.user));
      await expect([334], 'auth_user');
      client.write(b64(cfg.pass));
      await expect([235], 'auth_pass');
    }
    client.write('MAIL FROM:<' + address(cfg.from) + '>');
    await expect([250], 'mail_from');
    client.write('RCPT TO:<' + address(message.to) + '>');
    await expect([250, 251], 'rcpt_to');
    client.write('DATA');
    await expect([354], 'data');
    const payload = buildMessage(message, cfg);
    client.write(payload.replace(/\r\n\./g, '\r\n..').trimEnd());
    client.write('.');
    await expect([250], 'body');
    client.write('QUIT');
    client.close();
    return { ok: true, server: String(ehlo).slice(4, 90) };
  } catch (err) {
    if (client) client.close();
    return { ok: false, error: String(err.message || err).slice(0, 120) };
  }
}

module.exports = { config, send, buildMessage, encodeHeader };
