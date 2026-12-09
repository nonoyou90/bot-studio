<div align="center">

# Bot Studio

**Arabic-first WhatsApp booking for Gulf clinics.** A bot that answers patients, quotes the clinic's
own prices and books real appointments, and the dashboard the clinic runs it from.

[![tests](https://img.shields.io/badge/tests-node%3Atest-brightgreen)](#tests)
[![node](https://img.shields.io/badge/node-22.x-339933)](#run-it-locally)
[![license](https://img.shields.io/badge/license-source--available-blue)](LICENSE)
[![release](https://img.shields.io/badge/release-v0.1.0-informational)](https://github.com/nonoyou90/bot-studio/releases)

</div>

![The clinic dashboard: today's bookings, what came in overnight, and what needs a person](docs/screenshots/clinic-dashboard.png)

> **Live demo: <https://web-production-783c0ba2.up.railway.app/>**
>
> One deployment serves all four surfaces on one host, on sample data for a fictional clinic that
> re-seeds itself on every boot, so anything a visitor changes is wiped.
>
> | Surface | Open | Sign in with |
> | --- | --- | --- |
> | Public site | <https://web-production-783c0ba2.up.railway.app/> | nothing |
> | Platform console | <https://web-production-783c0ba2.up.railway.app/admin/login> | `DemoConsole2026` (a password, no username) |
> | Clinic dashboard | <https://web-production-783c0ba2.up.railway.app/inbox/login> | serial `BS-100001`, then `DemoOwner2026` (or `DemoReception2026`, `DemoStaff2026`) |
> | The bot | <https://web-production-783c0ba2.up.railway.app/demo> | nothing, just type a question in the box |
>
> The passwords are demo-only and public on purpose: they exist only on the seeded clinic, and they
> are not anyone's real credentials. On the free plan the service sleeps after a few minutes without
> traffic, so the first click after a quiet spell takes a few seconds.

## Why it exists

A small clinic in Riyadh takes most of its bookings on WhatsApp. After six nobody answers, and the
messages that would have become appointments are gone by morning. The receptionist who does answer
is quoting prices from memory and writing appointments into a paper diary.

Bot Studio gives the clinic a bot that knows its services, prices, doctors and hours, books into real
slots, and hands the conversation to a person the moment it should. The platform owner runs every
clinic from one console.

## What it does

**The bot.** Answers in Gulf Arabic, quotes prices from the clinic's own catalogue, checks the
doctor's hours and the bookings already in the diary, books, reschedules or cancels, offers the
waitlist when a day is full, and escalates to staff with the conversation attached.

**The clinic dashboard.** Today's bookings, an inbox of the conversations that need a human, the
patient record, the waitlist, services, hours, the bot editor with versions and a knowledge base,
reports and CSV export.

**The platform console.** Every clinic with its plan, health and bot status, invoices, serials, the
review queue, support tickets, API keys, backups.

**The plumbing.** One tenant rule that no screen or route can get around, one permission table that
both the routes and the screens read, an audit log, a night digest, Arabic and English with RTL from
the start, light and dark, installable as a PWA.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/clinic-inbox.png" alt="Clinic inbox"><br><sub><b>Inbox</b>: the conversations that need a person, answered as a person, handed back to the bot when the work is done.</sub></td>
<td width="50%"><img src="docs/screenshots/clinic-chat-preview.png" alt="Bot preview"><br><sub><b>Bot preview</b>: the clinic talks to its own bot, and the booking it makes is a real booking.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/admin-businesses.png" alt="Platform console"><br><sub><b>Console</b>: every clinic, its plan, its status and how its bot is doing.</sub></td>
<td><img src="docs/screenshots/site-home.png" alt="Public site"><br><sub><b>Public site</b>: where a clinic owner decides to sign up.</sub></td>
</tr>
</table>

Every screen, one line each, in [`docs/SCREENS.md`](docs/SCREENS.md).

## Where the project is

**Working today.** The bot answers, quotes from the clinic's own catalogue and books real slots, over
WhatsApp payloads and in the web widget. The clinic dashboard runs the day: bookings, the inbox and
the handoff, patients, the waitlist, hours, the bot editor. The console runs every clinic: plans,
invoices, serials, tickets, backups. Tenant isolation and the permission table are enforced on every
route, not only in the navigation.

**Not built yet.** No clinic is on a live WhatsApp number, so sending is simulated and messages stay
in the app's own store. Meta message templates are not approved, so a notice outside the 24-hour
window fails and the booking stays held until staff act. Invoices are marked paid by hand, with a
reference. The demo above is the only host: it runs on the free plan against sample data, so it sleeps
when idle and keeps nothing a visitor does. No voice calls, and no Instagram or Messenger. The brand
name and the logo are placeholders.

**Next, in this order.**

1. A clinic's own WhatsApp number connected, and the message templates approved.
2. Online payments, and a managed database behind the app.
3. Screenshots re-shot against the deployed build, once the visual shell is signed off.
4. Voice calls.

This block belongs to the pull request that changes it: if a line here stops being true, the same
commit fixes it. If it outgrows a screen it moves to `docs/STATUS.md` and the README keeps a summary.

## Architecture

![Architecture](docs/diagrams/architecture.svg)

One Node process, one SQLite file, server-rendered HTML. No bundler, no ORM, no template engine.
Every row that belongs to a clinic carries `business_id`, and a single scope function decides what a
signed-in person may see, so a hand-written URL cannot reach another clinic's data.

<details>
<summary>Folder map</summary>

```
server.js                the only entry point: middleware, routes, boot banner, timers
seed.js                  demo platform data: clinics, bookings, conversations, tickets, serials
seed-demo.js             one clinic with a realistic single day, for screenshots and tests
scripts/demo-logins.js   one account per role on the demo clinic
src/db.js                schema and additive migrations, in one place
src/store.js             the single database handle
src/lib/                 the rules: booking, bot, ai, crm, permissions, whatsapp, plans, ...
src/routes/              one file per screen area: read scope, call lib, render
src/views/               the shell, the shared components, the templates
public/                  CSS with tokens, JS, embedded fonts, icons
test/                    one file per area, node:test, no network
docs/                    ARCHITECTURE.md, SCREENS.md, DEMO.md, screenshots/, diagrams/
```

</details>

Naming rules, the request lifecycle, the security controls and the design system:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Run it locally

```bash
npm install     # once
npm run seed    # demo clinics, bookings and conversations
npm start       # http://localhost:3000
```

Node 20 or newer, and nothing else. No internet needed: the fonts are embedded, and the bot falls
back to its rule engine when no model key is set. `npm run reset` wipes the database and rebuilds it.

Sign in at `/admin/login` with `admin123`, or as the clinic with serial `BS-100001` and phone
`0112345678`. `node scripts/demo-logins.js` turns that phone key into one password per role
(`DemoOwner2026`, `DemoReception2026`, `DemoStaff2026`), which is what the hosted demo uses.

## Reference

<details>
<summary>Roles and permissions</summary>

| Role | Signs in with | Sees | Cannot |
| --- | --- | --- | --- |
| Platform owner | password (`ADMIN_PASSWORD`, or the one set in the app) | every clinic, every conversation, plans, invoices, the review queue, tickets, backups | nothing is out of scope |
| Clinic owner (`owner`) | clinic serial and password | their clinic: bookings, chats, patients, waitlist, bot, settings, money, team | reach another clinic |
| Reception (`reception`) | clinic serial and password | bookings, chats, patients, waitlist, the bot's daily settings | change prices, hours, team, money, or the bot itself |
| Staff (`staff`) | clinic serial and password | bookings and conversations | everything else |
| Client portal | clinic serial and phone | the clinic's settings, hours, services, bookings | see conversations or patients |

The matrix is one table in `src/lib/permissions.js`, and both the route guard and the screens read
it, so a page and the route behind it cannot disagree. A `staff` login that opens `/customers`,
`/knowledge` or `/reports` is refused with 403.

</details>

<details>
<summary>Environment variables</summary>

Everything has a working default, and none of these are needed to run the app locally. Copy
`.env.example` to `.env` to set them.

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ADMIN_PASSWORD` | `admin123` | the platform owner's password until one is set in the app |
| `SESSION_SECRET` | a dev value | signs session cookies; set a real one anywhere public |
| `DB_PATH` | `data/botstudio.db` | where the SQLite file lives |
| `PUBLIC_BASE` | none | the public https address, used to build webhook URLs and links |
| `DEMO_MODE` | off | set `1` to show the demo strip with the sample logins on the demo surfaces |
| `LLM_PROVIDER` | rules | `gemini`, `groq`, `openai`, or empty for the rule engine only |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY` | none | the key for that provider |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | point at any OpenAI-compatible endpoint |
| `LLM_RETRY_MAX_SECONDS` | `20` | how long to wait out a provider rate limit before falling back |
| `META_APP_SECRET` | none | verifies Meta's webhook signature |
| `META_APP_ID`, `META_ES_CONFIG_ID` | none | the embedded signup that connects a number |
| `CHANNEL_KEY`, `BS_SECRET_KEY` | none | key material for encrypting channel secrets |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | none | Google Calendar per clinic |
| `OFFSITE_URL`, `OFFSITE_TOKEN` | none | off-site copy of backups |
| `PAY_PROVIDER`, `PAY_CURRENCY`, `PAY_CALLBACK_URL` | none | the payment rail, not wired to a live provider yet |
| `VAPID_SUBJECT` | none | web push identity for browser notifications |
| `TRANSCRIBE_PROVIDER`, `DEEPGRAM_API_KEY`, `WHISPER_MODEL` | none | voice-note transcription |

A clinic's own WhatsApp credentials are not environment variables. They are stored per clinic,
encrypted with AES-256-GCM, and never shown back on a screen.

</details>

<details>
<summary>The data model</summary>

One SQLite file, 65 tables, schema and migrations in `src/db.js`. New installs get
`CREATE TABLE IF NOT EXISTS`; after that, only additive `ALTER`s run.

| Group | Holds |
| --- | --- |
| Tenancy | the clinic, its hours, its activation serial, its plan and money |
| Catalogue | services, doctors, their hours, days off, the team |
| Booking | appointments and their history, the waitlist and its offers, the night digest |
| Conversations | the patient's thread, the handoff to a person, the patient record, review requests |
| Bot | what the bot knows, how it speaks, and every version of it |
| Channels | WhatsApp and other channels, their secrets, the delivery log |
| Automation | follow-ups, campaigns, what was sent, who opted out |
| Operations | notifications, audit trail, backups, support tickets, the owner's settings |

Conventions: tables plural snake_case, columns singular, and every tenant-owned row carries
`business_id` with `ON DELETE CASCADE`. Deleting a clinic deletes its data.

</details>

<details>
<summary>How the bot decides</summary>

```
patient message
   -> botconfig: is the bot on? which permissions? which persona? is the clinic open?
   -> ai.js: one model turn over the clinic's facts and 12 tools, at most 5 steps
        get_price, list_services, get_availability, get_hours, get_location,
        book_slot, reschedule_appointment, cancel_appointment, confirm_appointment,
        join_waitlist, handoff_to_human, not_sure
   -> no key, provider error, or an empty answer: bot.js rule engine answers instead
   -> the reply goes out on the clinic's own channel, logged with the booking it produced
```

Prices, slots and availability are read by tools, never stated by the model, and the tests check
that. A booking goes through `src/lib/booking.js`, which checks the doctor's hours, the day off, the
service length and the bookings already there, and refuses a double booking. Inside working hours it
is confirmed; while the clinic is shut it is stored as a hold and the patient is told a person will
confirm it in the morning.

</details>

## Tests

```bash
npm test
```

The whole suite runs with `node:test`, no framework and no network, in about a minute: one file per
area under `test/`. They cover the booking rules, the rule engine, the model layer against a stub provider, tenant isolation,
the permission table, webhook signatures, plans and limits, mail and calendar, every screen (it
renders, and it refuses the wrong role), and the acceptance cases for the booking lifecycle. The workflow that runs them on every push and pull
request is written and parked at `docs/ci-workflow.yml`: it moves to `.github/workflows/` when the
repository owner adds it, because the token that prepared this repo may not write workflow files.

## Docs

| File | What it covers |
| --- | --- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | structure, naming rules, request lifecycle, security, design system, integrations |
| [`docs/SCREENS.md`](docs/SCREENS.md) | every screen, with a screenshot and one line each |
| [`docs/DEMO.md`](docs/DEMO.md) | the live demo: the four links, the logins, and how the free host sleeps |
| [`CHANGELOG.md`](CHANGELOG.md) | what changed in each version |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | how to work on the code, and the rules that are not negotiable |
| [`SECURITY.md`](SECURITY.md) | reporting a vulnerability privately |
| [`README.ar.md`](README.ar.md) | the earlier Arabic guide, kept as it was written, with the Windows steps |
| [`README-WINDOWS.md`](README-WINDOWS.md) | running it on Windows, step by step |

## Licence

Source-available, all rights reserved. You may read it, clone it and run it to evaluate it. No
commercial use and no redistribution. See [LICENSE](LICENSE).
