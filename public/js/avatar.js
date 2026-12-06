/* Sender avatars: one component for the inbox thread, the demo chat and the
   public chat. It loads in the browser (window.BSAvatar) and on the server
   (require), so the same person resolves to the same avatar on every surface.

   Order for a person: their uploaded photo, then the illustration assigned to
   them, then their initial. No illustration set is wired yet, so today the
   product shows the monogram: the initial in a tuned colour chip. The bot never
   resolves to a face and never to an initial, so nobody mistakes an automated
   reply for a human one.

   The avatars are decorative, not portraits. The thread already prints who
   spoke, so the avatar is hidden from screen readers and carries no tooltip:
   nothing here claims anything about a patient's age, gender or looks. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BSAvatar = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Where artwork goes when a set is approved. Filling these arrays is the
  // whole change: see public/avatars/README.md. Empty means monogram.
  var SET = {
    dir: '/assets/avatars/',
    small: '64/',    // what the thread shows, at 30 CSS pixels
    large: '256/',
    bot: '',
    staff: [],
    patient: [],
    // Recorded gender splits a set in half, so a woman never lands on a
    // bearded face. Used only when the record actually says it.
    women: [],
    men: []
  };

  // The monogram palette: twelve tuned pairs' worth of hue, at one saturation
  // and one lightness so no patient ever gets a muddy or a glaring chip. The
  // teal band (150-205) is left out on purpose: in this product teal means the
  // clinic's staff and the bot.
  var HUES = [350, 8, 22, 38, 58, 92, 215, 240, 268, 292, 322];

  // Drawn when the bot picture cannot load, and the bot's whole avatar while no
  // artwork is wired. Inline, so a missing file can never turn the bot into a
  // face or an initial.
  var BOT_MARK = '<svg class="av-fallback" viewBox="0 0 32 32" aria-hidden="true" focusable="false">'
    + '<rect x="6.5" y="10" width="19" height="14.5" rx="5" fill="currentColor"/>'
    + '<circle cx="13" cy="17" r="2.1" fill="var(--surface, #fff)"/>'
    + '<circle cx="19" cy="17" r="2.1" fill="var(--surface, #fff)"/>'
    + '<path d="M13 21.4h6" stroke="var(--surface, #fff)" stroke-width="2" stroke-linecap="round"/>'
    + '<path d="M16 10V6.6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
    + '<circle cx="16" cy="5" r="1.9" fill="currentColor"/>'
    + '</svg>';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Small, stable string hash. Same input, same number, on the server and in
  // the browser, today and next month.
  function hash(key) {
    var text = String(key == null ? '' : key);
    var h = 0;
    for (var i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) % 100003;
    return h;
  }

  function hue(key) {
    return HUES[hash(key) % HUES.length];
  }

  function initial(name) {
    var text = String(name == null ? '' : name).trim();
    if (!text) return '؟';
    return text.charAt(0);
  }

  function src(name) {
    return name ? SET.dir + SET.small + name + '.png' : '';
  }

  function pick(list, key) {
    if (!list || !list.length) return '';
    return list[hash(key) % list.length];
  }

  // Three sides: the patient, the staff member, the bot.
  function kindOf(role) {
    if (role === 'staff') return 'staff';
    if (role === 'bot' || role === 'system') return 'bot';
    return 'patient';
  }

  // Only what the record says. Never inferred from a name.
  function genderOf(value) {
    var g = String(value == null ? '' : value).trim().toLowerCase();
    if (!g) return '';
    if (g === 'f' || g === 'female' || g === 'woman' || g === 'أنثى' || g === 'انثى' || g === 'امرأة') return 'female';
    if (g === 'm' || g === 'male' || g === 'man' || g === 'ذكر' || g === 'رجل') return 'male';
    return '';
  }

  // The patient's number with formatting stripped, reduced to the national
  // significant part: 0551234567 and +966551234567 land on the same avatar.
  function patientKey(opts) {
    var digits = String(opts.phone == null ? '' : opts.phone).replace(/\D/g, '');
    if (digits.length >= 9) return digits.slice(-9);
    return digits || String(opts.name == null ? '' : opts.name) || 'guest';
  }

  function staffKey(opts) {
    if (opts.staffId != null && opts.staffId !== '') return 'id:' + opts.staffId;
    return String(opts.name == null ? '' : opts.name) || String(opts.phone == null ? '' : opts.phone) || 'staff';
  }

  function patientFace(key, gender) {
    var group = genderOf(gender);
    if (group === 'female' && SET.women.length) return pick(SET.women, key);
    if (group === 'male' && SET.men.length) return pick(SET.men, key);
    return pick(SET.patient, key);
  }

  // opts: { name, phone, photo, staffId, gender, label }
  function actor(role, opts) {
    var more = opts || {};
    var kind = kindOf(role);
    var name = more.name == null ? '' : String(more.name);
    var label = more.label || (kind === 'bot' ? 'البوت' : kind === 'staff' ? 'الاستقبال' : 'المريض');

    if (kind === 'bot') {
      return {
        role: 'bot', kind: 'bot', name: name || label, label: label, key: 'bot',
        hue: null, initial: '', face: SET.bot, src: src(SET.bot), photo: false
      };
    }

    var key = kind === 'staff' ? staffKey(more) : patientKey(more);
    var face = kind === 'staff' ? pick(SET.staff, key) : patientFace(key, more.gender);
    var photo = more.photo ? String(more.photo) : '';
    return {
      role: kind === 'patient' ? 'user' : 'staff',
      kind: kind,
      name: name || label,
      label: label,
      key: kind + ':' + key,
      // staff carry the clinic's teal instead of a palette colour
      hue: kind === 'staff' ? null : hue(key),
      initial: initial(name || label),
      face: face,
      src: photo || src(face),
      photo: Boolean(photo)
    };
  }

  // aria-hidden: the thread already prints the speaker's name, and the avatar
  // must not fight that label for a screen reader. No title, no alt: this is a
  // drawing, not a claim about the person.
  function html(a) {
    if (!a || !a.kind) return '';
    var cls = 'av av-' + a.kind + (a.src ? ' av-img' : '');
    var style = a.hue == null ? '' : ' style="--av-h:' + a.hue + '"';
    var pic = a.src
      ? '<img class="av-pic" src="' + esc(a.src) + '" alt="" width="64" height="64" decoding="async" onerror="BSAvatar.fail(this)">'
      : '';
    var mark = a.kind === 'bot' ? BOT_MARK : '';
    return '<span class="' + cls + '"' + style + ' data-initial="' + esc(a.initial)
      + '" aria-hidden="true">' + pic + mark + '</span>';
  }

  // The picture did not load: drop it and let the fallback show. The bot keeps
  // its mark, a person falls back to their initial.
  function fail(img) {
    if (!img || !img.parentNode) return;
    var box = img.parentNode;
    box.classList.remove('av-img');
    box.removeChild(img);
  }

  function avatarFor(role, opts) {
    return html(actor(role, opts));
  }

  // Whose turn it is, looking at what the thread already shows. Used by the
  // live chats, which add one bubble at a time.
  function lastKind(container) {
    if (!container) return null;
    var last = container.lastElementChild;
    if (!last || !last.classList) return null;
    if (last.classList.contains('msg-system') || last.classList.contains('chat-sys')) return null;
    if (last.classList.contains('msg-user')) return 'patient';
    if (last.classList.contains('msg-staff')) return 'staff';
    if (last.classList.contains('msg-bot')) return 'bot';
    return null;
  }

  // '' when the sender has not changed, so a run of messages from one side
  // carries the avatar once.
  function nextHtml(container, role, opts) {
    var kind = kindOf(role);
    if (lastKind(container) === kind) return '';
    return html(actor(role, opts));
  }

  // The same decision for a list of stored messages: the avatar opens each run
  // and reappears when the sender changes. A system line ends the run, so the
  // next speaker is named again.
  function threadAvatars(messages, ctxOf) {
    var prev = null;
    return (messages || []).map(function (message) {
      var role = message && message.role ? message.role : 'bot';
      if (role === 'system') {
        prev = null;
        return '';
      }
      var kind = kindOf(role);
      if (kind === prev) return '';
      prev = kind;
      return html(actor(role, ctxOf ? ctxOf(message) : {}));
    });
  }

  return {
    SET: SET,
    HUES: HUES,
    hash: hash,
    hue: hue,
    initial: initial,
    kindOf: kindOf,
    genderOf: genderOf,
    actor: actor,
    html: html,
    fail: fail,
    avatarFor: avatarFor,
    lastKind: lastKind,
    nextHtml: nextHtml,
    threadAvatars: threadAvatars
  };
});
