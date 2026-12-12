-- CRI Campus Thrift Hub — additive escrow/payout audit migration
--
-- Run this once in the SAME Supabase project used by SUPABASE_URL.
-- It preserves existing rows and does not retry, reverse, reprice or mark any
-- historical payout successful. The application remains compatible with the
-- pre-migration wallet path until this migration is applied.
--
-- Never store PAYSTACK_SECRET_KEY, a full bank account number, or a card
-- authorization payload in this database.

-- 1. Add explicit payment, escrow, payout and completion state to bookings.
alter table public.bookings add column if not exists payment_provider text default null;
alter table public.bookings add column if not exists payment_reference text default null;
alter table public.bookings add column if not exists payment_status text default null;
alter table public.bookings add column if not exists payment_verified_at timestamptz default null;
alter table public.bookings add column if not exists escrow_status text default null;
alter table public.bookings add column if not exists payout_status text default null;
alter table public.bookings add column if not exists payout_requested_at timestamptz default null;
alter table public.bookings add column if not exists payout_initiated_at timestamptz default null;
alter table public.bookings add column if not exists payout_completed_at timestamptz default null;
alter table public.bookings add column if not exists payout_failed_at timestamptz default null;
alter table public.bookings add column if not exists payout_failure_reason text default null;
alter table public.bookings add column if not exists completion_at timestamptz default null;
alter table public.bookings add column if not exists release_requested_at timestamptz default null;

create unique index if not exists idx_bookings_payment_reference_unique
  on public.bookings(payment_reference)
  where payment_reference is not null;
create index if not exists idx_bookings_payout_status
  on public.bookings(payout_status, updated_at desc);
create index if not exists idx_bookings_payment_status
  on public.bookings(payment_status, updated_at desc);

-- 2. Only the provider recipient code and masked account details are retained.
-- The raw account number is sent over HTTPS to Paystack and is never persisted.
create table if not exists public.payout_accounts (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  provider text not null default 'paystack',
  recipient_code text not null unique,
  bank_code text not null default '',
  bank_name text not null default '',
  account_name text not null default '',
  account_number_last4 text not null default '',
  currency text not null default 'NGN',
  status text not null default 'active' check (status in ('active','disabled','needs_review')),
  provider_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(profile_id, provider)
);
create index if not exists idx_payout_accounts_profile_status
  on public.payout_accounts(profile_id, provider, status, updated_at desc);

-- 3. One payout intent per booking. The reference is reused for safe retries;
-- a retry must not create a second transfer for the same seller entitlement.
create table if not exists public.payouts (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings(id) on delete restrict,
  seller_id uuid not null references public.profiles(id) on delete restrict,
  provider text not null default 'paystack',
  currency text not null default 'NGN',
  amount bigint not null check (amount > 0),
  status text not null default 'queued' check (status in (
    'queued','action_required','pending','otp','successful','failed',
    'reversed','manual_review','wallet_credited','refunded','cancelled'
  )),
  reference text not null unique,
  idempotency_key text not null unique,
  recipient_code text default null,
  account_name text default null,
  account_number_last4 text default null,
  provider_transfer_id text default null,
  provider_transfer_code text default null,
  provider_status text default null,
  provider_response jsonb not null default '{}'::jsonb,
  failure_code text default null,
  failure_message text default null,
  attempt_count integer not null default 0,
  requested_at timestamptz not null default now(),
  initiated_at timestamptz default null,
  completed_at timestamptz default null,
  failed_at timestamptz default null,
  last_checked_at timestamptz default null,
  created_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_payouts_status_updated
  on public.payouts(status, updated_at desc);
create index if not exists idx_payouts_seller_updated
  on public.payouts(seller_id, updated_at desc);
create index if not exists idx_payouts_booking
  on public.payouts(booking_id);
create index if not exists idx_payouts_provider_transfer
  on public.payouts(provider_transfer_code, provider_status);

-- 4. Immutable-style provider/application event history. The unique provider
-- event id makes repeated webhooks harmless. Payloads are redacted by the app.
create table if not exists public.payout_events (
  id uuid primary key default gen_random_uuid(),
  payout_id uuid references public.payouts(id) on delete set null,
  booking_id uuid references public.bookings(id) on delete set null,
  provider_event_id text unique,
  event_type text not null,
  status text not null default 'received',
  payload jsonb not null default '{}'::jsonb,
  actor_id uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  processed_at timestamptz default null
);
create index if not exists idx_payout_events_payout_created
  on public.payout_events(payout_id, created_at desc);
create index if not exists idx_payout_events_booking_created
  on public.payout_events(booking_id, created_at desc);

create table if not exists public.payment_events (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid references public.bookings(id) on delete set null,
  provider text not null default 'paystack',
  provider_event_id text not null unique,
  event_type text not null,
  reference text default null,
  provider_transaction_id text default null,
  status text not null default 'received',
  amount bigint default null,
  currency text default null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  processed_at timestamptz default null
);
create index if not exists idx_payment_events_booking_created
  on public.payment_events(booking_id, created_at desc);
create index if not exists idx_payment_events_reference
  on public.payment_events(reference);

-- The application is server-side and uses service_role. Keep the new tables
-- protected from direct browser access, matching the existing migration policy.
alter table public.payout_accounts enable row level security;
alter table public.payouts enable row level security;
alter table public.payout_events enable row level security;
alter table public.payment_events enable row level security;

-- No permissive anon/authenticated policies are created. The CRI server is the
-- only data access path for these financial records.
