# CRI Campus Thrift Hub — nationwide v2 go-live guide

This workspace contains the additive redesign of **CRI Campus Thrift Hub**, operated by **Classic Resource Innovation Ltd**. It preserves the existing Supabase data, custom authentication, Paystack/escrow flow, wallet, messaging, admin controls, uploaded media, fraud controls and VICX records.

## Before deployment: apply the database migration

1. Open the existing Supabase project’s SQL Editor.
2. Review and run `SUPABASE_MIGRATION_V2.sql` once.
3. Review and run `SUPABASE_PAYOUTS_MIGRATION.sql` once if the normalized payout workflow is being enabled.
4. Review and run `SUPABASE_PAYMENTS_FEE_MIGRATION.sql` once before using buyer-paid Paystack collection fees on new bookings.
5. Review and run `SUPABASE_REFUNDS_MIGRATION.sql` before authorizing provider refunds for Paystack-paid bookings.
6. Review and run `SUPABASE_PUSH_NOTIFICATIONS_MIGRATION.sql` before enabling phone lock-screen notifications.
7. Confirm the statements complete without errors before deploying `server.js`.
8. The migrations are additive for the nationwide directory, location fields, Free Corner, I Need It, saves, notifications, rewards, ambassadors, reviews, payout audit state, buyer-paid collection-fee fields, provider-refund state and per-device Web Push subscriptions. They do not create fake users, reviews, transactions or statistics.
9. Existing booking commission and payment fields are preserved. The fee migration never reprices a historical booking. New bookings store the CRI order total separately from the gross Paystack amount, so the configured collection fee can be displayed and the provider-reported fee can be audited.
10. The payout, refund and push migrations never change historical wallet balances, mark a bank transfer/refund successful, retry a provider request, or send a phone notification by themselves. They add the records needed to explain legacy wallet credits and protect new payout/refund requests.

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
- The first **three qualifying purchases per buyer have a 0% CRI buyer service fee**. Purchase four onward carries the displayed **1% CRI buyer service fee**.
- Seller commission remains a transparent **2.5%** for new marketplace sales; the admin screen confirms the policy rather than changing the rate.
- For new bookings after `SUPABASE_PAYMENTS_FEE_MIGRATION.sql`, Paystack's current local collection fee is grossed up and shown separately to the buyer at checkout. This keeps the seller rate attractive without making CRI absorb collection fees. The server records provider-reported fees and blocks normal escrow progression for a material fee mismatch. Confirm the live account's pricing, channel eligibility and any educational-institution waiver before production.
- The server counts durable buyer booking records and snapshots buyer/seller fee amounts plus the gross provider payment amount on every new booking.
- Paystack remains optional until `PAYSTACK_SECRET_KEY` is configured on Render. The UI does not claim that live credentials are connected when they are not.
- Escrow remains buyer-confirmed. With the payout and fee migrations applied, buyer confirmation creates one payout request but does not mark the transaction complete; only a provider-confirmed transfer success completes it. Without the migration, the legacy internal-wallet compatibility path remains visible as a wallet credit and is not represented as a bank payout.
- Non-delivery refunds require administrator authorization. For Paystack-paid bookings, authorization creates one deterministic provider refund request; CRI does not substitute an internal wallet credit. `refund.pending`, `refund.processing`, `refund.needs-attention`, `refund.failed` and `refund.processed` remain auditable, and only `refund.processed` closes the booking as refunded.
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
- `PAYSTACK_PASS_FEES_TO_BUYER=true` — default; new bookings use CRI's manual gross-up, show the local Paystack collection fee separately and verify the gross amount. Do not also enable Paystack Dashboard "Pass fees to customers" for this manual mode, or the customer may be charged twice.
- `PAYSTACK_COLLECTION_RATE=1.5`, `PAYSTACK_COLLECTION_FLAT=100`, `PAYSTACK_COLLECTION_FLAT_WAIVER_BELOW=2500`, `PAYSTACK_COLLECTION_CAP=2000` — optional provider-fee configuration. Confirm current Paystack pricing before overriding the defaults.

Optional phone lock-screen notification variables:

- `PUSH_VAPID_PUBLIC_KEY` — Web Push public key; safe for the signed-in browser to receive through `/api/push/config`.
- `PUSH_VAPID_PRIVATE_KEY` — Web Push private key; keep only in Render environment variables. Never commit, paste into the frontend, SQL, ZIP or chat.
- `PUSH_VAPID_SUBJECT=mailto:classicresourceinnovationltd@gmail.com` — contact URI required by the Web Push provider.
- Generate a key pair once with `npx web-push generate-vapid-keys`; keep the same pair when redeploying, or every phone will need to subscribe again. Do not use a random pair on every boot.

The phone feature is standard Web Push, not WhatsApp or Facebook delivery. The member must sign in over HTTPS, tap **Enable phone notifications**, grant the browser/OS permission and keep the PWA installed on iPhone. Android Chrome can use the installed PWA or supported browser. If the user blocks notifications in phone settings, CRI cannot override that decision.

The user previously confirmed Test Mode after Render configuration. A new live-payment test still requires the live key to be configured directly in Render; no live key is assumed here. The collection key does not by itself enable seller bank payouts.

### Paystack pricing checkpoint

Reconfirm the merchant's actual dashboard pricing before launch. Paystack's published Nigeria standard local collection price is **1.5% + ₦100**, with the ₦100 waived below ₦2,500 and local fees capped at ₦2,000. Paystack lists different international-card pricing and says account/channel pricing and volume discounts can vary, so the manual gross-up is safe only for the approved local NGN pricing profile. Paystack's published Nigeria balance-transfer fees are **₦10 for transfers up to ₦5,000, ₦25 for ₦5,001–₦50,000 and ₦50 above ₦50,000**; the transfer amount plus the transfer fee must be available in the Paystack balance. These provider rules are not a reason to change any historical record.

References: [Paystack pricing](https://paystack.com/pricing), [Paystack transfer lifecycle](https://paystack.com/docs/transfers/how-transfers-work/), [Paystack refund API](https://paystack.com/docs/api/refund/).

## Deployment sequence

1. Keep the current project and real Supabase project; do not replace it with mock data.
2. Apply the SQL migrations and verify the new `pricing` setting is `buyerRate: 1`, `sellerRate: 2.5`, `buyerFreePurchases: 3`; verify the fee columns exist before enabling buyer-paid processing fees.
3. Upload the changed `server.js`, the entire `public` folder, `package.json`, `SUPABASE_MIGRATION_V2.sql`, `SUPABASE_PAYOUTS_MIGRATION.sql`, `SUPABASE_PAYMENTS_FEE_MIGRATION.sql`, `SUPABASE_REFUNDS_MIGRATION.sql`, `SUPABASE_PUSH_NOTIFICATIONS_MIGRATION.sql` and this guide to the existing repository. Do not upload `.env` or `upgrade-backup-*`.
4. Deploy to the existing Render target `cri-campus-thrift-hub-1.onrender.com`.
5. Check logs for `Missing Supabase env vars`, storage errors, or migration errors. Do not continue if the database migration has not completed.
6. Hard-refresh once so the `app.js`, stylesheet and service-worker versions update.
7. Configure the VAPID variables, restart Render, sign in on a staging/Test Mode phone, tap **Account → Notification preferences → Enable phone notifications**, accept the OS prompt and use **Send a test alert**. Do not use a live payment or live transfer as a notification test.

## Acceptance checks after deployment

1. Home page shows only live counts and real latest listings; empty live tables remain empty. The Market page is browseable without an account; sign-in remains required for posting, booking, messaging and offers.
2. Join allows state/institution/campus and optional referral code, shows v3.0 Terms & Conditions/Privacy/VICX consent, and preserves normal sign-in.
3. Marketplace filters work for state, institution, campus, Campus Deals, Hostel Clearance Sales and Free Corner.
4. A sale listing shows the buyer tiers — 0% CRI service fee for the first three purchases, then 1% — and a fixed 2.5% seller fee; a Free Corner listing has no price or commission.
5. New booking checkout displays the item price, CRI buyer service fee, Paystack collection fee and gross amount charged. The server reserves one payment reference per booking and verifies the exact server-side gross amount before the booking becomes paid/escrow. Existing bookings keep their stored historical amounts.
6. A seller cannot withdraw held funds before buyer confirmation. An overdue refund still requires administrator authorization.
7. In the payout-migration mode, buyer confirmation creates exactly one payout intent, leaves completion pending, and never credits the seller wallet. A verified `transfer.success` is the only success path; duplicate webhooks do not duplicate ledger, item-sale or notification effects.
8. Authorize a Paystack-paid refund in staging and confirm the deterministic refund reference, provider-pending/processed webhooks, duplicate refund webhooks, failed/needs-attention review and no internal-wallet credit. A failed or inconclusive refund cannot be blindly retried; verify the provider reference first. Only `refund.processed` marks the booking refunded.
9. Admin payout monitoring explains the exact legacy case `e25975c2-0bc1-45b0-b7f2-cebf342ad458`: Paystack collection reference `cri_e25975c2-0bc1-45b0-b7f2-cebf342ad458_ec5c58145f`, internal wallet credit of ₦6,000 less ₦150 commission, no withdrawal and no provider transfer record. Do not retry it until the live Paystack transfer history is verified.
10. Free Corner interest, recipient selection and collected status work without a sale booking.
11. I Need It posts, expires, accepts seller responses and creates notifications.
12. Rewards sharing, referral ledger and redemption request are visible; do not invent points or successful events.
13. The ambassador form records an application and the admin can activate/suspend/set a target.
14. Install from Chrome/Android browser menu or Safari’s Share → Add to Home Screen. Confirm the same account/data is used; do not describe this as store publication.
15. Test VICX transparency from Account, admin-only VICX access, fraud reporting, blacklist logic and deletion-retention behavior before inviting users.
16. Confirm static files return ETags and long-lived cache headers only for versioned assets; `/api/*` responses must return `Cache-Control: no-store`.
17. Run a representative concurrent read test against `/api/settings`, `/api/stats` and a public listing route. Watch Supabase latency, 429 responses, memory and error logs; do not call the site production-ready based on a single successful request.
18. Confirm rate limits still reject bursts with HTTP 429 and `Retry-After`, while ordinary browsing remains below the limit. Never cache sessions, payment verification, wallet, fraud or other personalized responses.

## Responsiveness and traffic handling

The server uses a short bounded pricing/directory cache, coalesces concurrent cache misses, parallelizes independent database reads, returns lean listing responses with one cover image, keeps API responses private, and serves static assets from a bounded in-memory cache with ETags and Brotli/gzip negotiation. These are safeguards, not a capacity guarantee: measure the deployed Supabase/Render combination with realistic traffic before increasing limits.

## Paystack collection and seller payout correction

Paystack account approval is not the same as a server secret being configured. When `PAYSTACK_SECRET_KEY` is absent, the server returns a clear configuration message and does not expose a fake checkout. When it is present, the booking flow initializes and verifies the exact NGN total server-side.

Collections and Transfers are separate Paystack capabilities. A seller bank payout requires all of the following:

1. Run `SUPABASE_PAYOUTS_MIGRATION.sql` and `SUPABASE_REFUNDS_MIGRATION.sql` in the real project before enabling normalized payouts/refunds.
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
6. Verify poster/invite actions do not change item prices, stored fee splits, escrow state, authentication, VICX endpoints or PWA API caching. After deployment, hard-refresh once and confirm service-worker `cri-shell-v19` serves `app.js?v=39`, `styles.css?v=26` and `nationwide-v2.css?v=5`.

## Authentication acceptance checks

1. Email/password sign-up and sign-in continue to work.
2. Google and Apple buttons are visible in Join and Sign in, but stay disabled until the provider is enabled in Supabase.
3. After enabling a provider, test a new account and an existing account with the same verified email. Confirm the user lands in the same CRI profile and session.
4. Confirm the OAuth callback URL is allow-listed and no provider secret is committed to the repository.

## Notification acceptance checks

1. The bell notification centre shows new messages, bookings, payment-in-escrow updates, delivery/refund changes, offers, Free Corner activity, request responses, reviews, rewards and withdrawal updates.
2. A newly published listing creates an immediate location-matched alert for users who have nearby alerts enabled; users who have not set a location receive the immediate global market alert until they add one.
3. Every message, item, booking, payment, refund, cancellation, offer, Free Corner, payout, I Need It, review, reward and withdrawal event creates an immediate in-app notice; only app announcements and product tips are limited to one digest every 48 hours; browser summaries are optional and limited to one reminder every five minutes.
4. Account → Notification preferences lets a user mute categories, set quiet browser hours, opt into browser summaries and enable/disable phone lock-screen notifications for the current device. In-app notices remain available in the bell centre.
5. With the app closed or the phone locked, create a controlled non-financial test event and confirm the Web Push notification appears in Android/iOS notification centre, shows the CRI icon/title/body, and opens the correct in-app destination when tapped.
6. Confirm a second phone can subscribe independently, disabling one device does not delete the other device's subscription, and an expired provider subscription is disabled rather than retried forever.
7. Confirm category preferences stop both the in-app record and phone push for that category, while the server remains the audit source for notifications. Do not place VAPID private keys in browser files or logs.
8. Clicking an in-app or phone notification opens the relevant item, booking, messages or request when that destination exists. Marking one item read does not mark the entire centre read.
