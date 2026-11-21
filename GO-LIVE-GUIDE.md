# GO-LIVE GUIDE — step by step, no technical knowledge needed

**Goal:** your marketplace running 24/7 at its own web address, with escrow working.

**Time:** about 45–60 minutes (plus domain waiting time).
**What you need:** an email address, a bank card for hosting (you can start free — see Step 2).

There is also a file in this workspace called **`thrift-hub-deploy.zip`** — that is
your website, packed and ready. Download it first (click it in the file list, then
Download). You will upload it in Step 1.

---

## STEP 1 — Put the code on GitHub (≈ 10 min)

GitHub is a free code-storage website. Your site's code needs to live there so
Render (Step 2) can pick it up.

1. **Download `thrift-hub-deploy.zip`** from this workspace and **unzip it** on
   your computer. You get a folder called `cri-campus-thrift-hub`.
2. Go to **github.com** → **Sign up** (free) if you don't have an account.
3. Click the **+** icon (top-right) → **New repository**.
4. Repository name: `cri-campus-thrift-hub`. Choose **Private**. Click **Create repository**.
5. On the next page, click the link **"uploading an existing file"**.
6. **Drag everything inside the unzipped folder** into the upload area
   (you can drag the folders `public` and `uploads` too — GitHub keeps structure).
7. Click **Commit changes** and wait for the upload to finish.

---

## STEP 2 — Put the site online with Render (≈ 15 min)

Render is the hosting company — their computers run your website 24/7.
(The CRI RentWell site you liked also runs on Render.)

1. Go to **render.com** → **Get Started** → sign up.
   Easiest: click **Sign in with GitHub** and allow it.
2. On the Dashboard click **New +** (top right) → **Web Service**.
3. Choose **"Build and deploy from a Git repository"** → **Connect** your GitHub
   account → pick **cri-market** → **Connect**.
4. Fill the form exactly like this:

   | Field | What to type |
   |---|---|
   | Name | `cri-campus-thrift-hub` (your free address becomes `cri-campus-thrift-hub.onrender.com`) |
   | Region | **Frankfurt (EU)** — closest to Nigeria |
   | Branch | `master` |
   | Build Command | `npm install` |
   | Start Command | `node server.js` |
   | Instance Type | **Starter ($7/month)** ⚠ see note below |

   > **Important — why Starter and not Free:** the Free plan **wipes your data
   > every time the site restarts** (accounts, items, everything). Free is fine
   > if you just want to *see* it online today; **Starter keeps data forever**.
   > You can start Free and upgrade later with one click — but don't collect
   > real users on Free.

5. Still on that page, open **Advanced** and add these four **Environment Variables**:

   | Key | Value |
   |---|---|
   | `DATA_DIR` | `/opt/data` |
   | `NODE_ENV` | `production` |
   | `ADMIN_EMAIL` | your real email (e.g. `victoretikudike01@gmail.com`) |
   | `ADMIN_PASSWORD` | a strong NEW password — **never** `admin1234` |

6. Still in Advanced → **Add Disk**:
   - Name: `cri-data` · Mount path: `/opt/data` · Size: `1 GB`
   (This is the safe that keeps your users, items and wallets — about $1/month.)
7. Click **Create Web Service**. Wait 3–5 minutes while it builds.
8. When it says **Live** — open the URL at the top (`https://cri-campus-thrift-hub.onrender.com`).
   **Your market is on the internet.** 🎉
9. Sign in with your `ADMIN_EMAIL` + `ADMIN_PASSWORD` and confirm you're in.

---

## STEP 3 — Your own address, e.g. `www.crimarket.com.ng` (optional, ≈ 15 min)

1. Buy a domain from **Whogohost.com** or **Qservers.net** (they charge in ₦).
   A `.com.ng` is cheaper than a `.com` (≈ ₦3,000–8,000/year vs ≈ ₦13,000+/year).
2. In Render: your service → **Settings** → **Custom Domains** → **Add** →
   type your domain.
3. Render shows you one or two **DNS records** (like `cname.cri-campus-thrift-hub.com`).
4. Go to wherever you bought the domain → **DNS settings** → add exactly those
   records.
5. Wait (15 minutes to a few hours). Render installs **HTTPS (the padlock 🔒)
   automatically** — you do nothing.

---

## STEP 4 — First-day checklist (≈ 10 min)

Do these on your live site before telling anyone:

- [ ] Admin sign-in works; there is **no red security banner** (that only appears
      if the default password is still in use)
- [ ] **Admin → Settings**: set your commission rate (currently 10%)
- [ ] Create a throwaway student account → list a test item → book it → pay →
      deliver → confirm → check the wallet + commission moved correctly
- [ ] Delete the test item and test account when done
- [ ] Open the site on your **phone** — the 3D crystals work there too

---

## STEP 5 — Real escrow money with Paystack (when ready)

The site is live, but payments are still "I've paid" declarations. To make real
money move inside the site:

1. Gather: **CAC certificate + RC number**, **your BVN + valid ID**,
   **company bank account** (Classic Resource Innovation Ltd), TIN if you have one.
2. Sign up at **paystack.com** as a business and complete their verification.
3. **Come back and tell me you have your Paystack keys** — I will wire real
   payments into the escrow system that's already built:
   buyer pays on-site → money held at Paystack → buyer confirms →
   payout to the seller's bank account → your commission stays.
4. Cost: about **1.5% + ₦100 per transaction**. No setup or monthly fee.

---

## What it costs (summary)

| Item | Cost | Required? |
|---|---|---|
| GitHub | Free | Yes |
| Render Starter hosting | ~$7/month (≈ ₦11,000) | For real use (Free = demo only) |
| Render disk 1 GB | ~$1/month | For real use |
| Domain `.com.ng` | ≈ ₦3,000–8,000/year | Optional (can use the free `.onrender.com` address) |
| Paystack | Free to set up; ~1.5% + ₦100 per sale | For real payments |

---

## If you get stuck

Tell me the **step number** and what you see on your screen (a screenshot is
perfect) — I'll guide you through it or fix what's wrong.
