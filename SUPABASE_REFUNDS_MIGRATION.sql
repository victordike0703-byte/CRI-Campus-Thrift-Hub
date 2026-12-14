-- CRI Campus Thrift Hub — provider refund audit migration
--
-- Additive only. Run this in the same Supabase project as SUPABASE_URL after
-- reviewing it in staging. It does not issue refunds, rewrite booking history,
-- or credit a wallet. The server uses these fields to reconcile Paystack's
-- queued refund lifecycle and keeps the collection reference separate from the
-- refund reference.

alter table public.bookings add column if not exists refund_status text default null;
alter table public.bookings add column if not exists refund_reference text default null;
alter table public.bookings add column if not exists refund_provider_id text default null;
alter table public.bookings add column if not exists refund_requested_at timestamptz default null;
alter table public.bookings add column if not exists refund_completed_at timestamptz default null;
alter table public.bookings add column if not exists refund_failure_reason text default null;

create unique index if not exists idx_bookings_refund_reference_unique
  on public.bookings(refund_reference)
  where refund_reference is not null;
create index if not exists idx_bookings_refund_status
  on public.bookings(refund_status, updated_at desc);

comment on column public.bookings.refund_status is
  'Paystack refund lifecycle status; null until an authorized provider refund is requested.';
comment on column public.bookings.refund_reference is
  'Deterministic Paystack refund reference used to make retries idempotent.';
comment on column public.bookings.refund_provider_id is
  'Paystack refund resource identifier; not a bank or card credential.';
comment on column public.bookings.refund_requested_at is
  'Time CRI requested the provider refund.';
comment on column public.bookings.refund_completed_at is
  'Time Paystack reported refund.processed.';
comment on column public.bookings.refund_failure_reason is
  'Redacted provider or review note for a failed or needs-attention refund.';
