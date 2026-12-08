# The public demo

The product owner wants one set of links he can hand to anyone — a stranger, an investor, a clinic
owner — where the whole platform is visible and works: the public site, the platform console, the
clinic dashboard, and the bot. This file records where that can be hosted, what it costs, and what
is needed to finish it.

**Status on 8 December 2026: not deployed yet.** Everything below the "What the app needs" heading
is ready in the repo (a demo seed, per-role logins, a Render blueprint, a Dockerfile). What is
missing is a hosting account, which belongs to the product owner.

---

## What the four links are

One deployment serves all four. They are paths on the same host:

| Link | Path | Login |
| --- | --- | --- |
| Public site | `/` | none |
| Platform console | `/admin/login` | the owner password |
| Clinic dashboard | `/inbox/login` then `/dashboard` | clinic serial + password |
| Bot | `/demo` (public demo chat), `/chat` (the clinic's own preview) | none / clinic login |

The patient-facing bot is a chat inside the page; there is no separate WhatsApp number in the demo
because a number needs a Meta app, a verified business and approved templates (see the README).

## What the app needs from a host

- **Node.js 20 or newer.** No build step, no static site, no serverless functions: one long-running
  process.
- **A writable disk** for the SQLite file. It does not need to be a persistent disk: the app seeds
  itself on boot (`node seed.js --if-empty`), so a container that starts empty comes up with the
  full demo data.
- **Sessions live in memory**, so one instance only. A restart signs everyone out, which is fine
  for a demo.
- **About 200 MB of RAM** at idle; the demo data adds ~40 MB to the disk.
- **A public https URL**, so cookies are `secure` and the WhatsApp webhook URL is real.

## The demo seed and the logins

```bash
npm run seed                      # 10 clinics, ~1,800 bookings, ~1,100 conversations
node scripts/demo-logins.js       # one account per role on clinic BS-100001
node server.js
```

`scripts/demo-logins.js` prints the three clinic passwords (owner, reception, staff) and can take
them from the environment, so a hosted demo can keep them out of the repository:

```
DEMO_OWNER_PASSWORD, DEMO_RECEPTION_PASSWORD, DEMO_STAFF_PASSWORD, ADMIN_PASSWORD
```

## Options, with the vendor's own numbers

Checked against the vendors' pages on 8 December 2026.

### 1. Render, free web service — recommended

- Free plan, **no card required**; 750 free instance hours per workspace per month.
- **Spins down after 15 minutes** without traffic and takes **about a minute** to wake. Render shows
  a loading page while it does.
- **Ephemeral filesystem**: anything written to disk is lost on redeploy, restart or spin-down. For
  this demo that is a feature — every visitor gets the same clean clinic.
- Deploys from a GitHub repo (including a private one) with a `render.yaml` blueprint, and
  redeploys on push.
- Source: <https://render.com/docs/free>

Cost: **$0**. The catch: the first click after a quiet period waits ~1 minute, and a visitor's
changes disappear when the service sleeps.

### 2. Railway, free plan — if the demo's data should survive

- Free plan, **no card required**: $5 of usage a month, 1 project with up to 3 services, 0.5 vCPU
  and 0.5 GB RAM per service, **0.5 GB of volume storage**.
- Services sleep after 5–10 minutes without outbound traffic and wake on the next request.
- Source: <https://railway.com/pricing>

Cost: **$0** within the credits. A volume means the seeded data and anything a visitor changes
survives a sleep, which is closer to a real product but also means a visitor can leave the demo in a
mess for the next person.

### 3. Fly.io, free plan — always on, but a card

- Free plan: **$1 of credit without a card** (7 days), **$5 of usage a month once a card is added**,
  up to 3 Machines.
- The smallest always-on Machine (`shared-cpu-1x`, 256 MB) is **$2.19 per 30 days**; a 1 GB volume
  is $0.15/month. That fits inside the $5 allowance.
- Source: <https://fly.io/docs/about/pricing/>

Cost: **$0 inside the allowance, but a card must be on file**, so this is a decision for the product
owner, not something to do on his behalf.

### 4. Koyeb — not viable for a free demo

New accounts need the Pro plan at $29/month. Source: <https://www.koyeb.com/pricing>.

---

## What is needed from the product owner

1. **A Render account** (free, no card) created by signing in with his GitHub account — the same
   `nonoyou90` account that owns this repository.
2. **Permission for Render to read the private repo** `nonoyou90/bot-studio`: install the Render
   GitHub app on that one repository when Render asks.
3. **A Render API key** (Account Settings → API Keys), given to us through the vault link, so the
   service, its environment and the first deploy can be created without him clicking through
   screens. Without the key, he can deploy from the blueprint in five clicks and we verify the four
   links afterwards.
4. **A decision on the console password.** A demo where the console opens is a demo where any
   visitor can change demo data — and could change the owner password, which would lock everyone
   out until the service restarts and re-seeds. Options:
   - publish a demo-only console password and accept that data resets (my recommendation), or
   - keep the console closed and show it in screenshots only, or
   - pay for a small always-on host and add a read-only demo mode in the app (a code change, not a
     hosting one).
5. **Optional: a domain.** Not required — `something.onrender.com` is free and works. A domain is
   ~$10–15 a year and only worth it once the brand name is decided.

Nothing here spends money. If a host asks for a card, we stop and ask.

## What the deployment will run

`render.yaml` in the repository root is the blueprint: a free Node web service, `npm ci` to build,
and a start command that seeds the demo data, creates the three role logins, and starts the server:

```
node seed.js --if-empty && node scripts/demo-logins.js && node server.js
```

Environment: `ADMIN_PASSWORD` (set in the dashboard, never in the repo), `SESSION_SECRET`
(generated), `PUBLIC_BASE` (the service's own https URL), and nothing else — no model key, so the
demo bot answers with the rule engine and costs nothing to run.

## After it is live

- Open all four links from a fresh browser profile and confirm each one loads, signs in and shows
  data. A link that does not work is worse than no link.
- Put the four links at the top of the README, with the demo passwords, and say plainly that the
  data is fake and resets.
- Re-shoot `docs/screenshots/` against the deployed build once the visual shell is signed off.
- Re-check the free-tier limits before publishing the link widely: a demo that sleeps is fine, a
  demo that hits a monthly hour cap and stops is not.
