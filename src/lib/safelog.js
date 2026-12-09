'use strict';
// A log line is read by people who are not the clinic: whoever runs the server,
// a support call, a pasted error in a chat. A patient's phone number or email in
// one of those lines is the patient's data leaving the clinic, and the log is
// kept far longer than the booking it came from.
//
// So the console itself is wrapped once, at start-up: every line, from anywhere
// in the app, including the error paths nobody wrote on purpose, passes through
// scrub() first. A line keeps what it needs to be useful — the tag, the status,
// the shape of the failure — and loses the phone numbers and email addresses.
//
// What it cannot do: a short code (a 6-digit OTP) is indistinguishable from a
// count, so no code path may log one at all. That is why the development OTP
// line was deleted rather than scrubbed.

const util = require('util');

// A phone number as people and APIs write it: optional +, then 7 to 15 digits
// with optional spaces, dashes, dots, parentheses. A bare 7+ digit run counts
// too, because that is how a phone arrives from a webhook.
const PHONE = /(?:\+?\d[\d\s().-]{6,18}\d)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// A JSON body is the one place a phone or a name travels as a bare value.
const JSON_PHONE = /("(?:phone|phone_number|from|wa_id|recipient|to)"\s*:\s*)"[^"]*"/gi;

// A date and a phone are both digit runs: 2026-12-09 must survive a log line,
// or the line stops saying when the thing happened.
const DATEISH = /^\d{4}-\d{1,2}-\d{1,2}/;

function scrub(value) {
  let text = String(value == null ? '' : value);
  text = text.replace(EMAIL, '[email]');
  text = text.replace(JSON_PHONE, '$1"[hidden]"');
  text = text.replace(PHONE, (match) => {
    const digits = match.replace(/\D/g, '');
    // A year, a duration, a row id or a price is not a phone number: a phone is
    // at least 7 digits once the punctuation is gone.
    if (digits.length < 7 || digits.length > 15) return match;
    if (DATEISH.test(match)) return match;
    return '[phone]';
  });
  return text;
}

let installed = false;

function install(target) {
  const sink = target || console;
  if (installed && !target) return sink;
  for (const level of ['log', 'error', 'warn', 'info', 'debug']) {
    const original = sink[level];
    if (typeof original !== 'function') continue;
    sink[level] = function patched() {
      const args = Array.prototype.slice.call(arguments);
      // The message is formatted first, then scrubbed as one string, so a
      // number split across arguments ("+966", "55 123 4567") is still caught.
      return original.call(sink, scrub(util.format.apply(util, args)));
    };
  }
  if (!target) installed = true;
  return sink;
}

module.exports = { scrub, install };
