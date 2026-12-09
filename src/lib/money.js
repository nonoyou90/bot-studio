'use strict';
// One currency label for the whole product.
//
// A price used to be written three ways depending on which screen printed it:
// «350 ريال» in a bot message, «ر.س 350» on the desk, «0 SAR» in a report row.
// A clinic owner reading two screens side by side sees three products. Arabic
// reads the word, English reads the code, and nothing prints a number the owner
// never set.
const WORDS = {
  SAR: 'ريال',
  AED: 'درهم',
  KWD: 'دينار',
  QAR: 'ريال',
  BHD: 'دينار',
  OMR: 'ريال',
  EGP: 'جنيه',
};

function code(currency) {
  return String(currency || 'SAR').toUpperCase();
}

// The currency in the reader's own language. Never the code in Arabic, never the
// word in English.
function unit(currency, lang) {
  return lang === 'en' ? code(currency) : (WORDS[code(currency)] || code(currency));
}

function number(n) {
  return Number(Math.round(Number(n) || 0)).toLocaleString('en-US');
}

function fmt(amount, currency, lang) {
  return number(amount) + ' ' + unit(currency, lang);
}

// An amount the owner has not set is not zero. Say it is not set.
function unset(value) {
  return value === null || value === undefined || value === '' || Number.isNaN(Number(value));
}

function fmtOr(value, currency, lang, whenUnset) {
  return unset(value) ? (whenUnset || (lang === 'en' ? 'Not set' : 'ما تحدد')) : fmt(value, currency, lang);
}

module.exports = { WORDS, code, unit, number, fmt, fmtOr, unset };
