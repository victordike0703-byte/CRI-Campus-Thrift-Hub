-- ============================================================
-- CRI CAMPUS THRIFT HUB — Supabase Schema
-- Global-scale-ready PostgreSQL schema
-- ============================================================

-- Enable extensions
create extension if not exists "uuid-ossp";

-- ------------------------------------------------------------
-- 1. Core settings (commission rate, TNC version, etc.)
-- ------------------------------------------------------------
create table public.settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.settings (key, value)
values ('commission_rate', '{"rate": 10}'::jsonb)
on conflict (key) do nothing;

-- ------------------------------------------------------------
-- 2. Profiles (replaces users array)
-- ------------------------------------------------------------
create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text unique not null,
  password_hash text not null,
  password_salt text not null,
  role text not null default 'user' check (role in ('user', 'admin')),
  bio text default '',
  phone text default '',
  avatar text default '', -- URL to Supabase Storage
  wallet_balance bigint not null default 0, -- stored in kobo (₦1 = 100 kobo)
  location jsonb default null, -- {lat, lon, accuracy, at}
  suspended boolean not null default false,
  flagged boolean not null default false,
  fail_count int not null default 0,
  lock_until timestamptz default null,
  tnc_version text default null,
  tnc_agreed_at timestamptz default null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Indexes for lookups
create index idx_profiles_email on public.profiles(email);
create index idx_profiles_role on public.profiles(role);
create index idx_profiles_suspended on public.profiles(suspended);

-- ------------------------------------------------------------
-- 3. Wallet ledger (every credit/debit on a profile)
-- ------------------------------------------------------------
create table public.wallet_ledger (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  type text not null, -- escrow_release, escrow_refund, withdrawal_requested, withdrawal_denied, commission
  amount bigint not null, -- positive = credit, negative = debit (kobo)
  note text default '',
  created_at timestamptz not null default now()
);

create index idx_wallet_ledger_profile on public.wallet_ledger(profile_id, created_at desc);

-- ------------------------------------------------------------
-- 4. Items (listings)
-- ------------------------------------------------------------
create table public.items (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  description text default '',
  category text not null,
  condition text not null,
  price bigint not null, -- kobo
  commission_rate int not null default 10,
  photos jsonb default '[]'::jsonb, -- array of Supabase Storage URLs
  payment_note text default '',
  status text not null default 'available' check (status in ('available', 'booked', 'sold')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_items_seller on public.items(seller_id);
create index idx_items_status on public.items(status);
create index idx_items_created_at on public.items(created_at desc);

-- ------------------------------------------------------------
-- 5. Bookings (24-hour holds + escrow)
-- ------------------------------------------------------------
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  price bigint not null, -- kobo (item price)
  commission bigint not null, -- kobo
  total bigint not null, -- kobo (price + commission)
  status text not null default 'active' check (status in ('active', 'paid', 'delivered', 'released', 'refunded', 'expired', 'declined', 'cancelled', 'overdue', 'refund_requested', 'refund_denied')),
  expires_at timestamptz not null, -- 24h payment window
  paid_at timestamptz default null,
  delivered_at timestamptz default null,
  closed_at timestamptz default null,
  delivery_details jsonb default null, -- {phone, time, location, provided_at}
  delivery_deadline timestamptz default null, -- paid_at + 24h
  overdue_at timestamptz default null,
  refund_requested_at timestamptz default null,
  refund_resolved_by uuid references public.profiles(id),
  refund_resolved_at timestamptz default null,
  refund_denied_by uuid references public.profiles(id),
  refund_denied_at timestamptz default null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_bookings_buyer on public.bookings(buyer_id, created_at desc);
create index idx_bookings_seller on public.bookings(seller_id, created_at desc);
create index idx_bookings_status on public.bookings(status);
create index idx_bookings_item on public.bookings(item_id);

-- ------------------------------------------------------------
-- 6. Messages
-- ------------------------------------------------------------
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  from_id uuid not null references public.profiles(id) on delete cascade,
  to_id uuid not null references public.profiles(id) on delete cascade,
  item_id uuid references public.items(id) on delete set null,
  body text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index idx_messages_conversation on public.messages(from_id, to_id, created_at);
create index idx_messages_unread on public.messages(to_id, read) where (read = false);

-- ------------------------------------------------------------
-- 7. VICX events (anti-fraud tracking — immutable log)
-- ------------------------------------------------------------
create table public.vicx_events (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid references public.profiles(id) on delete set null,
  email text not null,
  event text not null, -- signup, signin, signin_failed, signout, item_created, booking_created, fraud_reported, account_deleted, account_suspended, location_shared, escrow_released, escrow_refunded, withdrawal_requested, vicx_alert
  ip text not null,
  user_agent text,
  device text, -- parsed browser/OS
  device_id text, -- fingerprint
  note text,
  at timestamptz not null default now()
);

create index idx_vicx_profile on public.vicx_events(profile_id, at desc);
create index idx_vicx_ip on public.vicx_events(ip);
create index idx_vicx_device_id on public.vicx_events(device_id);
create index idx_vicx_event on public.vicx_events(event);
create index idx_vicx_at on public.vicx_events(at desc);

-- ------------------------------------------------------------
-- 8. IP locations (cached geolocation for fraud investigations)
-- ------------------------------------------------------------
create table public.ip_locations (
  ip text primary key,
  city text default '',
  region text default '',
  country text default '',
  isp text default '',
  lat double precision default null,
  lon double precision default null,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 9. Fraud cases
-- ------------------------------------------------------------
create table public.fraud_cases (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  accused_id uuid not null references public.profiles(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  item_title text not null,
  amount bigint not null, -- kobo
  paid_at timestamptz not null,
  statement text not null,
  status text not null default 'open' check (status in ('open', 'reviewing', 'confirmed', 'dismissed', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz default null,
  resolution text default null
);

-- Evidence snapshot (denormalized for fast law-enforcement reports)
create table public.fraud_case_evidence (
  case_id uuid primary key references public.fraud_cases(id) on delete cascade,
  accused_name text not null,
  accused_email text not null,
  accused_phone text default '',
  accused_suspended boolean not null default false,
  ips jsonb default '[]'::jsonb,
  ip_locations jsonb default '{}'::jsonb,
  gps_location jsonb default null,
  devices jsonb default '[]'::jsonb,
  device_ids jsonb default '[]'::jsonb,
  linked_accounts jsonb default '[]'::jsonb,
  last_seller_message_at timestamptz default null,
  messages_from_seller int not null default 0,
  messages_from_buyer int not null default 0
);

create index idx_fraud_cases_status on public.fraud_cases(status);
create index idx_fraud_cases_accused on public.fraud_cases(accused_id);
create index idx_fraud_cases_reporter on public.fraud_cases(reporter_id);

-- ------------------------------------------------------------
-- 10. Blacklist (devices and IPs)
-- ------------------------------------------------------------
create table public.blacklist (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('device', 'ip')),
  value text not null,
  reason text not null,
  case_id uuid references public.fraud_cases(id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index idx_blacklist_unique on public.blacklist(kind, value);
create index idx_blacklist_kind on public.blacklist(kind);

-- ------------------------------------------------------------
-- 11. Deleted accounts (VICX retention — survives deletion)
-- ------------------------------------------------------------
create table public.deleted_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null,
  deleted_at timestamptz not null default now()
);

create index idx_deleted_accounts_email on public.deleted_accounts(email);

-- ------------------------------------------------------------
-- 12. Withdrawals
-- ------------------------------------------------------------
create table public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  profile_name text not null,
  profile_email text not null,
  amount bigint not null, -- kobo
  status text not null default 'pending' check (status in ('pending', 'paid', 'denied')),
  requested_at timestamptz not null default now(),
  paid_at timestamptz default null,
  resolved_by uuid references public.profiles(id)
);

create index idx_withdrawals_profile on public.withdrawals(profile_id, requested_at desc);
create index idx_withdrawals_status on public.withdrawals(status);

-- ------------------------------------------------------------
-- 13. Sessions (custom session tokens, if not using Supabase Auth)
-- ------------------------------------------------------------
create table public.sessions (
  token text primary key,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index idx_sessions_profile on public.sessions(profile_id);

-- ------------------------------------------------------------
-- Storage buckets (for item photos and avatars)
-- ------------------------------------------------------------
-- These are created via the Supabase dashboard or API:
--   bucket: item-photos (public)
--   bucket: avatars (public)

-- ============================================================
-- Row Level Security (RLS) policies
-- ============================================================
-- Enable RLS on all tables
alter table public.profiles enable row level security;
alter table public.wallet_ledger enable row level security;
alter table public.items enable row level security;
alter table public.bookings enable row level security;
alter table public.messages enable row level security;
alter table public.vicx_events enable row level security;
alter table public.ip_locations enable row level security;
alter table public.fraud_cases enable row level security;
alter table public.fraud_case_evidence enable row level security;
alter table public.blacklist enable row level security;
alter table public.deleted_accounts enable row level security;
alter table public.withdrawals enable row level security;
alter table public.sessions enable row level security;
alter table public.settings enable row level security;

-- Profiles: users can read all profiles (for marketplace), update their own
create policy "Profiles are viewable by everyone" on public.profiles
  for select using (true);
create policy "Users can update own profile" on public.profiles
  for update using (auth.uid() = id);
create policy "Admins can manage all profiles" on public.profiles
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Wallet ledger: owners and admins can read
create policy "Wallet ledger viewable by owner and admins" on public.wallet_ledger
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Items: everyone can read available items, sellers manage their own
create policy "Items are viewable by everyone" on public.items
  for select using (true);
create policy "Sellers manage own items" on public.items
  for all using (auth.uid() = seller_id);
create policy "Admins manage all items" on public.items
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Bookings: buyer, seller, and admins
create policy "Booking parties and admins can view" on public.bookings
  for select using (
    auth.uid() = buyer_id or
    auth.uid() = seller_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );
create policy "Buyers create bookings" on public.bookings
  for insert with check (auth.uid() = buyer_id);
create policy "Parties and admins update bookings" on public.bookings
  for update using (
    auth.uid() = buyer_id or
    auth.uid() = seller_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Messages: participants only
create policy "Message participants can view" on public.messages
  for select using (auth.uid() = from_id or auth.uid() = to_id);
create policy "Users can send messages" on public.messages
  for insert with check (auth.uid() = from_id);

-- VICX events: owners and admins
create policy "VICX events viewable by owner and admins" on public.vicx_events
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );
create policy "System inserts VICX events" on public.vicx_events
  for insert with check (true); -- server-side insert only

-- Fraud cases: reporter, accused, admins
create policy "Fraud case parties and admins can view" on public.fraud_cases
  for select using (
    auth.uid() = reporter_id or
    auth.uid() = accused_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );
create policy "Reporters create fraud cases" on public.fraud_cases
  for insert with check (auth.uid() = reporter_id);
create policy "Admins resolve fraud cases" on public.fraud_cases
  for update using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Fraud case evidence: same as cases
create policy "Evidence viewable by case parties and admins" on public.fraud_case_evidence
  for select using (
    exists (select 1 from public.fraud_cases fc where fc.id = case_id and (fc.reporter_id = auth.uid() or fc.accused_id = auth.uid()))
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Blacklist: admins manage, everyone can read (for client-side checks)
create policy "Blacklist readable by everyone" on public.blacklist
  for select using (true);
create policy "Admins manage blacklist" on public.blacklist
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Deleted accounts: admins only
create policy "Deleted accounts viewable by admins" on public.deleted_accounts
  for select using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Withdrawals: owners and admins
create policy "Withdrawals viewable by owner and admins" on public.withdrawals
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );
create policy "Users create withdrawals" on public.withdrawals
  for insert with check (auth.uid() = profile_id);
create policy "Admins resolve withdrawals" on public.withdrawals
  for update using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Sessions: owners and admins
create policy "Sessions viewable by owner and admins" on public.sessions
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Settings: everyone read, admins write
create policy "Settings readable by everyone" on public.settings
  for select using (true);
create policy "Admins manage settings" on public.settings
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- ============================================================
-- Helpful views
-- ============================================================
create view public.item_summary as
select
  i.id,
  i.seller_id,
  p.name as seller_name,
  i.title,
  i.description,
  i.category,
  i.condition,
  i.price,
  i.commission_rate,
  round(i.price * i.commission_rate / 100.0)::bigint as commission,
  i.price + round(i.price * i.commission_rate / 100.0)::bigint as total,
  i.photos,
  i.payment_note,
  i.status,
  i.created_at,
  i.updated_at
from public.items i
join public.profiles p on p.id = i.seller_id;

create view public.booking_summary as
select
  b.id,
  b.item_id,
  i.title as item_title,
  b.buyer_id,
  bp.name as buyer_name,
  b.seller_id,
  sp.name as seller_name,
  b.price,
  b.commission,
  b.total,
  b.status,
  b.expires_at,
  b.paid_at,
  b.delivered_at,
  b.delivery_details,
  b.delivery_deadline,
  b.overdue_at,
  b.refund_requested_at,
  b.created_at
from public.bookings b
join public.items i on i.id = b.item_id
join public.profiles bp on bp.id = b.buyer_id
join public.profiles sp on sp.id = b.seller_id;

-- ============================================================
-- Notes for migration
-- ============================================================
-- 1. All monetary amounts are stored in kobo (₦1 = 100 kobo) to avoid float math.
-- 2. Photos move from base64-in-JSON to Supabase Storage URLs.
-- 3. Sessions: you can either keep custom session tokens (sessions table) or
--    switch to Supabase Auth. The schema supports both.
-- 4. RLS policies assume auth.uid() maps to profiles.id. If using custom auth,
--    you'll set auth.uid() via a JWT or bypass RLS with service_role key on server.
-- ============================================================
