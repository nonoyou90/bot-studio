# Security

## Supported versions

The latest tag on `main`. This is a pre-1.0 product: fixes land on `main` and in the next tag.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting on this repository: the Security
tab, then "Report a vulnerability". Include what you did, what happened, and the smallest
reproduction you have.

You can expect an acknowledgement within a few days and a straight answer about whether and when it
will be fixed. There is no bounty.

## What is worth reporting

- A way to read or write another clinic's data: conversations, patients, bookings, invoices.
- A way past the permission table, where a role reaches a screen or a route it should be refused.
- A session or CSRF weakness, or a same-origin check that can be bypassed.
- A webhook accepted without a valid signature.
- Clinic WhatsApp credentials or channel secrets exposed in a response, a log or a backup.
- Path traversal or template injection in the server-rendered screens.

## What is not a vulnerability here

- The demo clinic's published passwords and its sample data. They are public on purpose, exist only
  on the seeded demo, and are wiped on every boot.
- Anything that needs the owner's own machine or a copy of the SQLite file.

## How the app handles the basics

- Passwords are scrypt hashes. The platform owner's password can be set inside the app, and it
  overrides `ADMIN_PASSWORD` from then on.
- A clinic's channel secrets are encrypted with AES-256-GCM and are never shown back on a screen.
- Every route that takes an id in its URL checks that the id belongs to the caller's clinic.
- Webhook deliveries are signature-checked and deduped.
- Sessions are held in the process, so a restart signs everyone out.
