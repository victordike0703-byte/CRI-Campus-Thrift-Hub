-- ============================================================
-- ============================================================

create extension if not exists "uuid-ossp";

-- Execute each statement one at a time

-- ------------------------------------------------------------
-- ------------------------------------------------------------
create table public.settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
-- ------------------------------------------------------------
create table public.wallet_ledger (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  type text not null, -- escrow_release, escrow_refund, withdrawal_requested, withdrawal_denied, commission
  amount bigint not null, -- positive = credit, negative = debit (kobo)
  note text default '',
  created_at timestamptz not null default now()
);

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
-- ------------------------------------------------------------
create table public.blacklist (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('device', 'ip')),
  value text not null,
  reason text not null,
  case_id uuid references public.fraud_cases(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Execute each statement one at a time

create unique index idx_blacklist_unique on public.blacklist(kind, value);

-- Execute each statement one at a time

-- ------------------------------------------------------------
-- ------------------------------------------------------------
create table public.deleted_accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null,
  deleted_at timestamptz not null default now()
);

-- Execute each statement one at a time

-- ------------------------------------------------------------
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

-- Execute each statement one at a time

-- ------------------------------------------------------------
-- ------------------------------------------------------------
create table public.sessions (
  token text primary key,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Execute each statement one at a time

-- ------------------------------------------------------------
-- ------------------------------------------------------------

-- ============================================================
-- ============================================================
alter table public.profiles enable row level security;

-- Execute each statement one at a time

create policy "Profiles are viewable by everyone" on public.profiles
  for select using (true);

-- Execute each statement one at a time

create policy "Users can update own profile" on public.profiles
  for update using (auth.uid() = id);

-- Execute each statement one at a time

create policy "Admins can manage all profiles" on public.profiles
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

create policy "Wallet ledger viewable by owner and admins" on public.wallet_ledger
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Items are viewable by everyone" on public.items
  for select using (true);

-- Execute each statement one at a time

create policy "Sellers manage own items" on public.items
  for all using (auth.uid() = seller_id);

-- Execute each statement one at a time

create policy "Admins manage all items" on public.items
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

create policy "Booking parties and admins can view" on public.bookings
  for select using (
    auth.uid() = buyer_id or
    auth.uid() = seller_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Buyers create bookings" on public.bookings
  for insert with check (auth.uid() = buyer_id);

-- Execute each statement one at a time

create policy "Parties and admins update bookings" on public.bookings
  for update using (
    auth.uid() = buyer_id or
    auth.uid() = seller_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Message participants can view" on public.messages
  for select using (auth.uid() = from_id or auth.uid() = to_id);

-- Execute each statement one at a time

create policy "Users can send messages" on public.messages
  for insert with check (auth.uid() = from_id);

-- Execute each statement one at a time

create policy "VICX events viewable by owner and admins" on public.vicx_events
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "System inserts VICX events" on public.vicx_events
  for insert with check (true);

-- Execute each statement one at a time

-- server-side insert only

create policy "Fraud case parties and admins can view" on public.fraud_cases
  for select using (
    auth.uid() = reporter_id or
    auth.uid() = accused_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Reporters create fraud cases" on public.fraud_cases
  for insert with check (auth.uid() = reporter_id);

-- Execute each statement one at a time

create policy "Admins resolve fraud cases" on public.fraud_cases
  for update using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

create policy "Evidence viewable by case parties and admins" on public.fraud_case_evidence
  for select using (
    exists (select 1 from public.fraud_cases fc where fc.id = case_id and (fc.reporter_id = auth.uid() or fc.accused_id = auth.uid()))
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Blacklist readable by everyone" on public.blacklist
  for select using (true);

-- Execute each statement one at a time

create policy "Admins manage blacklist" on public.blacklist
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

create policy "Deleted accounts viewable by admins" on public.deleted_accounts
  for select using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

create policy "Withdrawals viewable by owner and admins" on public.withdrawals
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Users create withdrawals" on public.withdrawals
  for insert with check (auth.uid() = profile_id);

-- Execute each statement one at a time

create policy "Admins resolve withdrawals" on public.withdrawals
  for update using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

create policy "Sessions viewable by owner and admins" on public.sessions
  for select using (
    auth.uid() = profile_id or
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- Execute each statement one at a time

create policy "Settings readable by everyone" on public.settings
  for select using (true);

-- Execute each statement one at a time

create policy "Admins manage settings" on public.settings
  for all using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- Execute each statement one at a time

-- ============================================================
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

-- Execute each statement one at a time

-- ============================================================
-- ============================================================
-- ============================================================
