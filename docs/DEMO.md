# The public demo

One set of links you can hand to anyone — a stranger, an investor, a clinic owner —
where the whole platform is visible and works: the public site, the platform console, the clinic
dashboard, and the bot.

**Decision (8 December 2026): a free host, a `*.up.railway.app` address, no domain, and the demo
credentials published.** It costs nothing, needs no card, and the service re-seeds itself on every
boot, so anything a visitor changes is wiped.

**Status: live since 8 December 2026 at <https://web-production-783c0ba2.up.railway.app/>.** Render was the first choice and refused: its
API answers `402 Payment information is required` when a free service is created, so the deploy went
to Railway's free plan, which asks for no card at signup or at deploy.

---

## What the four links are

One deployment serves all four, as paths on the same host:

| Link | Address | Login |
| --- | --- | --- |
| Public site | <https://web-production-783c0ba2.up.railway.app/> | none |
| Platform console | <https://web-production-783c0ba2.up.railway.app/admin/login> | `DemoConsole2026` |
| Clinic dashboard | <https://web-production-783c0ba2.up.railway.app/inbox/login> → `/dashboard` | serial `BS-100001` + `DemoOwner2026` (or `DemoReception2026`, `DemoStaff2026`) |
| Bot | <https://web-production-783c0ba2.up.railway.app/demo> (open demo chat), `/chat` (the clinic's own preview) | none / clinic login |

Those passwords are **demo-only and deliberately public**. They are not anyone's real credentials,
and they exist only on the seeded demo clinic. The client portal takes the serial plus
the clinic's phone number, `0112345678`.

**It sleeps.** On the free plan the service sleeps after 5 to 10 minutes without traffic and wakes on
the next request, so the first click after a quiet spell waits a few seconds. Railway's free plan has
no cron jobs, so the platform cannot keep it warm itself. Two cheap options before sending the link:
open it once yourself a minute before, or point a free uptime monitor at it for the evening and delete
the monitor afterwards (UptimeRobot's free plan is 5-minute checks, 10 monitors, no card). Do not
leave a monitor running for a month: kept awake around the clock, 500 MB of RAM is the whole $5
monthly credit, and when that is spent the service stops until the next cycle.

The patient-facing bot is a chat inside the page. There is no separate WhatsApp number in the demo,
because a number needs a Meta app, a verified business and approved templates (see the README).

## What the app needs from a host

- **Node.js 20 or newer.** No build step, no static site, no serverless functions: one long-running
  process.
- **A writable disk** for the SQLite file. It does not need to be persistent: the app seeds itself on
  boot (`node seed.js --if-empty`), so a container that starts empty comes up with the full demo data.
- **Sessions live in memory**, so one instance only. A restart signs everyone out, which is what a
  demo wants.
- **About 200 MB of RAM** at idle; the demo data adds ~40 MB to the disk.
- **A public https URL**, so cookies are `secure` and the WhatsApp webhook URL is real.

## The demo seed and the logins

```bash
npm run seed                      # the whole demo platform: clinics, doctors, bookings, conversations
node scripts/demo-logins.js       # one account per role on clinic BS-100001
node server.js
```

`scripts/demo-logins.js` prints the three clinic passwords (owner, reception, staff) and takes them
from the environment, so a hosted demo can keep them out of the code:

```
DEMO_OWNER_PASSWORD, DEMO_RECEPTION_PASSWORD, DEMO_STAFF_PASSWORD, ADMIN_PASSWORD
```

## The hosting options, with the vendors' own numbers

Checked against the vendors' pages on 8 December 2026. The demo runs on Railway's free plan; the
other three are here with their numbers, because the choice is worth re-examining.

### 1. Render, free web service — tried first, refused a card

- Free plan, **no card required**; 750 free instance hours per workspace per month.
- **Spins down after 15 minutes** without traffic and takes **about a minute** to wake. Render shows
  a loading page while it does.
- **Ephemeral filesystem**: anything written to disk is lost on redeploy, restart or spin-down. For
  this demo that is the feature that keeps it clean.
- Deploys from a GitHub repo (including a private one) with the `render.yaml` blueprint in this
  repository, and redeploys on push.
- Source: <https://render.com/docs/free>

Cost: **$0**. The catch: the first click after a quiet period waits about a minute, and a visitor's
changes disappear when the service sleeps.

### 2. Railway, free plan — chosen

- Free plan, **no card required**: $5 of usage a month, one project, one replica per service,
  **1 vCPU and 0.5 GB RAM**, 1 GB of ephemeral disk and 0.5 GB of volume.
- Services sleep when idle and wake on the next request, so the first click after a quiet period
  waits, the same trade as Render.
- Deploys from this repository using the `railway.json` in it: it builds the
  `Dockerfile`, runs the same seed, then demo-logins, then server command as the Render blueprint,
  and healthchecks `/`.
- The disk is ephemeral, which is what the demo wants: every boot re-seeds the fictional clinic.
- Sources: <https://railway.com/pricing> and <https://docs.railway.com/reference/pricing/plans>

What a deploy there needs, in the order it is needed:

1. New Project, Deploy from a GitHub repo, and pick this repository. The Railway GitHub app has to be
   allowed on it, the same way Render's was.
2. In the service's Settings, generate a public domain.
3. Set four variables: `ADMIN_PASSWORD=DemoConsole2026`, `SESSION_SECRET` (any long random string),
   `DEMO_MODE=1`, and `PUBLIC_BASE` set to the domain from step 2.
4. Redeploy. The first boot seeds the data, creates the three role logins and starts the server.

### 3. Fly.io, free plan — always on, but a card

- Free plan: **$1 of credit without a card** (7 days), **$5 of usage a month once a card is added**,
  up to 3 Machines.
- The smallest always-on Machine (`shared-cpu-1x`, 256 MB) is **$2.19 per 30 days**; a 1 GB volume is
  $0.15/month. That fits inside the $5 allowance.
- Source: <https://fly.io/docs/about/pricing/>

### 4. Koyeb — not viable for a free demo

New accounts need the Pro plan at $29/month. Source: <https://www.koyeb.com/pricing>.

---

## Publishing the demo, honestly

The console password is public on purpose, so two things follow, and both are part of the deal:

1. **Anyone can change demo data** — including the console password, which would lock everyone out
   until the service is redeployed and comes up on an empty disk. The ephemeral disk, and the seed
   that runs on a fresh boot, are what make that harmless.
2. **The entry point says what it is.** With `DEMO_MODE=1`, `/demo`, the console login and the
   clinic login carry a strip above the form, in Arabic and English, that says the data is sample
   data for a fictional clinic, that changes are wiped when the service restarts, and what to sign in
   with. A visitor reads it before anything else. What the strip says:

   > **عرض تجريبي:** البيانات هنا نموذجية لعيادة وهمية، وأي تغيير يمسح نفسه عند إعادة التشغيل.
   > لوحة المنصة: `/admin/login` بكلمة `DemoConsole2026` · لوحة العيادة: `/inbox/login` بالرقم
   > التسلسلي `BS-100001` وكلمة `DemoOwner2026`.
   >
   > **Demo:** sample data for a fictional clinic; changes are wiped when the service restarts.
   > Console `/admin/login` with `DemoConsole2026` · clinic `/inbox/login` with serial `BS-100001`
   > and `DemoOwner2026`.

   The strip is a route-level notice behind the `DEMO_MODE` flag, so it appears only where the
   service runs as a demo.

## What the deployment runs

`railway.json` builds the `Dockerfile` and runs a command that seeds the demo data, creates the
three role logins, and starts the server:

```
node seed.js --if-empty && node scripts/demo-logins.js && node server.js
```

`render.yaml` in the repository root is the same thing as a Render blueprint, for hosting it there
instead. Environment: `ADMIN_PASSWORD` (`DemoConsole2026`, public on purpose), `SESSION_SECRET` (a
long random string, kept out of the repo), `PUBLIC_BASE` (the service's own https URL), `DEMO_MODE=1`.
No model key, so the demo bot answers with the rule engine and costs nothing to run.

**`CHANNEL_KEY` is not set on the demo, on purpose.** It is the key that encrypts each clinic's own
channel tokens. Without it the app derives one from `SESSION_SECRET`, which is fine on a demo with no
real channel, and the app says so at boot. A real deployment should set it before any clinic's
WhatsApp tokens exist: `src/lib/crypto.js` falls back to `SESSION_SECRET`, so changing that secret
later would leave every stored channel token unreadable.

## Before sending the link to a lot of people

- Open all four links from a fresh browser profile and confirm each one loads, signs in and shows
  data. A link that does not work is worse than no link.
- Re-check the free-tier limits: a demo that sleeps is fine, a demo that hits a monthly hour cap and
  stops is not.
- If a visitor wrecks the sample data, redeploy the service. The disk is ephemeral, so a fresh deploy
  comes up with the seed intact.
