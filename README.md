# CRI Campus Thrift Hub 🛍️

A nationwide Nigerian student marketplace by **CRI — Classic Resource Innovation Ltd**, where students list fairly-used items, give usable items away in Free Corner, post I Need It requests and trade safely across states, institutions and campuses. COOU and Anambra are priority launch communities, not a boundary. Every listing shows a clear price tag and the applicable fee policy.

Built with the CRI RentWell Agency design language (deep greens, mint, rounded cards,
pill badges, blurred sticky header, dark emerald hero).

## Run it

```bash
npm install
node server.js
```

Then open **http://localhost:3000** (set `PORT=...` to change the port). The server uses the small `web-push` dependency for encrypted phone notifications; Supabase and Paystack are accessed server-side over HTTPS.

## Production data and configuration

This production build uses the existing Supabase database, real profiles/listings/bookings, Supabase Storage, server-side sessions, Paystack and VICX. There are no demo credentials in this repository. Configure the administrator through Render environment variables (`ADMIN_EMAIL` and `ADMIN_PASSWORD`) and never commit `.env` or third-party secrets.

Before deploying the nationwide redesign, run `SUPABASE_MIGRATION_V2.sql` in the existing Supabase SQL Editor. If enabling normalized provider payouts, buyer-paid Paystack fees, provider refunds or phone lock-screen notifications, also review and run `SUPABASE_PAYOUTS_MIGRATION.sql`, `SUPABASE_PAYMENTS_FEE_MIGRATION.sql`, `SUPABASE_REFUNDS_MIGRATION.sql` and `SUPABASE_PUSH_NOTIFICATIONS_MIGRATION.sql`; all are additive and do not fabricate or rewrite financial history. The fee migration lets new bookings show the buyer-paid Paystack local collection fee separately while preserving historical totals. The manual gross-up must not be combined with Paystack Dashboard's automatic pass-fees setting. Do not run `seed-items.js` against the production project: the marketplace must not fabricate users, reviews, transactions, statistics or listings.

## Support and complaints

- WhatsApp and calls: **07040755204** — [call](tel:07040755204) or [open WhatsApp](https://wa.me/2347040755204)
- Email: **classicresourceinnovationltd@gmail.com** — [send an email](mailto:classicresourceinnovationltd@gmail.com)

## How the commission works

- Each buyer's **first three qualifying purchases carry a 0% CRI buyer service fee**.
- From purchase four onward, the displayed CRI buyer service fee is **1%**.
- Sellers pay a transparent **2.5% commission** on marketplace sales; the stored booking split is the source of truth for each historical transaction.
- New bookings after `SUPABASE_PAYMENTS_FEE_MIGRATION.sql` display Paystack's local collection fee separately and pass it through transparently to the buyer; the server stores both the CRI order total and the gross provider amount. Channel-specific or account-specific provider pricing must be confirmed before live launch. Historical booking splits are never silently repriced.
- Paystack's current local-fee defaults are configurable in Render and must be confirmed against the provider's current pricing before changing production.
- Registration, browsing, listing and Free Corner are free. Free Corner has no commission.

## Escrow payments (buyer-confirmed release)

Buyer payments move through CRI's buyer-confirmed, escrow-style transaction workflow; Paystack handles collection and provider transfers:

1. **Buyer pays** → the money is **held in escrow**. The seller *sees* the payment but
   **cannot withdraw it**.
2. **Seller delivers** the item and taps *“Mark item as delivered.”*
3. **Buyer confirms receipt** (*“Confirm item received”*) → in the normalized payout mode this creates exactly one seller payout intent and keeps the booking incomplete until the provider confirms the bank transfer. In the pre-migration compatibility mode, the existing server credits the seller's internal CRI wallet; that wallet entry is not evidence of a bank credit.
4. **Provider-confirmed payout** → only verified Paystack `transfer.success` completes the normalized transaction, credits the company commission ledger and marks the item SOLD. Failed, reversed or inconclusive transfers remain visible to administrators and do not silently disappear.
5. **Seller withdraws** from the legacy Wallet page only when using the compatibility path; an administrator must not mark a withdrawal paid without external provider evidence.
6. **Fraud case open?** The escrow **freezes**. If fraud is confirmed, the buyer is
   **refunded the full amount**; if resolved, the payout follows its auditable state.
7. Escrow does **not** auto-release to the seller. The seller's funds remain held until the
   buyer confirms receipt and the provider payout is verified; if delivery fails, only an administrator can authorize the
   non-delivery refund. This preserves the required buyer-confirmed release control.
8. For Paystack-paid bookings, an authorized refund uses a deterministic provider refund reference and remains pending/reviewable until Paystack reports `refund.processed`; CRI does not substitute an internal wallet credit.

## Fraudster location & law-enforcement recovery

- 🌐 **IP/device evidence** — every sign-up/sign-in IP, parsed device and device
  fingerprint are retained in VICX records and case evidence. If an IP-location record
  is available, its broad city/region/country/ISP data is shown to administrators; no
  precise residential address is inferred or exposed.
- 📍 **Precise GPS (optional)** — members can share their device location (browser
  prompt); stored with accuracy and timestamp, disclosed in Terms & Conditions v3.0.
- 🖨 **Law-enforcement report** — every fraud case has a printable evidence file
  (`#/case/:id`, admin) with parties, contacts, devices, fingerprints, IPs with
  locations and coordinates, communication record, amounts and statement — ready to
  hand to the police. The report notes that the ISP can identify the exact subscriber
  upon a lawful request.

## The 24-hour booking rule

When a client (buyer) shows interest in an item:

1. **Book it** — the item is reserved for them for **24 hours** with a live countdown.
   While booked, no other student can book it.
2. **Pay within the window** — the buyer records their payment; the money enters escrow.
3. **Deliver + confirm** — seller marks delivered, buyer confirms receipt, escrow splits
   (see above) and the item gets the official **SOLD seal**.
4. **No payment in 24 hours?** — the booking **expires automatically** and the item is
   **released** for someone else to book.
5. Buyers can cancel (escrow refunds them); sellers can decline before payment.

## VICX — anti-fraud tracking system

**VICX (Verified Identity & Connection eXchange)** protects the market against fraud
and misconduct. Under the Terms & Conditions every member must agree to at sign-up
(v3.0, agree-or-decline), VICX records for every account:

- 📞 the phone number on file
- 🌐 the **IP address** used at sign-up and every sign-in (via `X-Forwarded-For`)
- 💻 the **device and browser** used, plus a persistent **device fingerprint**
  (`X-VICX-Device` header — recognises the same browser across IP changes)
- 🔑 **sign-in / sign-out history, including failed attempts** (a fraud signal)
- 📝 key activity — items posted and bookings made

### Non-delivery fraud (paid but item never delivered)

1. A buyer who has recorded payment can **open a fraud case** ("⚠ Report" on the
   booking or item page).
2. VICX **snapshots the seller's evidence** immediately: phone, email, every IP and
   device ever used, device fingerprints, linked accounts, message counts and the
   seller's last reply time.
3. The snapshot **survives account deletion** — sellers cannot escape by deleting
   their account or stopping answering. Deleting an account is itself recorded.
4. In the admin **VICX console** (nav → VICX), cases appear as red case files with
   the full evidence. Admins can **confirm fraud**, dismiss, or mark resolved.
5. Confirming fraud **suspends the seller** and puts their **devices and IP
   addresses on a permanent blacklist**. If a blacklisted device or IP ever
   returns — even under a brand-new account — VICX raises a 🚨 alert in the event
   trail and flags the account for review.
6. Admins can also suspend/restore any account directly from the console; suspended
   members cannot sign in, and their items cannot be booked.

## Hero design — "Campus Market Loop"

The home hero uses a lightweight, CSS-only editorial visual rather than the removed
crystal/prism animation. Four campus-life nodes — Study kit, Tech desk, Hostel home
and Free Corner — orbit one CRI MARKET LOOP core, with moving route dots that suggest
trusted exchange across Nigerian campuses. It needs no WebGL, Three.js, CDN or image
request, so it stays sharp in the PWA and on low-end student phones.

The rest of the interaction layer remains deliberately restrained: fine-pointer card
tilt, pressed keycap buttons, depth-aware modal entry and the stamped SOLD seal all
turn off or settle when `prefers-reduced-motion` is enabled.

## Nationwide v2 features

- State, institution and campus discovery for universities, polytechnics, colleges of education and other recognised tertiary institutions.
- Installable PWA with manifest, icons, standalone metadata, service worker, offline shell and browser installation guidance.
- Free Corner, I Need It, Campus Deals, Hostel Clearance Sales, saved items and notifications.
- CRI Campus Rewards with referral code/link sharing, points ledger and configurable reward catalogue.
- Campus ambassador applications and referral/transaction tracking.
- Completed-transaction reviews only; broad meetup locations only; precise residential addresses are not exposed.

## Phone lock-screen notifications

CRI uses standard Web Push, so an opted-in member can receive eligible messages on the phone notification centre and lock screen even when the CRI page is closed. These are OS/browser notifications, not WhatsApp or Facebook messages.

1. Apply `SUPABASE_PUSH_NOTIFICATIONS_MIGRATION.sql`.
2. Install the `web-push` dependency and set `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY` and `PUSH_VAPID_SUBJECT` in Render. Generate the pair once with `npx web-push generate-vapid-keys`; keep the private key secret and stable.
3. Over HTTPS, sign in on the phone, open Account → Notification preferences → **Enable phone notifications**, and allow notifications in the browser/phone prompt. Use **Send a test alert** before relying on it.
4. Android Chrome supports this in the browser or installed PWA. On iPhone/iPad, add the site to the Home Screen and open the installed PWA before enabling notifications; iOS support depends on the installed PWA and OS version.
5. Category choices still apply. A separate subscription is stored for each phone/browser, and an expired subscription is disabled rather than retried forever. The in-app notification centre remains the durable record.

If notifications are blocked in the phone's system settings, CRI cannot override that choice. A notification test should use a controlled non-financial event; never use a live payment or transfer as a test.

## Features

- 🔐 Sign up / sign in (scrypt-hashed passwords, HttpOnly session cookies)
- 📜 **Terms & Conditions with agree/decline gate** at sign-up (incl. VICX consent)
- 🛡️ **VICX anti-fraud tracking** — phone, IP, device, sign-in & activity trails
- 🛍️ Browse approved marketplace listings publicly with search, category / condition filters and price sorting; sign-in is required for posting, booking, messaging and offers
- 📸 List items with up to 4 photos (auto-resized in the browser, stored on the server)
- 🗓️ **24-hour booking holds** with live countdowns and automatic expiry
- 💰 **Payment recording + seller confirmation**, with a price/commission/total breakdown
- 🏷️ **Official CRI SOLD seal** stamped on purchased items
- 💬 Built-in messaging between buyers and sellers, with item references
- 📦 "My listings" management (edit price, mark sold, delete)
- 🌙 Light & dark theme
- 🛠️ Admin control room (stats, fixed commission policy, users, items) + VICX console
- 📱 Mobile bottom navigation like the CRI app screens

## Structure

```
cri-campus-thrift-hub/
├── server.js                    # Node HTTP server and server-side Supabase API layer
├── SUPABASE_MIGRATION_V2.sql    # additive nationwide schema migration
├── SUPABASE_PAYOUTS_MIGRATION.sql # normalized payout/audit schema
├── SUPABASE_PAYMENTS_FEE_MIGRATION.sql # buyer-paid collection fee fields
├── SUPABASE_REFUNDS_MIGRATION.sql # provider refund audit fields
├── SUPABASE_PUSH_NOTIFICATIONS_MIGRATION.sql # per-device phone push subscriptions
├── GO-LIVE-GUIDE.md             # migration, Render and acceptance checklist
└── public/
    ├── index.html               # app shell and PWA metadata
    ├── app.js                   # mobile-first marketplace SPA
    ├── styles.css               # core CRI design system
    ├── nationwide-v2.css        # nationwide feature styles
    ├── manifest.webmanifest     # installable website metadata
    ├── sw.js                    # offline shell service worker
    └── icons/                   # PNG/SVG install icons
```

## Backups & data

Production data remains in the existing Supabase project and Supabase Storage. Before
running the migration, retain the existing `upgrade-backup-*` snapshot and use the
Supabase backup/restore controls appropriate for the project. Do not replace the live
project with `data/db.json`, mock data or demo seed records.

## Deploying

Any Node host works (Render, Railway, Fly.io, a VPS…). Start command: `node server.js`.
Set the port via the `PORT` environment variable if the host requires it.

## Social listing posters and invitations

After a sale or Free Corner listing is published, the seller is taken to the listing and the CRI social-poster studio opens automatically. The studio uses the first uploaded photo and supports:

- Square social-post and Story-friendly poster layouts.
- CRI branding, title, price or `FREE`, condition, broad campus/institution/state context and a direct `#/item/<id>` link.
- Accurate safety messaging: escrow/payment handling where enabled, seller payout after buyer receipt confirmation, public-campus meetups, on-platform conversations, and VICX recording relevant signals to help investigate fraud or misconduct.
- `Download poster`, native `Share poster`, `Share on WhatsApp` and `Copy listing link` actions.

Poster rendering is client-side with Canvas. It intentionally never uses a seller phone number, email, collection-location field or precise GPS coordinates. Remote image export depends on the image host permitting browser canvas access; the UI reports an export error rather than claiming a successful share.

Logged-in students can use the prominent **Invite someone to join** control in the header, home quick actions or Account page. It reuses the existing Campus Rewards referral code/link and offers native share when available, with WhatsApp, Telegram, Facebook and copy-link fallbacks. The original Campus Rewards sharing controls remain available.
