-- CRI Campus Thrift Hub — buyer-paid processor-fee migration
--
-- Additive only. Run once in the SAME Supabase project used by SUPABASE_URL.
-- Existing bookings are not repriced and historical payment amounts are not
-- rewritten. New bookings store the order total separately from the gross
-- Paystack amount charged to the buyer.
--
-- The application defaults to Nigeria's current Paystack local-fee model of
-- 1.5% + NGN 100 (with the documented small-payment waiver/cap). Confirm the
-- current rate with Paystack before changing production configuration.

alter table public.bookings add column if not exists payment_amount bigint default null;
alter table public.bookings add column if not exists payment_fee bigint default 0;
alter table public.bookings add column if not exists payment_fee_model text default null;
alter table public.bookings add column if not exists payment_fee_rate numeric default null;

create index if not exists idx_bookings_payment_amount
  on public.bookings(payment_amount, updated_at desc);

comment on column public.bookings.payment_amount is
  'Gross Paystack amount charged to the buyer; null on legacy bookings.';
comment on column public.bookings.payment_fee is
  'Processor fee passed through to the buyer for this booking; does not reprice the order total.';
comment on column public.bookings.payment_fee_model is
  'Fee model used for the booking, for example buyer_pass_through.';
comment on column public.bookings.payment_fee_rate is
  'Configured Paystack collection percentage used when the booking was created.';
