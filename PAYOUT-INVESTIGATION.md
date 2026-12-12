# CRI escrow payout investigation

**Case confirmed by the administrator:** `e25975c2-0bc1-45b0-b7f2-cebf342ad458`

## What the live records prove

- Booking status: `released`
- Item price: `NGN 6,000`
- Buyer total: `NGN 6,000`
- Seller commission: `NGN 150`
- Expected seller net: `NGN 5,850`
- Payment verified at: `2026-12-12T02:43:20.341+00:00`
- Buyer confirmation/release at: `2026-12-12T02:50:05.734+00:00`
- Release method: `buyer_confirmed`
- Paystack collection reference found in the VICX audit event: `cri_e25975c2-0bc1-45b0-b7f2-cebf342ad458_ec5c58145f`
- Seller ledger entries: `+NGN 6,000 escrow_release`, then `-NGN 150 seller_commission`
- Seller wallet balance after those entries: `NGN 5,850`
- Withdrawal records: none
- Bank-transfer/payout records: none

The current server therefore stopped at **internal wallet credit**. It did not call Paystack Transfers and it did not create a withdrawal request. The wallet ledger is evidence of internal accounting only; it is not evidence that the seller's bank account was credited.

## Provider-level stopping point

The current workspace `.env` has no `PAYSTACK_SECRET_KEY`, so a read-only Paystack verification call could not be made from this environment. No transfer reference exists in the CRI records to verify. The collection reference above is the exact reference to verify in Paystack Dashboard/API with the live secret key; it is not a transfer reference.

No retry, success marking, refund, wallet reversal, or change to the live financial records was performed.

## Safe correction direction

Paystack Collections and Paystack Transfers are separate flows. A bank payout needs a verified transfer recipient, a unique transfer reference, a transfer request, and final `transfer.success`/`transfer.failed`/`transfer.reversed` evidence. The proposed implementation is deliberately gated:

1. Buyer confirmation creates an auditable payout request and leaves the booking incomplete while the payout is queued or action-required.
2. A Paystack transfer is attempted only when the administrator enables `PAYSTACK_TRANSFERS_ENABLED=true`, a live `PAYSTACK_SECRET_KEY` is configured in Render, and the seller has a Paystack recipient code.
3. Paystack webhooks are accepted only after HMAC SHA-512 signature verification and duplicate-event checks.
4. Failed or non-conclusive payouts remain visible. An administrator can verify the provider status and retry only after the server confirms there is no successful transfer, reusing the same reference where Paystack requires it.
5. The existing wallet/withdrawal path remains available as a legacy compatibility path until the additive payout migration is applied. It is not used as evidence of a bank payout.

`SUPABASE_PAYOUTS_MIGRATION.sql` contains only additive schema changes. It does not delete, reprice, reverse, or overwrite historical transactions.
