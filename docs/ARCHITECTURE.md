# Bot Studio — architecture

**In one line.** A multi-tenant Arabic (RTL) WhatsApp booking and support platform for Gulf
clinics: one Node process, one SQLite file, one design system, and every clinic's data kept
apart from every other clinic's by a single scope rule.

**ملخص بالعربي.** منصة واحدة تشغّل بوت واتساب لكل عيادة: عربي RTL من الأساس، قاعدة بيانات
واحدة، وتصميم واحد. كل عيادة تشوف بياناتها بس، ومالك المنصة يشوف الكل. الملف ده يشرح وين
كل حاجة، وما هي القواعد، وكيف تبني وتختبر.

---

## 1. One canonical structure

```
server.js                  the only entry point: middleware, routes, boot banner, timers
seed.js                    creates the demo clinics (idempotent, --reset wipes first)
public/
  style.css                imports the five stylesheets below, in this order
  css/fonts.css            IBM Plex Sans Arabic + Inter, embedded (works offline)
  css/tokens.css           every colour, radius, space, size, shadow, duration
  css/base.css             reset, type, the shell, and shared components
  css/pages.css            blocks that belong to one or two screens
  css/motion.css           the motion layer (design handover, plus a marked app section)
  motion.js                count-up, stagger index, chart lengths, toasts, handoff
  app.js                   theme switch, modals, toast dismissal, panel memory
  notif.js, live.js, chat.js, sw.js   notifications, live numbers, web chat, service worker
src/
  db.js                    schema + additive migrations, in one place
  store.js                 the single database handle
  lib/                     the rules; nothing here renders HTML except views/
  routes/                  one file per screen area; they read scope, call lib, render
  views/                   layout.js (the shell and every shared component), inbound.js
docs/ARCHITECTURE.md       this file
test/                      one file per area; node:test, no framework
```

### Naming rules

- **Files** are lower-case, hyphenated where two words are needed: `meta-hooks.js`,
  `kapso-events.js`, `wa-diag.js`. A lib file is named after the concept it owns, not the screen
  that uses it.
- **One concept, one module.** WhatsApp sending, signatures and the inbound brain live in
  `lib/whatsapp.js`. Provider payload shapes live in `lib/kapso-events.js`. The callback-URL
  registration lives in `lib/meta-hooks.js`. If a second file needs the same fact, it imports it.
- **Tables** are plural snake_case (`chat_sessions`, `knowledge_entries`); columns are singular
  snake_case (`business_id`, `created_at`). Every tenant-owned table carries `business_id` and a
  foreign key with `ON DELETE CASCADE`.
- **Arabic in the UI, English in the code.** Identifiers, comments, log lines and the console
  stay ASCII; every string a person reads is Arabic and lives next to the code that shows it.
  The Windows console prints ASCII only, by rule.
- **CSS** is BEM-ish but flat: `.card`, `.card-head`, `.msg`, `.msg-who`, state as `.is-active`,
  `.is-busy`, `.is-danger`. No nesting deeper than two words.
- **Tests** are named after the bug they would catch, in a sentence:
  `a clinic cannot mark another clinic's conversation done`.

### Where a new thing goes

| The thing | Its home |
| --- | --- |
| A new screen | `src/routes/<area>.js` + a nav entry in `lib/staff.js` |
| A new shared block | `views/layout.js` (component), `css/base.css` (style) |
| A rule about data | `src/lib/<concept>.js`; routes never write SQL they could import |
| A new column | an `add(...)` migration at the bottom of `src/db.js` |
| A new channel provider | `PROVIDERS` in `lib/whatsapp.js` + a payload reader in `lib/kapso-events.js` |
| A new animation | `css/motion.css`, using the tokens' easings; never an inline transition |
| A new colour or size | `css/tokens.css` only |

---

## 2. The tenant and permission model

Three principals, one rule.

| Principal | Session key | Sees | How they log in |
| --- | --- | --- | --- |
| Platform owner | `session.admin` | every clinic, every conversation | password (`ADMIN_PASSWORD`) |
| Clinic staff | `session.staffBusinessId` (+ `staffId`, `staffName`, `staffOwner`) | only their clinic | clinic serial + a phone on file |
| Client portal | `session.portalBusinessId` | only their clinic's settings, hours, services, bookings | clinic serial + clinic phone |

The rule is one function: **`staff.effectiveScope(db, req)`** returns
`{ isAdmin, businessId, business, staffId, … }`, and **`staff.sessionInScope(db, scope, id)`**
returns a conversation only when it belongs to `scope.businessId` (or the caller is the platform
owner). Every route that takes an id in its URL goes through those two; a thread that is not the
caller's answers exactly like a thread that does not exist.

The owner may narrow his view to one clinic with `?clinic=<id>`; staff cannot move at all.
Reads that cross clinics are only ever written by the owner's own pages (`/admin`,
`/search` with no clinic chosen).

---

## 3. Request lifecycle

```
request
  → security.headers            (nosniff, DENY framing, CSP, referrer)
  → security.requireSameOrigin  (a cross-site POST is refused here, before any route)
  → express.json/urlencoded     (raw body kept for webhook signatures)
  → express-session             (httpOnly, sameSite=lax, secure over https)
  → route                       reads scope → calls lib → renders a template
  → views/layout.js             shell({…}) with the shared components
```

Route files never talk to the network directly: `lib/whatsapp.js` owns every outbound call and
takes an injectable `fetchImpl`, which is how the tests assert URLs, headers and bodies without a
network.

The webhook (`/webhook/whatsapp`) is the one public write path. It accepts two payload shapes
(Meta's and Kapso's v2), decides the shape from the payload, checks the signature header that
arrived (`X-Hub-Signature-256` or `X-Webhook-Signature`), dedupes the delivery, and only then runs
the brain.

---

## 4. Data

One SQLite file, `data/botstudio.db`, opened once in `src/store.js`. Schema and migrations live in
`src/db.js`: `CREATE TABLE IF NOT EXISTS` for new installs, then a list of additive `add(table,
column, sql)` calls for existing ones. Nothing destructive is ever applied automatically.

Ownership: every row that belongs to a clinic carries `business_id`. The exceptions are the
platform's own tables (`users`, `channels` is per clinic, `webhook_seen` is keyed by message,
`channel_events` carries `business_id` too). Deleting a clinic cascades.

Secrets: channel tokens and app secrets are encrypted with AES-256-GCM (`lib/crypto.js`) and never
read back to a screen; the UI shows only "محفوظ" plus the last four characters.

---

## 5. The design system

Direction A, "عيادة": white cards on a soft grey-teal surface, one calm teal accent (`#0E7C86`),
IBM Plex Sans Arabic, 13px card radii, hairline borders. Dark mode is a deep teal-black surface
with a lighter teal accent. Arabic RTL is the default direction; Latin digits.

- **Tokens** (`css/tokens.css`) are the only place a raw value is written, including the motion
  easings and durations. Older screens use short aliases (`--brand`, `--radius`) that resolve to
  the same values, so there is one palette and not two.
- **Components** (`css/base.css`): the shell (250px sidebar with words, top bar, theme switch),
  cards, KPI blocks, tables, forms, buttons, badges, chips, toasts, modals, empty states,
  skeletons.
- **Motion** (`css/motion.css` + `motion.js`, from the design handover): page entrance, sidebar
  slide, KPI rise with a 30ms stagger, KPI count-up (only when the value changed), chart draw-in,
  table-row stagger, hover/press, skeleton shimmer, toast in/hold/out with a timer bar, modal
  scrim, handoff pop. The markup exposes the hooks the layer targets: `.side`, `.top`, `.kpi`,
  `.chart-line`, `[data-stagger]`, `.sk`, `.scrim`, `.handoff-bar`, `.sysline`, `.msg.new`.
- **Reduced motion**: everything collapses to a 120ms fade, counters jump to their final value,
  charts draw complete, no shimmer. Verified by emulating `prefers-reduced-motion: reduce`.
- **Theme** is chosen by the person, remembered in `localStorage`, and applied before first paint
  by an inline script so there is no flash of the wrong mode.

---

## 6. Security controls (and where each lives)

| Control | Where | Test |
| --- | --- | --- |
| Tenant isolation | `staff.effectiveScope`, `staff.sessionInScope` | a clinic cannot read or write another's thread |
| Cross-site POST refusal | `security.requireSameOrigin` | a POST with a foreign Origin gets 403 |
| Login rate limiting | `security.limiter` on `/admin/login`, `/inbox/login`, `/portal/login` | 11th attempt is 429 |
| Constant-time password check | `security.safeEqual` | length and content differences |
| Session cookie hardening | `express-session` options in `server.js` | httpOnly, sameSite, secure behind TLS |
| Response headers + CSP | `security.headers` | nosniff, DENY, `frame-ancestors 'none'` |
| Webhook signatures | `lib/whatsapp.js` (`verifySignature`, `verifyKapsoSignature`) | bad header 403, missing header 403 |
| Delivery dedupe | `lib/dedupe.js` + `webhook_seen` | a repeat answers once, and is logged |
| HTML escaping | `views/layout.js` `e()`, used for every interpolated value | a `<script>` in a message renders as text |
| SQL safety | fixed column lists (`crm.js`, `botconfig.js`), bound parameters everywhere | a crafted field name cannot reach the SQL |
| Secret handling | `lib/crypto.js`, `security.weakSettings()` at boot | defaults are named at boot, values never printed |
| No public write path | `/demo` resolves the demo tenant itself; `/chat` and `/api/sessions*` require a signed-in staff or owner session and take the clinic from that session | an anonymous `POST /api/sessions` is refused; an owner's preview ignores `?b=` |

Known limits, stated plainly: the CSP allows inline scripts because the app ships a small inline
theme bootstrap, so escaping remains the primary XSS control; rate limiting is in-process (one
instance, one SQLite file), so it does not survive a multi-process deployment.

**The preview chat is an owner tool, not a public widget.** `/chat` writes real bookings, so it
requires an owner or staff session and resolves the clinic from that session; only the platform
owner may point it at a clinic by slug. Until v20 the page resolved any clinic by `?b=<slug>` for
anyone, which let an anonymous visitor write bookings into a real clinic. Making it a
patient-facing widget later is a deliberate feature with its own abuse controls (rate limits, a
per-clinic switch, and a booking source that can be traced and cleaned up), not a loosened check.

---

## 7. Build and test story

```
npm ci                     # exact dependencies from package-lock.json
npm test                   # node:test, no framework, no network
npm run seed               # demo clinics, idempotent
npm run reset              # wipe and reseed
node server.js             # PORT, ADMIN_PASSWORD, SESSION_SECRET, CHANNEL_KEY, PUBLIC_BASE
```

- Every test file is runnable alone: `node --test test/security.test.js`.
- Tests never touch the network: outbound calls take an injected `fetchImpl`; route tests spin a
  real `http` server on port 0 against a temporary SQLite file.
- `.env` is read by `lib/env.js` (real environment variables win). The boot banner names every
  weak setting without printing any secret.
- The console prints ASCII only, by rule; the Arabic belongs in the interface.

---

## 8. What is built, and what is not

Built: the shell and design system on every existing screen, both modes; the motion layer; the
security pass above; the owner's cross-clinic search; the WhatsApp provider layer (Meta or Kapso,
one sender), the Kapso v2 payload reader, the one-press webhook registration, delivery dedupe and
batching.

Built in this round, screen by screen, against the same tokens and components: the businesses list
and business detail, the bookings list and day view, the review queue with its before/after diff,
support tickets, analytics, the settings screen with activation serials, the serial mint and the
public activation flow, the three states of password reset, and the clinic's own panel (overview,
hours, services and prices, team, bookings, revenue, support, settings) under `/clinic`.

Deferred on purpose, so it is on the record rather than discovered later:

- **The referral-sources tab (جهات التحويل).** The design draws four tabs on the hours screen; this
  build has three. There is no table, no screen and no field anywhere for referral sources, so a
  fourth tab would be an empty screen dressed as a feature. It stays deferred until the data model
  exists; the other three tabs are backed by their own tables.
- ~~**Sending the reset link by email.**~~ Built this round: `POST /reset` now sends the link through
  whichever sender is configured and keeps the on-screen link as the fallback. See section 9.


## 9. Integrations: mail and calendars

Both integrations follow one shape, because they fail in the same way: a booking is written first,
and the copy of it that leaves the building (an email, a calendar event) is made afterwards, from a
row that already exists. Nothing outside the process can fail a booking, a reschedule or a
cancellation.

### 9.1 Where a connection lives

One table, `integrations`, one row per `(business_id, kind, provider)`, where `kind` is `email` or
`calendar`. The row holds the state (`off`, `connected`, `error`), the account or calendar it points
at, a small `meta` object for settings that are not secrets, and `secret`, which is the encrypted
blob: an SMTP password, a refresh token, a service-account private key.

- `integrations.view()` is the only shape a page or a log receives. It never contains the secret and
  never contains the ciphertext.
- `integrations.connectable()` adds the decrypted secret, and is called only by the code that is
  about to speak to the provider.
- Disconnecting deletes the row, so the secret goes with it. The Google OAuth route also calls the
  revoke endpoint first, best effort: if Google is unreachable, the local row still goes, so nothing
  left here can reach the clinic's calendar.
- The encryption key comes from the environment (`SECRET_KEY`), the same one the product already uses
  for its other stored secrets. A deployment that loses that key has to reconnect both integrations;
  that is the correct failure, not a bug.

Tenant isolation is structural rather than a check that can be forgotten: the provider is resolved
from `(business_id, kind)`, and the provider is handed nothing but that row's secret. A clinic cannot
address another clinic's calendar because no code path passes a calendar id that did not come from
its own row. `test/calendar.test.js` holds the two-tenant case in one database: two clinics, two
providers, a booking in each, and neither provider ever sees the other's secret.

### 9.2 Mail

`src/lib/mail/` is the whole mail path.

- `smtp.js` is the wire: a small SMTP client over `net`/`tls` with EHLO, STARTTLS, AUTH LOGIN and
  `DATA`. It refuses to authenticate over a clear channel (`smtp_needs_tls`) rather than downgrade.
- `index.js` resolves the sender: the clinic's own SMTP first, the platform default
  (`BOTSTUDIO_SMTP_*`) only as a fallback. `send()` never throws and writes one `mail_log` row per
  attempt: `sent`, `failed` with the provider's own words, or `skipped` when nothing is configured.
- `templates.js` renders six Arabic messages, plain text plus a small RTL HTML alternative: booking
  confirmation, reminder, cancellation, password reset, the clinic's new-booking notice, and a test
  message.
- `events.js` is what a booking does to mail: a copy to the patient if they gave an address, a notice
  to the front desk if the clinic asked for one, and a reminder row.
- `queue.js` is the reminder scheduler, and the reason a reminder survives a restart. A reminder is a
  row in `mail_queue` with a `due_at`, not a timer in memory. A sweep runs at boot and every minute,
  reads what is due, and sends it; the boot run is the catch-up. A process that was down across the
  due time sends the overdue reminder on its first sweep. A send that keeps failing is retried three
  times and then marked `failed` with the last reason.

The patient's address is optional everywhere: the chat asks once, only when the clinic has a sender
configured, and any answer that is not an address is a skip. The WhatsApp confirmation stays the
primary confirmation; email is the copy and the reminder. The booking carries its own
`email_state` and `email_error`, so the bookings list and the inbox show it on the row.

### 9.3 Calendars, and the two Google routes

`src/lib/calendar/index.js` is the interface: `bookingCreated`, `bookingMoved`, `bookingCancelled`,
`test`. The booking code calls those four and knows nothing about providers. A provider implements
`apply({secret, credentials, booking, business, action})` and `probe()`. Two are registered today,
and the booking code did not change when the second one was added.

**Route 1, service account (the pilot route, the default).** One Google Cloud project, one service
account with the `calendar.events` role, and the clinic adds that account's address as someone who
can change events on the calendar it wants bookings on. We store the calendar id. There is no consent
screen, no app review and no user cap, so this is what a pilot clinic uses today. The token is an
RS256 JWT the account signs for itself; `test/calendar.test.js` verifies the signature against the
public key rather than trusting that it was built.

**Route 2, OAuth per clinic (the sanctioned route, ready and gated).** Each clinic connects its own
Google account from Settings. The code is complete: authorize URL, code exchange, refresh without a
user present, revoke on disconnect. What gates it is Google's review, not our code:

- `calendar.events` is a sensitive scope. Shipping it to real clinics needs brand verification plus a
  sensitive-scope review: a homepage on a domain we own, a privacy policy on that domain, domain
  ownership proof, and a demo video. Google's own estimates are 2-3 business days for brand and up to
  10 business days for the scope review.
- Testing status is not a workaround: 100 test users, but their refresh tokens expire after 7 days, so
  a clinic would re-consent weekly. An unverified app in production has a hard lifetime cap of 100 new
  users that cannot be reset.
- The connect screen says plainly when the app is in testing mode (`GOOGLE_OAUTH_TESTING=true`) instead
  of failing silently, and the callback reports Google's own refusal in words.

A third route, `calendar.app.created`, is reported as non-sensitive because the app only manages a
secondary calendar it created. It is not built. The interface does not design it out: it would be one
more provider module and one line in the registry.

### 9.4 Failure modes, and what each one looks like

| What failed | What the clinic sees | What still works |
| --- | --- | --- |
| No mail sender configured | "غير مضبوط" | Bookings, WhatsApp confirmation, the on-screen reset link |
| Sender configured, never used | "مضبوط، ما جرّبناه بعد" | Everything; the test button moves it to working |
| SMTP auth or connection refused | "فيه خطأ" with the provider's code, `mail_log` row, `email_error` on the booking | The booking, every time |
| SMTP without STARTTLS and a password set | `smtp_needs_tls`, no password sent | The booking |
| Calendar not connected | `calendar_state = 'off'` | The booking |
| Calendar token expired | Refreshed before the call, no user present | The booking |
| Calendar returns 401 / revoked | `failed` with `google_unauthorized`; the clinic reconnects | The booking |
| Calendar event deleted by hand | A later move re-creates it (404 on PATCH falls through to POST) | The booking |

### 9.5 What a real deployment must configure

- `SECRET_KEY`: encrypts every stored secret. Set it before the first clinic connects anything.
- `PUBLIC_BASE`: the reset link and the OAuth redirect are absolute URLs.
- Mail: either `BOTSTUDIO_SMTP_HOST`, `BOTSTUDIO_SMTP_PORT`, `BOTSTUDIO_SMTP_USER`,
  `BOTSTUDIO_SMTP_PASS`, `BOTSTUDIO_SMTP_FROM` for the platform default, or per-clinic SMTP from the
  settings screen. A domain you control with SPF, DKIM and DMARC is the real gate on deliverability,
  not the provider: Resend, Mailgun, Brevo and Mailjet all speak SMTP.
- Calendar: for the pilot route, nothing in the environment; the clinic supplies the service-account
  JSON and calendar id. For OAuth, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and the redirect URI
  `https://<host>/clinic/integrations/google/callback` registered in the Google project.
- `GOOGLE_OAUTH_TESTING=true` while the app is unverified, so the connect screen tells the truth.

### 9.6 What is not proven here

No Google account and no mail account exist in this environment, so every test runs against a fake:
a capture transport for mail, a local SMTP server for the wire, a registered fake provider for the
calendar interface, and a captured HTTP layer for both Google providers. Real Gmail SMTP delivery, a
real service-account share, and a real OAuth grant can only be proven against Google and a real mail
server. The STARTTLS upgrade is the one line a local fake cannot exercise, because it needs a
certificate.

## 10. Sender avatars

One component draws the sender beside a message: `public/js/avatar.js`. It is served to the browser as
`/assets/js/avatar.js` and re-exported by `src/lib/avatar.js`, so the server-rendered thread and the
live chats cannot disagree about who is who. It is used in the inbox conversation (which is also the
clinic panel's conversation view), the demo chat, and the public chat page.

### 10.1 The three sides

- **Patient.** An uploaded photo if there is one, then the assigned illustration, then the initial on a
  colour chip. The chip colour comes from a fixed palette of eleven tuned hues, never the teal band.
- **Staff.** Same order, but the shape and the fallback colour are the clinic's: a rounded square in the
  accent teal, so a person from the front desk never reads as the bot.
- **Bot.** Always the bot mark. Never a face, never an initial, never a colour chip with a letter. If the
  picture fails to load, an inline mark is drawn instead, so a broken file cannot turn the bot into a person.

### 10.2 What decides which avatar

| Who | Key | Consequence |
| --- | --- | --- |
| Patient | phone, reduced to its last nine digits | `0551234567` and `+966551234567` are the same person |
| Patient with recorded gender | the same key, inside that gender's half of the set | a woman never lands on a bearded face |
| Staff | the staff row id, name as fallback | one receptionist keeps one face |
| Bot | constant | there is only one bot |

The key is hashed with the same small string hash in the browser and on the server. Gender is read from
`customers.gender` and used only when it is actually recorded; nothing infers it from a name.

### 10.3 When it is drawn

On the first message of a run and again whenever the sender changes: a run of three bot replies carries
one avatar. A system line ends the run, so the next speaker is named again. The avatar sits in a fixed
42px gutter on the inline-start edge of the bubble, so it never covers text, the bubbles keep one
straight edge in RTL, and a message without an avatar does not shift the column.

### 10.4 It is decoration, not a portrait

The thread already prints who spoke, so the avatar is `aria-hidden`, has no `alt` text and no tooltip.
Nothing in it may read as a claim about a patient's age, gender or appearance.

### 10.5 The artwork slot is empty on purpose

The first cartoon set was rejected. Until a set is approved the product shows the monogram: the initial
in a tuned chip, with the bot as the only mark. Dropping files into `public/avatars/64/` and
`public/avatars/256/` and filling the arrays in `SET` is the whole change; the rules above do not move.
`public/avatars/README.md` states the filenames and sizes.

Columns the component reads, none of which has a screen yet: `staff_contacts.photo` (an uploaded staff
picture), `customers.gender`. `chat_messages.author` is written for real, on every staff reply.

### 10.6 What is not proven here

No approved artwork set exists, so the illustration branch is tested against a temporary set installed by
the test, not against delivered files. There is no upload screen for a staff photo, and no screen records
a patient's gender. Both are read if present and skipped if not.
