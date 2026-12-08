# Bot Studio

A multi-tenant WhatsApp booking and support platform for Gulf clinics. Each clinic gets an Arabic
bot that answers patients, quotes the clinic's own prices, books real appointments, and hands over
to a person when it should. The clinic works from a dashboard; the platform owner runs every clinic
from one console.

The screens are Arabic (RTL) and Latin-digit, because the customers are Arabic-speaking clinics.
This file, the code, and the rest of `docs/` are English, so anyone opening the repo can read it.

![The public site](docs/screenshots/site-home.png)

> **Public demo — not live yet.** The deployment is ready (`render.yaml`, `docs/DEMO.md`) and waiting on
> a hosting account. When it is up, the four links land here: public site, console, clinic dashboard and
> bot, with the demo credentials. Two things about it in advance: it runs on **sample data for a
> fictional clinic**, and the console password is public on purpose, so anything a visitor changes is
> wiped when the service restarts and re-seeds.

---

## Contents

- [What it is](#what-it-is) · [Who it is for](#who-it-is-for) · [The four surfaces](#the-four-surfaces)
- [What happens when a patient writes](#what-happens-when-a-patient-writes)
- [Roles and permissions](#roles-and-permissions) · [Stack](#stack) · [Run it locally](#run-it-locally)
- [Logins](#logins) · [Environment variables](#environment-variables) · [The data model](#the-data-model)
- [How the bot decides](#how-the-bot-decides) · [WhatsApp: today and the real number](#whatsapp-today-and-the-real-number)
- [Architecture](#architecture) · [Screens](#screens) · [Tests](#tests)
- [What is built, what is not](#what-is-built-what-is-not) · [Docs](#docs)

---

## What it is

One Node process and one SQLite file serve the whole platform:

- a **public marketing site** for the product,
- a **platform-owner console** where the operator creates clinics, watches health, manages plans,
  invoices, support tickets and review requests,
- a **clinic dashboard** where the reception team reads conversations, confirms and moves bookings,
  runs the waitlist, edits services, hours and the bot's knowledge,
- a **WhatsApp bot** that talks to patients in Gulf Arabic, answers from the clinic's data, books
  into real slots, and escalates to staff with the context attached.

Every clinic is a tenant. Every row that belongs to a clinic carries `business_id`, and one scope
function decides what a signed-in person can see, so a clinic can never read another clinic's
conversation, patient or booking.

## Who it is for

Small and mid-size clinics in Saudi Arabia and the wider Gulf that take bookings on WhatsApp and
lose messages after hours: dental, dermatology, aesthetics, general practice. The buyer is the
clinic owner; the daily users are reception and the front desk.

The operator (whoever runs the platform) sells access per clinic: create the clinic in the console,
configure its bot, hand over a serial number, and the clinic signs in.

## The four surfaces

| Surface | Who uses it | Starts at |
| --- | --- | --- |
| Public site | a clinic owner deciding whether to sign up | `/` |
| Platform console | the operator of the platform | `/admin` |
| Clinic dashboard | the clinic's owner, reception and staff | `/dashboard`, `/inbox` |
| Bot | patients, on WhatsApp or the web widget | `/webhook/whatsapp`, `/w/<clinic>` |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/admin-overview.png" alt="Platform console overview"><br><sub><b>Platform console</b> — every clinic, its health, and the work waiting for a decision.</sub></td>
<td width="50%"><img src="docs/screenshots/clinic-dashboard.png" alt="Clinic dashboard"><br><sub><b>Clinic dashboard</b> — today's bookings, what came in overnight, what needs a person.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/clinic-inbox.png" alt="Clinic inbox"><br><sub><b>Inbox</b> — conversations that need a human, answered as a human, handed back to the bot when done.</sub></td>
<td><img src="docs/screenshots/clinic-chat-preview.png" alt="Bot preview"><br><sub><b>Bot preview</b> — the clinic can talk to its own bot; the booking it makes is a real booking.</sub></td>
</tr>
</table>

The patient's side of the bot, in the public demo (`/demo`) and inside the clinic's preview, is the
same brain that answers WhatsApp.

## What happens when a patient writes

1. **A message arrives.** WhatsApp Cloud API posts to `/webhook/whatsapp`. The route checks the
   signature header (`X-Hub-Signature-256` for Meta, `X-Webhook-Signature` for the Kapso proxy),
   dedupes the delivery, and finds or creates the conversation for that phone number and clinic.
2. **The brain answers.** `src/lib/ai.js` gives the model the clinic's facts (services and prices,
   doctors, weekly hours, days off, staff numbers, knowledge entries, persona) and 12 tools. The
   model may call up to 5 tools per turn. With no model configured, or if the provider fails,
   `src/lib/bot.js` — a deterministic rule engine — answers instead.
3. **Facts come from the database, never from the model.** Prices, slots and availability are read
   by tools (`get_price`, `get_availability`, `book_slot`, …). The prompt tells the model to never
   state a price it did not get from a tool, and the tests check that it does not.
4. **A booking is a real booking.** `book_slot` runs through `src/lib/booking.js`, which checks the
   doctor's hours, the day off, the service length and existing bookings, and refuses a double
   booking. Inside working hours the booking is confirmed; while the clinic is shut it is stored as
   a **hold** (`pending`) and the patient is told a person will confirm it in the morning.
5. **Staff get the context.** When the bot hands over — or a booking needs confirming — the desk
   gets the conversation, the patient's number, the last messages, and a `wa.me` link back.
6. **The desk answers.** A reply typed in `/inbox` is sent as the clinic, the conversation closes
   when the work is done, and the bot takes the next message again.

The same path serves the web widget (`/w/<clinic-slug>`), the public demo (`/demo`) and the clinic's
own preview (`/chat`).

## Roles and permissions

| Role | Signs in with | Sees | Cannot |
| --- | --- | --- | --- |
| Platform owner | password (`ADMIN_PASSWORD` or the one set in the app) | every clinic, every conversation, plans, invoices, review queue, tickets, backups | — |
| Clinic owner (`owner`) | clinic serial + password | their clinic only: bookings, chats, patients, waitlist, bot, settings, money, team | reach another clinic |
| Reception (`reception`) | clinic serial + password | bookings, chats, patients, waitlist, the bot's daily settings | change prices, hours, team, money, the bot itself |
| Staff (`staff`) | clinic serial + password | bookings and conversations | everything else |
| Client portal | clinic serial + clinic phone | the clinic's own settings, hours, services, bookings | see conversations or patients |

The matrix lives in `src/lib/permissions.js`: one table that both the route guard and the screens
read, so a page and the route behind it cannot disagree. Clinic passwords are scrypt hashes; the
first login proves the clinic's own phone number and sets the password, and the number stops being
a key from then on.

**Known gap (8 December 2026):** the guard is applied to every write and to the money and settings
pages, but a few read-only pages are still reachable by a lower role — a `staff` login can open
`/customers`, `/knowledge` and `/reports`, which the matrix says are reception or owner only. Inside
one clinic, not across clinics. It is listed under [what is not finished](#what-is-built-what-is-not).

## Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Runtime | Node.js 20+ | one process, no build step |
| Web | Express 4 | plain routes and server-rendered HTML |
| Data | SQLite via `better-sqlite3` | one file, no service to run, fast enough for many clinics |
| Sessions | `express-session` (in-process) | one instance; a restart signs everyone out |
| Views | template strings in `src/views/` | no template engine to learn or break |
| Styling | hand-written CSS with tokens | one palette, light and dark, RTL from the start |
| Bot | Gemini / Groq / any OpenAI-compatible model, with a rule engine fallback | free tiers work; the clinic can bring its own key |
| Tests | `node:test` | 695 tests, no framework, no network |

No bundler, no framework, no ORM. `npm install` pulls three dependencies.

## Run it locally

```bash
npm install          # once
npm run seed         # demo clinics, bookings, conversations (about a second)
npm start            # http://localhost:3000
```

`npm run reset` wipes the database and rebuilds it. `bash start.sh` (or `start.bat` on Windows)
does install + seed-if-empty + start in one step.

Requirements: Node 20 or newer. Nothing else. No internet is needed to run the app: the fonts are
embedded and the bot falls back to the rule engine without a model key.

## Logins

After `npm run seed`, the demo clinic is **عيادة الابتسامة** (Riyadh), serial `BS-100001`, phone
`0112345678`.

| Who | How to get in |
| --- | --- |
| Platform owner | `/admin/login` — password `admin123` (change `ADMIN_PASSWORD` in `.env`) |
| Clinic staff, first time | `/inbox/login` with serial `BS-100001` and phone `0112345678`, then set a password |
| Client portal | `/portal/login` with serial `BS-100001` and phone `0112345678` |
| Patient side | `/demo` (no login) or `/chat` (signed-in staff) |

For a demo where each role has its own account, run:

```bash
node scripts/demo-logins.js
```

It creates (or updates) three people on the demo clinic and prints their passwords:
owner, reception and staff. That is what the hosted demo uses, so a visitor can be each role in
turn. Run it twice and nothing changes.

## Environment variables

Everything has a working default; none of these are needed to run the app locally. Copy
`.env.example` to `.env` to set them.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ADMIN_PASSWORD` | `admin123` | the platform owner's password until one is set inside the app |
| `SESSION_SECRET` | a dev value | signs session cookies — set a real one anywhere public |
| `DB_PATH` | `data/botstudio.db` | where the SQLite file lives |
| `PUBLIC_BASE` | — | the public https URL; used to build webhook URLs and links in messages |
| `LLM_PROVIDER` | `rules` | `gemini`, `groq`, `openai`, or empty for the rule engine only |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENAI_API_KEY` | — | the key for that provider |
| `GEMINI_MODEL` / `GROQ_MODEL` / `OPENAI_MODEL` | provider default | which model to call |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | point at any OpenAI-compatible endpoint |
| `LLM_RETRY_MAX_SECONDS` | `20` | how long to wait out a provider rate limit before falling back |
| `META_APP_SECRET` | — | verifies Meta's webhook signature |
| `META_APP_ID`, `META_ES_CONFIG_ID` | — | the embedded-signup flow for connecting a number |
| `CHANNEL_KEY`, `BS_SECRET_KEY` | — | key material for encrypting channel secrets |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | — | Google Calendar per clinic (optional) |
| `OFFSITE_URL`, `OFFSITE_TOKEN` | — | off-site copy of backups (optional) |
| `PAY_PROVIDER`, `PAY_CURRENCY`, `PAY_CALLBACK_URL` | — | online payment rail (not wired to a live provider yet) |
| `VAPID_SUBJECT` | — | web-push identity for browser notifications |
| `TRANSCRIBE_PROVIDER`, `DEEPGRAM_API_KEY`, `WHISPER_MODEL` | — | voice-note transcription |

Every clinic's own WhatsApp credentials are **not** environment variables: they are stored per
clinic, encrypted with AES-256-GCM (`src/lib/crypto.js`), and never shown back on a screen.

## The data model

One SQLite file, 65 tables, schema and migrations in `src/db.js` (`CREATE TABLE IF NOT EXISTS` for
new installs, then additive `ALTER`s — nothing destructive runs automatically).

| Group | Tables | Holds |
| --- | --- | --- |
| Tenancy | `businesses`, `business_hours`, `serials`, `subscriptions`, `subscription_events`, `plans`, `invoices` | the clinic, its hours, its activation code, its plan and money |
| Catalogue | `services`, `doctors`, `doctor_hours`, `days_off`, `staff_contacts` | what the clinic sells, who works when, who is on the team |
| Booking | `bookings`, `booking_events`, `overlap_acks`, `waitlist`, `waitlist_offers`, `nightly_digests` | appointments, their history, the waitlist and its offers |
| Conversations | `chat_sessions`, `chat_messages`, `handoffs`, `customers`, `review_requests` | the patient's thread, the handover to a person, the patient record |
| Bot | `bot_versions`, `knowledge_bases`, `knowledge_entries`, `bot_knowledge`, `personas`, `bot_models`, `assistant_changes` | what the bot knows, how it speaks, every version of it |
| Channels | `channels`, `channel_events`, `integrations`, `api_keys`, `app_keys`, `webhooks`, `webhook_deliveries`, `webhook_hits`, `webhook_seen` | WhatsApp and other channels, their secrets and delivery log |
| Automation | `automations`, `automation_log`, `campaigns`, `campaign_targets`, `opt_outs`, `mail_log`, `mail_queue`, `contact_targets`, `contact_otps` | follow-ups, campaigns, what was sent and who opted out |
| Operations | `notifications`, `notification_*`, `push_subscriptions`, `audit_log`, `backups`, `offsite_copies`, `insight_events`, `insight_decisions`, `tickets`, `ticket_messages`, `password_resets`, `platform_settings`, `site_leads` | the audit trail, notifications, backups, support, the owner's settings |

Conventions: tables plural snake_case, columns singular, every tenant-owned row has `business_id`
with `ON DELETE CASCADE`. Deleting a clinic deletes its data.

## How the bot decides

```
patient message
   → botconfig: is the bot on? which permissions? which persona? outside hours?
   → ai.js: one model turn over the clinic's facts + 12 tools (max 5 steps)
        tools: get_price · list_services · get_availability · get_hours · get_location
               book_slot · reschedule_appointment · cancel_appointment · confirm_appointment
               join_waitlist · handoff_to_human · not_sure
   → no key, provider error, or empty answer → bot.js rule engine answers instead
   → reply sent through the clinic's own channel, logged with the booking it produced
```

Three tiers, chosen per clinic in the bot editor:

1. **Rules only** — no model, no cost, the deterministic engine.
2. **Platform model** — the platform's key, billed by usage.
3. **The clinic's own key** — the clinic plugs in its own OpenAI/Claude-compatible key (and can
   add ElevenLabs for voice later).

The knowledge base, personas and the bot's permissions all feed the prompt: turn a permission off
and its tool disappears from the model's list and its data leaves the prompt.

## WhatsApp: today and the real number

**Today:** sending is simulated. The webhook, the signature check, the send path and the message
templates are all built and tested against Meta's and Kapso's payload shapes, but no clinic has a
live number connected, so messages land in the app's own conversation store instead of a phone.

**What a real number needs**, per clinic:

1. A Meta app with the WhatsApp product and a phone number (the clinic's own, or a number they
   dedicate to the bot). The clinic scans the embedded-signup flow in `/channels/connect`.
2. A permanent access token and the WhatsApp Business Account id, stored per clinic (encrypted).
3. The webhook pointed at `https://<public-host>/webhook/whatsapp` with the verify token and the
   app secret — `PUBLIC_BASE` must be set so the app can show the exact URL to paste.
4. **Approved message templates** for anything sent outside the 24-hour customer-service window
   (confirmations, reminders, review requests). Without them those notices fail and the booking
   stays held until staff act — by design, not by accident.
5. A fixed public https host. A tunnel is fine for a test; a clinic needs a stable address.

The Kapso proxy is supported as an alternative to calling Meta directly (`provider` per channel);
the request and response shapes are Meta's, only the host and auth header differ.

## Architecture

![Architecture](docs/diagrams/architecture.svg)

Full detail — naming rules, the request lifecycle, the security controls, the design system, the
mail and calendar integrations — is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

### Folder map

```
server.js                the only entry point: middleware, routes, boot banner, timers
seed.js                  demo platform data (clinics, bookings, conversations, tickets, serials)
seed-demo.js             one clinic with a realistic single day, for screenshots and tests
scripts/demo-logins.js   one account per role on the demo clinic
start.sh / start.bat     install + seed-if-empty + start
src/
  db.js                  schema + additive migrations, in one place
  store.js               the single database handle
  lib/                   the rules (see below)
  routes/                one file per screen area: read scope → call lib → render
  views/                 layout.js (the shell and shared components), site.js, inbound.js
public/                  CSS (tokens, base, pages, screens, phone, motion), JS, fonts, icons
test/                    one file per area, node:test, no network
docs/                    ARCHITECTURE.md, SCREENS.md, DEMO.md, screenshots/, diagrams/
data/                    the SQLite file (created on first run, git-ignored)
```

The modules worth knowing in `src/lib/`:

| Module | Owns |
| --- | --- |
| `booking.js` | slots, double-booking prevention, holds, cancel/reschedule |
| `bot.js` | the rule engine (intents, replies, the safety net) |
| `ai.js`, `tools.js`, `llm.js`, `model.js` | the model turn, the tools it may call, the provider adapter |
| `crm.js` | conversations, patients, and the tenant isolation rule |
| `staff.js`, `permissions.js` | who is signed in, and what each role may do |
| `whatsapp.js`, `meta-hooks.js`, `kapso-events.js`, `wa-diag.js` | sending, signatures, webhook payloads, connection diagnosis |
| `channels.js`, `crypto.js`, `integrations.js` | channel records, secret encryption, email/calendar connections |
| `plans.js`, `billing.js` (route), `tax.js` | plans, trials, usage limits, invoices |
| `waitlist.js`, `overnight.js`, `nightly.js` | the waitlist, the after-hours window, the morning digest |
| `notifications.js`, `push.js` | the notification centre, escalation, web push |
| `automations.js`, `campaigns.js`, `optout.js` | follow-ups, campaigns, consent |
| `i18n.js` | Arabic/English strings, the Arabic plural rule for every count |
| `security.js`, `password.js`, `ownerPassword.js` | headers, same-origin guard, rate limits, scrypt hashes |

## Screens

64 screenshots from the running app, one line each, grouped by role:
[`docs/SCREENS.md`](docs/SCREENS.md).

They were shot from the build of 8 December 2026. The visual shell is still being reviewed with the
product owner, so expect to re-shoot them after the next design pass — the URLs, roles and flows in
that file will not change.

## Tests

```bash
npm test
```

695 tests across 98 files, `node:test`, no network: booking rules, the rule engine, the model layer
with a stub provider, tenant isolation, permissions, webhook signatures, plans and limits, mail and
calendar, the screens themselves (each page renders and refuses the wrong role), and the acceptance
cases for the booking lifecycle. They run in about 50 seconds.

`npm test` needs nothing but `npm install`. There is no coverage gate and no CI yet.

## What is built, what is not

**Built and tested:** the four surfaces above, multi-tenant isolation, the bot with tools and a
rule-engine fallback, bookings with holds and a waitlist, the inbox and handoff, the bot editor with
versions and knowledge, personas, channels with a connection wizard and diagnosis, automations and
campaigns with opt-out, reports and CSV export, plans/trials/invoices (manual activation), the
notification centre, audit log, backups (local and off-site), the Arabic plural rules, light/dark,
RTL, PWA install.

**Not built yet, honestly:**

- **A live WhatsApp number.** Everything around it exists; no clinic is connected.
- **Approved Meta templates**, so out-of-window notices currently fail and stay held.
- **Online payments.** Invoices are marked paid by hand with a reference.
- **A production deployment.** No public host, no managed database, no backup schedule, no domain.
  See [`docs/DEMO.md`](docs/DEMO.md) for where this is going.
- **Voice calls** (the benchmark product answers phone calls; this one does not).
- **Instagram / Messenger** — listed in the channel log as coming soon.
- **Role-level read gaps** — the permission matrix is enforced on writes and on the money and
  settings pages, but three read-only clinic pages are still open to a lower role (see
  [Roles and permissions](#roles-and-permissions)).
- **The brand name and logo** are placeholders.

## Docs

| File | What it covers |
| --- | --- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | structure, naming rules, request lifecycle, security, design system, integrations |
| [`docs/SCREENS.md`](docs/SCREENS.md) | every screen, with a screenshot and one line each |
| [`docs/DEMO.md`](docs/DEMO.md) | hosting the public demo: options, what it costs, what is needed |
| [`README.ar.md`](README.ar.md) | the earlier Arabic guide (Arabic, written for the product owner) |
| [`README-WINDOWS.md`](README-WINDOWS.md) | running it on Windows, step by step |

## Licence and ownership

Private repository, all rights reserved. Built for the platform's owner; not open source.
