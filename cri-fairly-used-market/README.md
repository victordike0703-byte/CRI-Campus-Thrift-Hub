# CRI Campus Thrift Hub 🛍️

A student marketplace by **CRI — Classic Resource Innovation Ltd**, where students list
fairly-used items for sale and others sign in to browse and buy. Every listing shows a
clear **price tag** and the **commission** charged, so there are never any surprises.

Built with the CRI RentWell Agency design language (deep greens, mint, rounded cards,
pill badges, blurred sticky header, dark emerald hero).

## Run it

```bash
node server.js
```

Then open **http://localhost:3000** (set `PORT=...` to change the port).
No installations needed — the server is pure Node.js with zero dependencies.

## Demo accounts

| Account | Email | Password | Role |
|---|---|---|---|
| Market Admin | `admin@cri.ng` | `admin1234` | Admin — set commission rate, view stats |
| Ada Obi | `ada@cri.ng` | `demo1234` | Student seller (textbook, laptop, lamp) |
| Tunde Bello | `tunde@cri.ng` | `demo1234` | Student seller (headphones, sneakers, blender) |

> ⚠️ Change these passwords before using the market for real (Account → Change password).

## How the commission works

- The admin sets one **commission rate** (default **10%**) in the Admin area.
- When a student posts an item, the current rate is stored on the listing.
- Every price display shows three numbers: **Price tag** · **Commission (₦)** · **Buyer pays (total)**.
- Bookings snapshot the price + commission when the hold is placed, so records stay
  accurate even if the rate changes later.

## Escrow payments (buyer-confirmed release)

Buyer payments are protected by escrow, exactly as required for a trusted campus market:

1. **Buyer pays** → the money is **held in escrow**. The seller *sees* the payment but
   **cannot withdraw it**.
2. **Seller delivers** the item and taps *“Mark item as delivered.”*
3. **Buyer confirms receipt** (*“Confirm item received”*) → the escrow splits:
   **₦price → the seller's wallet**, **₦commission → the company account**, and the
   item receives the official **SOLD seal**.
4. **Seller withdraws** from the Wallet page → the admin pays out (Admin → withdrawals).
5. **Fraud case open?** The escrow **freezes**. If fraud is confirmed, the buyer is
   **refunded the full amount**; if resolved, the seller is paid.
6. If the seller delivered but the buyer stays silent for **72 hours**, the escrow
   **auto-releases** to the seller (standard escrow protection).

## Fraudster location & law-enforcement recovery

- 🌐 **IP geolocation** — every sign-up/sign-in IP is resolved to city/region/country/ISP
  (cached in `db.ipLocations`), shown on VICX user cards and case evidence.
- 📍 **Precise GPS (optional)** — members can share their device location (browser
  prompt); stored with accuracy and timestamp, disclosed in T&C v1.2.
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
(v1.1, agree-or-decline), VICX records for every account:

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

## 3D design — "Emerald Crystal Dream"

The hero is a surreal, award-style 3D crystal garden (no CDN needed — Three.js r128
is served locally from `public/vendor/`):

- 💎 **Crystal cluster** — eight faceted glass/chrome crystals (emerald, gold, mint)
  with fresnel rim-glow shells (custom shader), PMREM environment reflections and
  glowing etched marks: ₦, ✓ and ★.
- ✨ **Golden dust** — 340 additive particles drifting around the cluster.
- 🖱 **Interactions** — **drag** to spin (with inertia), **hover** a crystal to make
  it hum brighter and grow, **click/tap** a crystal for an energy burst, and
  **scroll the page** to scatter the cluster — it drifts home when you stop.
- 🃏 **3D card tilt** — item cards, stat cards, wallet cards and how-it-works cards
  tilt in 3D toward the cursor (perspective transform, photo zoom, lifted depth
  shadow). Desktop/fine pointers only — touch devices skip it.
- 🔘 **Keycap buttons** — primary buttons have a pressed 3D edge that clicks down.
- 🪟 **3D modal pop** — dialogs enter with depth (translateZ + rotateX spring).
- 🏷️ **Layered hero** — floating price tags sway in 3D above the scene, and the SOLD
  seal stamps in with a 3D pop.
- ♿ **Accessibility** — users with `prefers-reduced-motion` get the calm, static
  version of everything (no auto-rotation, no tilt, no float).

## Features

- 🔐 Sign up / sign in (scrypt-hashed passwords, HttpOnly session cookies)
- 📜 **Terms & Conditions with agree/decline gate** at sign-up (incl. VICX consent)
- 🛡️ **VICX anti-fraud tracking** — phone, IP, device, sign-in & activity trails
- 🛍️ Browse with search, category / condition filters and price sorting
- 📸 List items with up to 4 photos (auto-resized in the browser, stored on the server)
- 🗓️ **24-hour booking holds** with live countdowns and automatic expiry
- 💰 **Payment recording + seller confirmation**, with a price/commission/total breakdown
- 🏷️ **Official CRI SOLD seal** stamped on purchased items
- 💬 Built-in messaging between buyers and sellers, with item references
- 📦 "My listings" management (edit price, mark sold, delete)
- 🌙 Light & dark theme
- 🛠️ Admin control room (stats, commission rate, users, items) + VICX console
- 📱 Mobile bottom navigation like the CRI app screens

## Structure

```
cri-campus-thrift-hub/
├── server.js          # HTTP server + JSON API (no dependencies)
├── seed-items.js      # seeds demo listings (run once, safe to repeat)
├── data/db.json       # database (users, items, messages, orders, settings)
├── uploads/           # item photos
└── public/            # frontend
    ├── index.html     # app shell
    ├── styles.css     # CRI RentWell-faithful design system
    └── app.js         # SPA (home, market, item, sell, messages, orders…)
```

## Backups & data

All data lives in `data/db.json` and `uploads/`. Copy those two to back the market up.

## Deploying

Any Node host works (Render, Railway, Fly.io, a VPS…). Start command: `node server.js`.
Set the port via the `PORT` environment variable if the host requires it.
