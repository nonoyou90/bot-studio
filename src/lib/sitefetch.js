'use strict';
// Reads a clinic's public website: fetches the page, follows the few internal
// links most likely to hold services / prices / doctors, and returns clean text
// for the model. Plain Node, no extra packages.

const dns = require('dns');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const MAX_BYTES = 900 * 1024;
const TIMEOUT_MS = 12000;
const MAX_PAGES = 3;

// Words that usually sit on the page holding prices, services or doctors.
const LINK_WORDS = [
  'خدمات', 'الخدمات', 'خدمة', 'خدماتنا', 'أسعار', 'الأسعار', 'سعر', 'قائمة الأسعار', 'العلاجات', 'علاج',
  'أطباء', 'الأطباء', 'الطبيب', 'فريقنا', 'من نحن',
  'service', 'services', 'price', 'prices', 'pricing', 'fee', 'fees',
  'treatment', 'treatments', 'doctor', 'doctors', 'dentist', 'team',
];

function toAsciiDigits(value) {
  return String(value == null ? '' : value)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  hellip: '…', ndash: '–', mdash: '—', middot: '·', copy: '©', reg: '®',
  times: '×', bull: '•', riyal: '﷼',
};

function decodeEntities(value) {
  return String(value == null ? '' : value)
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (m, dec) => safeChar(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : m;
    });
}

function safeChar(code) {
  if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch (err) {
    return '';
  }
}

// HTML -> readable text. Tables keep one cell per line, which is what a price
// list usually looks like once the tags are gone.
function htmlToText(html) {
  let text = String(html == null ? '' : html);
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|noscript|svg|iframe|template|head)\b[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|li|tr|h1|h2|h3|h4|h5|h6|section|article|table|ul|ol|header|footer|td|th|dd|dt)>/gi, '\n');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  text = toAsciiDigits(text);
  text = text.replace(/\r/g, '');
  text = text.replace(/[ \t\u00a0]+/g, ' ');
  text = text.replace(/ *\n */g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function titleOf(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? htmlToText(m[1]).split('\n')[0].trim() : '';
}

function metaDescription(html) {
  const m = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(String(html || ''))
    || /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i.exec(String(html || ''));
  return m ? decodeEntities(m[1]).trim() : '';
}

function absolutise(href, base) {
  try {
    return new URL(href, base).toString();
  } catch (err) {
    return '';
  }
}

// Every <a href> on the page, with its anchor text.
function extractLinks(html, baseUrl) {
  const out = [];
  const re = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const url = absolutise(decodeEntities(m[1]).trim(), baseUrl);
    if (!url || !/^https?:/i.test(url)) continue;
    const text = htmlToText(m[2]).replace(/\s+/g, ' ').trim().slice(0, 120);
    out.push({ url, text });
  }
  return out;
}

function scoreLink(link) {
  const haystack = `${link.text} ${link.url}`.toLowerCase();
  let score = 0;
  for (const word of LINK_WORDS) {
    if (haystack.includes(word.toLowerCase())) score += word.length > 4 ? 2 : 1;
  }
  if (/\.(pdf|jpg|jpeg|png|gif|zip|mp4)$/i.test(link.url)) score = 0;
  return score;
}

// The internal links worth a second fetch: same host, scored by the words above.
function pickLinks(html, baseUrl, limit) {
  const max = limit || MAX_PAGES;
  const base = safeUrl(baseUrl);
  if (!base) return [];
  const host = base.hostname.replace(/^www\./, '');
  const seen = new Set([stripHash(baseUrl)]);
  const scored = [];
  for (const link of extractLinks(html, baseUrl)) {
    const target = safeUrl(link.url);
    if (!target) continue;
    if (target.hostname.replace(/^www\./, '') !== host) continue;
    const key = stripHash(link.url);
    if (seen.has(key)) continue;
    const score = scoreLink(link);
    if (!score) continue;
    seen.add(key);
    scored.push({ url: key, text: link.text, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, max);
}

function stripHash(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch (err) {
    return String(url || '');
  }
}

function safeUrl(value) {
  try {
    return new URL(String(value || ''));
  } catch (err) {
    return null;
  }
}

// Never let the owner point the server at its own network.
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.includes(':')) return true; // IPv6 literal: refuse, no clinic site needs it
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  return false;
}

function normaliseUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) throw new Error('url_missing');
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
  const url = safeUrl(value);
  if (!url) throw new Error('url_invalid');
  if (!/^https?:$/.test(url.protocol)) throw new Error('url_invalid');
  if (isPrivateHost(url.hostname)) throw new Error('url_private');
  return url.toString();
}

function resolvePublic(hostname) {
  return new Promise((resolve) => {
    dns.lookup(hostname, { all: true }, (err, addresses) => {
      if (err || !addresses || !addresses.length) return resolve({ ok: true, checked: false });
      const bad = addresses.some((a) => isPrivateHost(a.address));
      resolve({ ok: !bad, checked: true });
    });
  });
}

async function fetchPage(rawUrl, options) {
  const opts = options || {};
  const url = normaliseUrl(rawUrl);
  const lookup = await resolvePublic(safeUrl(url).hostname);
  if (!lookup.ok) throw new Error('url_private');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
    });
    const type = String(res.headers.get('content-type') || '');
    const body = await res.text();
    if (!res.ok) throw new Error(`http_${res.status}`);
    if (type && !/html|xml|text\/plain/i.test(type)) throw new Error('not_html');
    return { url, finalUrl: res.url || url, status: res.status, html: body.slice(0, MAX_BYTES) };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('timeout');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// The main entry: the page the owner pasted, plus the best internal pages.
async function gatherSite(rawUrl, options) {
  const opts = options || {};
  const maxPages = opts.maxPages || MAX_PAGES;
  const first = await fetchPage(rawUrl, opts);
  const pages = [{
    url: first.finalUrl,
    title: titleOf(first.html),
    text: htmlToText(first.html),
    isStart: true,
  }];
  const description = metaDescription(first.html);
  const links = pickLinks(first.html, first.finalUrl, maxPages);

  const extra = await Promise.allSettled(
    links.map((link) => fetchPage(link.url, opts))
  );
  extra.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    const text = htmlToText(result.value.html);
    if (text.length < 80) return;
    pages.push({
      url: result.value.finalUrl || links[index].url,
      title: titleOf(result.value.html),
      text,
      isStart: false,
    });
  });

  const chunks = [];
  pages.forEach((page, index) => {
    const head = index === 0
      ? `# الصفحة الرئيسية: ${page.url}`
      : `# صفحة داخلية: ${page.url}`;
    const body = page.text.length > 16000 ? page.text.slice(0, 16000) : page.text;
    chunks.push(`${head}${page.title ? `\n(عنوان الصفحة: ${page.title})` : ''}\n${body}`);
  });
  if (description) chunks.push(`# وصف الموقع\n${description}`);

  return {
    startUrl: first.finalUrl,
    pages: pages.map((p) => ({ url: p.url, title: p.title, chars: p.text.length })),
    linksTried: links.map((l) => l.url),
    text: chunks.join('\n\n'),
  };
}

module.exports = {
  gatherSite,
  fetchPage,
  htmlToText,
  titleOf,
  metaDescription,
  extractLinks,
  pickLinks,
  normaliseUrl,
  isPrivateHost,
  toAsciiDigits,
  decodeEntities,
  MAX_PAGES,
};
