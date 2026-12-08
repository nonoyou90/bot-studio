# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-08

The first tagged version. What exists today:

### Added

- Arabic (RTL) WhatsApp booking and support bot for clinics, with a deterministic rule engine and an
  optional model layer (Gemini, Groq, or any OpenAI-compatible endpoint) over the clinic's own facts
  and twelve tools.
- Clinic dashboard: today's bookings, inbox and handoff, patient records, waitlist, services,
  doctors and hours, bot editor with versions and a knowledge base, personas, reports and CSV export.
- Platform console: every clinic with its plan and health, invoices, serials, review queue, support
  tickets, API keys, backups, and the platform owner's settings.
- Multi-tenant isolation behind one scope rule, one permission table shared by routes and screens,
  an audit log, a night digest, and per-role demo logins.
- Channels: WhatsApp Cloud API and the Kapso proxy, signature checks, a connection wizard and
  diagnosis, per-clinic encrypted secrets.
- Automations, campaigns and opt-out, notifications with web push, Google Calendar and mail
  integrations, backups (local and off-site).
- Arabic and English strings with RTL from the start, light and dark themes, installable as a PWA.
- 705 tests across 100 files with `node:test`; the CI workflow is ready in `docs/ci-workflow.yml`,
  waiting on the owner to add it to `.github/workflows/`.

### Known limits

- No clinic has a live WhatsApp number connected, so sending is simulated and messages stay in the
  app's own store. Meta message templates are not approved yet, so notices outside the 24-hour window
  fail and the booking stays held.
- Invoices are marked paid by hand. There is no online payment rail yet.
- No production host. The demo blueprint is in `render.yaml` and `docs/DEMO.md`.
