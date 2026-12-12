# CRI Campus Thrift Hub — nationwide v2 go-live guide

This workspace contains the additive redesign of **CRI Campus Thrift Hub**, operated by **Classic Resource Innovation Ltd**. It preserves the existing Supabase data, custom authentication, Paystack/escrow flow, wallet, messaging, admin controls, uploaded media, fraud controls and VICX records.

## Before deployment: apply the database migration

1. Open the existing Supabase project’s SQL Editor.
2. Review and run `SUPABASE_MIGRATION_V2.sql` once.
3. Review and run `SUPABASE_PAYOUTS_MIGRATION.sql` once if the normalized payout workflow is being enabled.
4. Confirm the statements complete without errors before deploying `server.js`.
5. The migrations are additive for the nationwide directory, location fields, Free Corner, I Need It, saves, notifications, rewards, ambassadors, reviews and payout audit state. They do not create fake users, reviews, transactions or statistics.
6. Existing booking commission fields are preserved. If a legacy booking is missing a split, the migration keeps the historical 5% seller-side fallback rather than silently repricing that transaction. New transactions use the buyer's first-three-purchases policy and an exact 2.5% seller commission.
7. The payout migration never changes historical wallet balances, marks a bank transfer successful, or retries a provider request. It adds the records needed to explain legacy wallet credits and to protect new payout requests.

The server uses the Supabase service-role key only on the server. New tables have RLS enabled without permissive anonymous policies; the application accesses them through the existing server-side REST layer.

### Google and Apple sign-in setup

The sign-up modal includes email/password, Google and Apple options. Email works immediately. To activate Google or Apple, enable the provider in Supabase Authentication → Providers, add the provider credentials, and add the production callback URL to Authentication → URL Configuration:

`https://YOUR-CRI-DOMAIN/api/auth/oauth/callback`

The social buttons remain safely disabled until the corresponding provider is enabled. Do not place Google client secrets, Apple private keys or Supabase service-role keys in `public`, GitHub or chat.

### Notification migration

Run `SUPABASE_NOTIFICATIONS_MIGRATION.sql` in the same Supabase project as `SUPABASE_URL` if the full nationwide migration has not yet been applied. It creates the in-app notification centre and the per-user preference column without touching listings, bookings or wallet balances. The full `SUPABASE_MIGRATION_V2.sql` includes the same notification changes and remains the preferred complete migration.

## Support and complaints

The live footer, Terms & Conditions, Privacy policy and `/api/settings` expose the same support contacts:

- **07040755204** — WhatsApp and calls: [call](tel:07040755204) or [open WhatsApp](https://wa.me/2347040755204)
- **classicresourceinnovationltd@gmail.com** — [email support](mailto:classicresourceinnovationltd@gmail.com)

## New policy and product behavior

- Registration, browsing, listing and Free Corner are free.
- The first **three qualifying purchases per buyer are 0% commission**. Purchase four onward carries a **1% buyer commission**.
- Seller commission is fixed at **2.5%** for new marketplace sales; the admin screen confirms the policy rather than changing the rate.
- The server counts durable buyer booking records and snapshots buyer/seller fee amounts on every booking.
- Paystack remains optional until `PAYSTACK_SECRET_KEY` is configured on Render. The UI does not claim that live credentials are connected when they are not.
- Escrow remains buyer-confirmed. With the payout migration applied, buyer confirmation creates a payout request but does not mark the transaction complete; only a provider-confirmed transfer success completes it. Without the migration, the legacy internal-wallet compatibility path remains visible as a wallet credit and is not represented as a bank payout.
- Non-delivery refunds require administrator authorization.
- Delivery and meetup forms accept broad public-campus landmarks only; precise residential addresses must not be entered or exposed.
- VICX disclosure, device/IP/phone activity tracking, admin-only investigations, blacklist/fraud workflow and retention after account deletion remain in place.

## Nationwide v2 features

- Nigerian state, institution and campus directory with COOU and Anambra launch emphasis without restricting other states.
- State/institution/campus registration and marketplace filters.
- Free Corner interest → recipient selection → collection workflow with no commission.
- I Need It requests with budget, broad location, expiry, responses, statuses and notifications.
- CRI Campus Rewards with referral codes, points ledger, configurable catalogue, redemption requests, sharing and server-side audit records.
- Campus ambassador applications, institution/campus assignment, status, target and referral tracking.
- Campus Deals and Hostel Clearance Sales listing types.
- Saved items, notifications, safer seller contact handling and completed-transaction reviews.
- PWA manifest, PNG/SVG icons, standalone metadata, service worker, offline shell, browser install CTA and Android/iPhone instructions. It is an installable website, not an App Store or Play Store publication.

## Render environment variables

Verify these names on the existing Render service before deploy:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD`
- `NODE_ENV=production`

Optional payment variables:

- `PAYSTACK_SECRET_KEY` — server-side Paystack secret only. Never place it in `public`, HTML, JavaScript, a workspace archive, GitHub, chat, or `.env` committed to source control.
- `PAYSTACK_TRANSFERS_ENABLED=true` — explicit opt-in for bank transfers. Leave unset/false until the live account, recipient flow, balance, approvals and webhook have been tested.
- `PAYSTACK_TRANSFER_SOURCE=balance` — the Paystack transfer source used by the server.

The user previously confirmed Test Mode after Render configuration. A new live-payment test still requires the live key to be configured directly in Render; no live key is assumed here. The collection key does not by itself enable seller bank payouts.

## Deployment sequence

1. Keep the current project and real Supabase project; do not replace it with mock data.
2. Apply the SQL migration and verify the new `pricing` setting is `buyerRate: 1`, `sellerRate: 2.5`, `buyerFreePurchases: 3`.
3. Upload the changed `server.js`, the entire `public` folder, `package.json`, `SUPABASE_MIGRATION_V2.sql` and this guide to the existing repository. Do not upload `.env` or `upgrade-backup-*`.
4. Deploy to the existing Render target `cri-campus-thrift-hub-1.onrender.com`.
5. Check logs for `Missing Supabase env vars`, storage errors, or migration errors. Do not continue if the database migration has not completed.
6. Hard-refresh once so the `app.js`, stylesheet and service-worker versions update.

## Acceptance checks after deployment

1. Home page shows only live counts and real latest listings; empty live tables remain empty. The Market page is browseable without an account; sign-in remains required for posting, booking, messaging and offers.
2. Join allows state/institution/campus and optional referral code, shows v2.0 T&C/VICX consent, and preserves normal sign-in.
3. Marketplace filters work for state, institution, campus, Campus Deals, Hostel Clearance Sales and Free Corner.
4. A sale listing shows the buyer tiers — ₦0 fee for the first three purchases, then 1% — and a fixed 2.5% seller fee; a Free Corner listing has no price or commission.
5. Booking totals equal the item price for a buyer within the first three purchases and price plus 1% afterward. Paystack, if configured, verifies the exact server-side amount before the booking becomes paid/escrow.
6. A seller cannot withdraw held funds before buyer confirmation. An overdue refund still requires administrator authorization.
7. In the payout-migration mode, buyer confirmation creates exactly one payout intent, leaves completion pending, and never credits the seller wallet. A verified `transfer.success` is the only success path; duplicate webhooks do not duplicate ledger, item-sale or notification effects.
8. Admin payout monitoring explains the exact legacy case `e25975c2-0bc1-45b0-b7f2-cebf342ad458`: Paystack collection reference `cri_e25975c2-0bc1-45b0-b7f2-cebf342ad458_ec5c58145f`, internal wallet credit of ₦6,000 less ₦150 commission, no withdrawal and no provider transfer record. Do not retry it until the live Paystack transfer history is verified.
9. Free Corner interest, recipient selection and collected status work without a sale booking.
8. I Need It posts, expires, accepts seller responses and creates notifications.
9. Rewards sharing, referral ledger and redemption request are visible; do not invent points or successful events.
10. The ambassador form records an application and the admin can activate/suspend/set a target.
11. Install from Chrome/Android browser menu or Safari’s Share → Add to Home Screen. Confirm the same account/data is used; do not describe this as store publication.
12. Test VICX transparency from Account, admin-only VICX access, fraud reporting, blacklist logic and deletion-retention behavior before inviting users.
13. Confirm static files return ETags and long-lived cache headers only for versioned assets; `/api/*` responses must return `Cache-Control: no-store`.
14. Run a representative concurrent read test against `/api/settings`, `/api/stats` and a public listing route. Watch Supabase latency, 429 responses, memory and error logs; do not call the site production-ready based on a single successful request.
15. Confirm rate limits still reject bursts with HTTP 429 and `Retry-After`, while ordinary browsing remains below the limit. Never cache sessions, payment verification, wallet, fraud or other personalized responses.

## Responsiveness and traffic handling

The server uses a short bounded pricing/directory cache, coalesces concurrent cache misses, parallelizes independent database reads, returns lean listing responses with one cover image, keeps API responses private, and serves static assets from a bounded in-memory cache with ETags and Brotli/gzip negotiation. These are safeguards, not a capacity guarantee: measure the deployed Supabase/Render combination with realistic traffic before increasing limits.

## Paystack collection and seller payout correction

Paystack account approval is not the same as a server secret being configured. When `PAYSTACK_SECRET_KEY` is absent, the server returns a clear configuration message and does not expose a fake checkout. When it is present, the booking flow initializes and verifies the exact NGN total server-side.

Collections and Transfers are separate Paystack capabilities. A seller bank payout requires all of the following:

1. Run `SUPABASE_PAYOUTS_MIGRATION.sql` in the real project.
2. Configure a live Paystack secret directly in Render and enable `PAYSTACK_TRANSFERS_ENABLED=true` only after testing.
3. Set the Paystack dashboard webhook to `https://YOUR-RENDER-DOMAIN/api/paystack/webhook`.
4. Let each seller save a verified recipient through Wallet. Only the Paystack recipient code and masked account details are stored.
5. Confirm that Paystack transfer approvals/OTP settings and Paystack balance are appropriate for the intended operating model.
6. Test `pending`, `success`, `failed`, `reversed`, duplicate-webhook and lost-response cases in Test Mode first, then repeat with a controlled live amount.

The server generates one payout reference per booking, records provider responses, verifies the `x-paystack-signature` HMAC over the raw webhook body, ignores duplicate provider events, and does not retry a non-conclusive request automatically. An administrator must verify the provider status before retrying a failed or unknown payout, and the retry reuses the same reference. The admin control room distinguishes collection paid, escrow held, buyer confirmation, payout queued, provider pending, provider success, provider failure/reversal, legacy wallet credit and unknown state.

Do not mark a seller paid because a buyer clicked confirm, because a wallet ledger entry exists, or because a transfer request returned HTTP 200. Only provider evidence with `data.status=success` can complete the normalized payout. Until the migration and provider prerequisites are ready, the current legacy wallet/withdrawal path remains available for compatibility and is explicitly shown as not being bank-transfer evidence.

## Social poster and invite acceptance checks

1. Publish one normal sale listing and one Free Corner listing with a first photo. Confirm the social-poster studio opens after publication and can also be opened from the owner item page and **My listings**.
2. Switch between **Square post** and **Story format**. Confirm the Canvas preview contains the first photo, title, price or `FREE`, condition, broad campus/institution/state context, CRI branding and a direct item link.
3. Confirm the poster has no seller phone number, email, collection-location text, residential address or precise GPS coordinates. Confirm the safety copy says payment/escrow handling applies where enabled, receipt confirmation controls seller payout, meetups should be public, conversations should stay on-platform, and VICX helps investigate relevant signals without guaranteeing recovery.
4. Test **Download poster**, **Share poster**, **Share on WhatsApp** and **Copy listing link** on a desktop browser and a mobile browser. On browsers without image-file sharing, verify the fallback shares/copies the listing link and the downloaded file remains available.
5. Click **Invite someone to join** from the header and Account page. Verify the existing referral code is used and test native share where available plus WhatsApp, Telegram, Facebook and copy-link fallbacks. Confirm Campus Rewards still has its original referral controls and ledger.
6. Verify poster/invite actions do not change item prices, stored fee splits, escrow state, authentication, VICX endpoints or PWA API caching. After deployment, hard-refresh once and confirm service-worker `cri-shell-v16` serves `app.js?v=36`, `styles.css?v=25` and `nationwide-v2.css?v=5`.

## Authentication acceptance checks

1. Email/password sign-up and sign-in continue to work.
2. Google and Apple buttons are visible in Join and Sign in, but stay disabled until the provider is enabled in Supabase.
3. After enabling a provider, test a new account and an existing account with the same verified email. Confirm the user lands in the same CRI profile and session.
4. Confirm the OAuth callback URL is allow-listed and no provider secret is committed to the repository.

## Notification acceptance checks

1. The bell notification centre shows new messages, bookings, payment-in-escrow updates, delivery/refund changes, offers, Free Corner activity, request responses, reviews, rewards and withdrawal updates.
2. A newly published listing creates an immediate location-matched alert for users who have nearby alerts enabled; users who have not set a location receive the immediate global market alert until they add one.
3. Every message, item, booking, payment, refund, cancellation, offer, Free Corner, payout, I Need It, review, reward and withdrawal event creates an immediate in-app notice; only app announcements and product tips are limited to one digest every 48 hours; browser summaries are optional and limited to one reminder every five minutes.
4. Account → Notification preferences lets a user mute categories, set quiet browser hours and opt into browser summaries. In-app notices remain available in the bell centre.
5. Clicking a notification opens the relevant item, booking, messages or request when that destination exists. Marking one item read does not mark the entire centre read.
