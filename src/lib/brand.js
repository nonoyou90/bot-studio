'use strict';
// The product's name, and the few facts the public site needs about who is
// behind it, live here and nowhere else.
//
// Changing the name is this one edit: the site header, every page title, the
// footer and the share card all read from here. Nothing else in the site writes
// the name out by hand.
//
// PUBLIC_BASE is the one change that points the site at a real domain: set it in
// .env to https://the-domain and every canonical link, share card and absolute
// URL follows. Without it the site builds localhost links, which is what a local
// run wants.

function base() {
  const raw = process.env.PUBLIC_BASE || process.env.APP_BASE_URL || '';
  if (raw) return String(raw).trim().replace(/\/+$/, '');
  return 'http://localhost:' + (Number(process.env.PORT) || 3000);
}

const BRAND = {
  // Shown in the header, the page titles and the footer.
  name: process.env.BRAND_NAME || 'Bot Studio',
  mark: process.env.BRAND_MARK || 'BS',
  sub: 'منصة بوت الواتساب',
  tagline: 'بوت واتساب عربي للعيادات',
  // BRAND_PLACEHOLDER=1 marks the wordmark as a name that is not decided yet.
  // It is off unless set, so the marker never reaches a real page by accident.
  placeholder: String(process.env.BRAND_PLACEHOLDER || '') === '1',
  // Where the site lives. See the note above.
  base: base(),
  // Facts only he can supply. An empty value means the line is left off the
  // page entirely rather than filled with a placeholder.
  contact: {
    whatsapp: process.env.BRAND_WHATSAPP || '',   // digits only, e.g. 9665xxxxxxxx
    email: process.env.BRAND_EMAIL || '',
    entity: process.env.BRAND_ENTITY || '',       // legal name, and the CR line
  },
};

module.exports = { BRAND };
