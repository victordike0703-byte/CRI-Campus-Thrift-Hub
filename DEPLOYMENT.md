# Going live — CRI Campus Thrift Hub

Two separate things are needed:

1. **Hosting** — so the website is publicly reachable (currently it lives in a
   private sandbox that sleeps when idle).
2. **A payment gateway** — so real money actually moves. The escrow *logic* is
   already built and tested; what's missing is connecting it to a bank/PSP.

---

## Step 1 — Get the website active (public hosting)

Recommended: **Render.com** (the same platform the CRI RentWell site uses).

| What | Cost | Notes |
|---|---|---|
| Render Web Service (Node) | free tier, or ~$7/month for always-on | free tier sleeps after 15 min idle (slow first load) |
| Render persistent disk | ~$1/month per GB | keeps `data/db.json` across restarts |
| Domain (e.g. `crimarket.com.ng`) | ~₦3,000–₦15,000/year | Whogohost, Qservers, or Namecheap; point it at Render |

Setup (about 1 hour):

1. Push this folder to a GitHub repository (a git repo is already initialised —
   `git remote add origin <url>` then `git push -u origin master`).
2. In Render: **New → Web Service** → connect the repo.
   - Build command: `npm install`
   - Start command: `node server.js`
   - Add a **persistent disk** mounted at `/opt/data`.
3. Set **Environment variables** in Render:

   | Variable | Value | Why |
   |---|---|---|
   | `DATA_DIR` | `/opt/data` | database + backups live on the persistent disk |
   | `NODE_ENV` | `production` | production mode |
   | `ADMIN_EMAIL` | your real admin email | first boot creates ONLY this admin — no demo accounts |
   | `ADMIN_PASSWORD` | a strong password | ⚠ do NOT keep `admin1234` |

4. Add the domain in Render settings → DNS → done. HTTPS is automatic.

---

## Security hardening (already built in)

The app ships with a hardened server — no extra setup needed:

- 🔑 **Passwords**: scrypt hashing with per-user random salts
- 🚦 **Rate limiting**: 12 auth attempts / 5 min per IP, 240 API calls / min —
  brute-force and denial-of-service style floods get HTTP 429
- 🔒 **Account lockout**: 8 failed sign-ins locks the account for 15 minutes
  (even with the correct password)
- 🍪 **Cookies**: HttpOnly + SameSite=Lax, and the **Secure** flag turns itself
  on automatically behind HTTPS (Render)
- 🛡️ **Security headers** on every response: Content-Security-Policy,
  X-Frame-Options (clickjacking), nosniff, Referrer-Policy, Permissions-Policy
- 📁 **Path traversal protection** on all file serving (`/public`, `/uploads`)
- 🖼️ **Upload validation**: declared image type must match the file's magic
  bytes — no scripts disguised as photos
- 💾 **Automatic backups**: the database is backed up on every boot and daily,
  keeping the last 14 copies in `data/backups/`
- 🔤 **Self-hosted fonts**: Inter is served locally — zero third-party CDN
  requests (faster in Nigeria, nothing to intercept)
- ⚠️ **Default-password alarm**: if the admin password is still the factory
  default, the server logs a warning and the admin dashboard shows a red banner
- 🧾 **Password policy**: new signups require 8+ characters

> Note on IP handling: the server reads the *last* `X-Forwarded-For` entry,
> which is the one appended by your trusted proxy (Render). If you ever deploy
> on a bare server **without** a reverse proxy, be aware clients can spoof
> that header — the per-account lockout still protects you either way.


> The app is pure Node.js with zero native dependencies, so it also runs on
> Railway, Fly.io, or any VPS (DigitalOcean/Hetzner) if you prefer.

---

## Step 2 — Make escrow work with REAL money

Right now the flow works but payment is *declared* ("I've paid via transfer"),
not *verified*. For real money you need a licensed Nigerian payment provider.

Recommended: **Paystack** (or Flutterwave — both similar).

**What you need to open the business account:**
- CAC certificate + RC number for Classic Resource Innovation Ltd
- Director's BVN + valid ID
- Business bank account (in the company name)
- TIN

**How it plugs into the escrow you already have:**

| Today (manual) | After gateway (automated) |
|---|---|
| Buyer transfers to company bank, clicks "I've paid" | Buyer pays by card/USSD/transfer **inside the site** — Paystack confirms the payment automatically (webhook) |
| Escrow is a record in the wallet ledger | Money sits **in your Paystack account** — that is the escrow holding |
| Admin pays seller from company account, clicks "mark paid" | Payout to seller's bank account via **Paystack Transfers** — one click, still with admin approval |
| Commission tracked in the ledger | Commission = what stays in the Paystack account after payouts |

Costs: Paystack/Flutterwave charge roughly **1.5% + ₦100 per transaction**
(local NGN). No setup or monthly fees.

**Seller onboarding:** each seller adds bank account number + bank + BVN
(needed for payout KYC) — this extends the existing Wallet page.

**Legal note:** because the money is held by the licensed PSP (Paystack) and
split on your instruction, you are operating a marketplace split, not holding
deposits yourself — this is how Nigerian marketplaces normally structure it.
Have a lawyer review the T&C when volume grows.

---

## Step 3 — Later, when traffic grows

- Move from `db.json` to **Supabase (PostgreSQL)** — free tier is generous
  (already connected to this workspace).
- Add daily `db.json` backups (the file is the whole business — back it up).
- Rate limiting + a proper session secret in environment variables.

---

## What the developer (or Arena) needs from you

1. Go-ahead + the GitHub repo created → app deployed same day.
2. Paystack/Flutterwave **API keys** (test keys first, then live) → gateway
   integration is roughly a day of work on the existing escrow engine.
