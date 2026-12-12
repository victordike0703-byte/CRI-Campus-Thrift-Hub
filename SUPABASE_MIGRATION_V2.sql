-- CRI Campus Thrift Hub — nationwide marketplace migration v2
-- Run this once in Supabase SQL Editor before deploying the v2 application.
-- It is designed to preserve existing profiles, listings, bookings, messages and VICX records.
-- The Node server continues to use the service_role key; never expose that key in the frontend.

create extension if not exists "uuid-ossp";

-- 1. Fixed pricing policy: first 3 buyer purchases are commission-free, then 1%; sellers pay exactly 2.5%.
insert into public.settings (key, value)
values ('pricing', '{"buyerRate":1,"sellerRate":2.5,"buyerFreePurchases":3,"currency":"NGN"}'::jsonb)
on conflict (key) do update set value = '{"buyerRate":1,"sellerRate":2.5,"buyerFreePurchases":3,"currency":"NGN"}'::jsonb, updated_at = now();
update public.settings set value = '{"rate":2.5}'::jsonb, updated_at = now() where key = 'commission_rate';
insert into public.settings (key, value)
values ('reward_policy', '{"signup":5,"referral":10,"completedSale":10,"freeCorner":3}'::jsonb)
on conflict (key) do nothing;

-- 2. Nationwide profile/location and growth fields.
alter table public.profiles add column if not exists country text not null default 'Nigeria';
alter table public.profiles add column if not exists state text default '';
alter table public.profiles add column if not exists institution text default '';
alter table public.profiles add column if not exists campus text default '';
alter table public.profiles add column if not exists preferred_location text default '';
alter table public.profiles add column if not exists referral_code text;
alter table public.profiles add column if not exists referred_by uuid references public.profiles(id) on delete set null;
alter table public.profiles add column if not exists phone_verified boolean not null default false;
alter table public.profiles add column if not exists verification_status text not null default 'unverified';
alter table public.profiles add column if not exists points_balance integer not null default 0;
alter table public.profiles add column if not exists notification_preferences jsonb not null default '{"messages":true,"transactions":true,"offers":true,"newItems":true,"freeCorner":true,"needs":true,"rewards":true,"appUpdates":true,"browser":false,"quietStart":"22:00","quietEnd":"07:00"}'::jsonb;
-- Preserve any existing choices while adding the quiet, low-noise defaults.
update public.profiles
set notification_preferences = '{"messages":true,"transactions":true,"offers":true,"newItems":true,"freeCorner":true,"needs":true,"rewards":true,"appUpdates":true,"browser":false,"quietStart":"22:00","quietEnd":"07:00"}'::jsonb || coalesce(notification_preferences, '{}'::jsonb);
create unique index if not exists idx_profiles_referral_code on public.profiles(referral_code) where referral_code is not null;
create index if not exists idx_profiles_state_institution on public.profiles(state, institution);

-- 3. Directory that administrators can expand without code changes.
create table if not exists public.institutions (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  state text not null default '',
  type text not null default 'university',
  campuses jsonb not null default '[]'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_institutions_state on public.institutions(state);
create index if not exists idx_institutions_active on public.institutions(active);

insert into public.institutions (name, state, type, campuses) values
('Chukwuemeka Odumegwu Ojukwu University (COOU)', 'Anambra', 'university', '["Igbariam Campus","Awka Campus","Uli Campus"]'),
('Nnamdi Azikiwe University (UNIZIK)', 'Anambra', 'university', '["Awka Campus","Nnewi Campus"]'),
('Federal Polytechnic Oko', 'Anambra', 'polytechnic', '["Oko Campus","Umunze Campus"]'),
('Nwafor Orizu College of Education', 'Anambra', 'college_of_education', '["Nsugbe Campus"]'),
('Anambra State Polytechnic', 'Anambra', 'polytechnic', '["Mgbakwu Campus"]'),
('Tansian University', 'Anambra', 'university', '["Umunya Campus"]')
on conflict (name) do nothing;

-- 4. Listing/location, free-giveaway and discovery fields.
alter table public.items add column if not exists listing_type text not null default 'sale';
alter table public.items add column if not exists negotiable boolean not null default false;
alter table public.items add column if not exists state text default '';
alter table public.items add column if not exists institution text default '';
alter table public.items add column if not exists campus text default '';
alter table public.items add column if not exists collection_location text default '';
alter table public.items add column if not exists original_price bigint default null;
alter table public.items add column if not exists featured_until timestamptz default null;
alter table public.items add column if not exists boost_until timestamptz default null;
alter table public.items add column if not exists views_count integer not null default 0;
alter table public.items add column if not exists interests_count integer not null default 0;
alter table public.items add column if not exists moderation_status text not null default 'approved';
alter table public.items add column if not exists created_by_referral boolean not null default false;
create index if not exists idx_items_listing_type on public.items(listing_type);
create index if not exists idx_items_location on public.items(state, institution, campus);
create index if not exists idx_items_featured_until on public.items(featured_until);
-- The original schema used an integer seller rate. 2.5% requires a numeric
-- column. Existing sold/booked listing rows are left untouched; available rows
-- have not been charged and move to the new fixed policy.
alter table public.items alter column commission_rate type numeric(5,2) using commission_rate::numeric;
alter table public.items alter column commission_rate set default 2.5;
update public.items set commission_rate = 2.5 where status = 'available';

-- 5. Preserve the commission split on every booking. The server derives each
-- buyer's durable purchase count from these buyer/status rows and snapshots the
-- resulting buyer fee plus the seller fee on the booking itself.
create index if not exists idx_bookings_buyer_status on public.bookings(buyer_id, status, created_at desc);
alter table public.bookings add column if not exists buyer_purchase_number integer default null;
-- Backfill an auditable purchase sequence without changing any historical fee.
with ranked as (
  select id, row_number() over (partition by buyer_id order by created_at asc, id asc)::integer as purchase_number
  from public.bookings
  where status not in ('expired', 'declined', 'cancelled', 'refunded', 'refund_denied')
)
update public.bookings b
set buyer_purchase_number = ranked.purchase_number
from ranked
where b.id = ranked.id and b.buyer_purchase_number is null;
create unique index if not exists idx_bookings_buyer_purchase_number_unique on public.bookings(buyer_id, buyer_purchase_number) where buyer_purchase_number is not null and status not in ('expired', 'declined', 'cancelled', 'refunded', 'refund_denied');
alter table public.bookings add column if not exists buyer_commission bigint default null;
alter table public.bookings add column if not exists seller_commission bigint default null;
-- If an older deployment has a legacy commission field, copy it only where the
-- split is blank. If that field was already removed, use the existing buyer split.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bookings' and column_name = 'commission') then
    execute 'update public.bookings set buyer_commission = coalesce(commission, 0) where buyer_commission is null';
  else
    execute 'update public.bookings set buyer_commission = coalesce(buyer_commission, 0) where buyer_commission is null';
    execute 'alter table public.bookings add column commission bigint default null';
  end if;
  execute 'update public.bookings set commission = coalesce(commission, buyer_commission, 0) where commission is null';
end $$;
update public.bookings set seller_commission = round(price * 0.05) where seller_commission is null;
alter table public.bookings alter column commission set default 0;
alter table public.bookings alter column buyer_commission set default 0;
alter table public.bookings alter column seller_commission set default 0;
alter table public.bookings add column if not exists released_at timestamptz default null;
alter table public.bookings add column if not exists release_method text default null;
alter table public.bookings add column if not exists refund_reason text default null;
alter table public.sessions add column if not exists expires_at timestamptz;
create index if not exists idx_sessions_expires_at on public.sessions(expires_at);

-- 5a. Read-path indexes used by the public catalogue, session guard and escrow
-- screens. They keep filters bounded as listings and transactions grow; they do
-- not change authorization or payment state.
create index if not exists idx_items_status_created on public.items(status, created_at desc);
create index if not exists idx_items_seller_status_created on public.items(seller_id, status, created_at desc);
create index if not exists idx_bookings_item_status on public.bookings(item_id, status, created_at desc);
create index if not exists idx_bookings_seller_status on public.bookings(seller_id, status, created_at desc);
-- Keep historical totals intact; only new bookings use the new pricing.

-- 6. OFFERS / NEGOTIATION.
alter table public.bookings add column if not exists offer_id uuid;
create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  amount bigint not null check (amount >= 0),
  message text not null default '',
  status text not null default 'pending' check (status in ('pending','accepted','declined','cancelled','expired')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bookings_offer_id_fkey') then
    alter table public.bookings add constraint bookings_offer_id_fkey foreign key (offer_id) references public.offers(id) on delete set null;
  end if;
end $$;
create index if not exists idx_offers_item on public.offers(item_id, status, created_at desc);
create index if not exists idx_offers_buyer on public.offers(buyer_id, created_at desc);
create index if not exists idx_offers_seller on public.offers(seller_id, created_at desc);

-- 7. I NEED IT.
create table if not exists public.need_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  description text not null default '',
  max_budget bigint not null default 0,
  state text not null default '',
  institution text not null default '',
  campus text not null default '',
  preferred_location text not null default '',
  status text not null default 'open' check (status in ('open','fulfilled','expired','cancelled')),
  expires_at timestamptz not null default (now() + interval '30 days'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_need_requests_status on public.need_requests(status, created_at desc);
create index if not exists idx_need_requests_requester on public.need_requests(requester_id, created_at desc);

create table if not exists public.need_responses (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.need_requests(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  item_id uuid references public.items(id) on delete set null,
  message text not null default '',
  status text not null default 'sent' check (status in ('sent','accepted','declined')),
  created_at timestamptz not null default now(),
  unique(request_id, seller_id)
);
create index if not exists idx_need_responses_request on public.need_responses(request_id, created_at desc);

-- 7. FREE CORNER.
create table if not exists public.free_interests (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  requester_id uuid not null references public.profiles(id) on delete cascade,
  message text not null default '',
  collection_location text not null default '',
  status text not null default 'pending' check (status in ('pending','selected','declined','collected','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(item_id, requester_id)
);
alter table public.free_interests add column if not exists collection_location text not null default '';
create index if not exists idx_free_interests_item on public.free_interests(item_id, created_at desc);
create index if not exists idx_free_interests_requester on public.free_interests(requester_id, created_at desc);

-- 8. Saved products / wishlist.
create table if not exists public.item_saves (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique(profile_id, item_id)
);
create index if not exists idx_item_saves_profile on public.item_saves(profile_id, created_at desc);

-- 9. Notifications.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  data jsonb not null default '{}'::jsonb,
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_notifications_profile on public.notifications(profile_id, read, created_at desc);
create index if not exists idx_notifications_profile_type_time on public.notifications(profile_id, type, created_at desc);

-- 10. CRI CAMPUS REWARDS.
create table if not exists public.referral_events (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references public.profiles(id) on delete cascade,
  referred_id uuid not null references public.profiles(id) on delete cascade,
  event text not null,
  points integer not null default 0,
  status text not null default 'pending' check (status in ('pending','approved','reversed')),
  created_at timestamptz not null default now(),
  unique(referrer_id, referred_id, event)
);
create index if not exists idx_referral_events_referrer on public.referral_events(referrer_id, created_at desc);

create table if not exists public.reward_ledger (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  points integer not null,
  type text not null,
  note text not null default '',
  referral_event_id uuid references public.referral_events(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists idx_reward_ledger_profile on public.reward_ledger(profile_id, created_at desc);

create table if not exists public.reward_catalog (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text not null default '',
  points_cost integer not null,
  reward_type text not null default 'voucher',
  active boolean not null default true,
  stock integer default null,
  expires_at timestamptz default null,
  created_at timestamptz not null default now()
);

create table if not exists public.reward_redemptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  reward_id uuid not null references public.reward_catalog(id) on delete restrict,
  points_cost integer not null,
  status text not null default 'pending' check (status in ('pending','approved','fulfilled','declined','cancelled')),
  note text not null default '',
  created_at timestamptz not null default now(),
  resolved_at timestamptz default null
);

insert into public.reward_catalog (name, description, points_cost, reward_type)
values
('Featured listing — 24 hours', 'Put one approved listing in a featured slot for 24 hours.', 25, 'featured_listing'),
('Airtime / data voucher', 'Administrator-approved airtime or data reward.', 100, 'airtime')
on conflict (name) do nothing;

-- 11. Campus ambassadors.
create table if not exists public.ambassadors (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  institution text not null default '',
  campus text not null default '',
  code text not null unique,
  status text not null default 'pending' check (status in ('pending','active','suspended','inactive')),
  monthly_target integer not null default 0,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_ambassadors_institution on public.ambassadors(institution, campus);

-- 12. Optional transaction reviews (only completed/released bookings may be reviewed by the app).
create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  item_id uuid references public.items(id) on delete set null,
  reviewer_id uuid not null references public.profiles(id) on delete cascade,
  seller_id uuid not null references public.profiles(id) on delete cascade,
  communication smallint not null check (communication between 1 and 5),
  accuracy smallint not null check (accuracy between 1 and 5),
  condition_rating smallint not null check (condition_rating between 1 and 5),
  overall smallint not null check (overall between 1 and 5),
  comment text not null default '',
  created_at timestamptz not null default now(),
  unique(booking_id, reviewer_id)
);
alter table public.reviews add column if not exists item_id uuid references public.items(id) on delete set null;

-- Preserve VICX fraud cases and evidence after an account, listing or complainant
-- is deleted. The evidence snapshot remains available to administrators while
-- the nullable foreign keys are cleared.
alter table public.fraud_cases alter column accused_id drop not null;
alter table public.fraud_cases alter column reporter_id drop not null;
alter table public.fraud_cases alter column item_id drop not null;
do $$ declare c record; begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.fraud_cases'::regclass and contype = 'f'
      and conname in ('fraud_cases_accused_id_fkey','fraud_cases_reporter_id_fkey','fraud_cases_item_id_fkey')
  loop
    execute format('alter table public.fraud_cases drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.fraud_cases add constraint fraud_cases_accused_id_fkey foreign key (accused_id) references public.profiles(id) on delete set null;
alter table public.fraud_cases add constraint fraud_cases_reporter_id_fkey foreign key (reporter_id) references public.profiles(id) on delete set null;
alter table public.fraud_cases add constraint fraud_cases_item_id_fkey foreign key (item_id) references public.items(id) on delete set null;

-- Seed a few directory/reward-safe values only. No fake users, transactions or reviews are created.

-- RLS is enabled for the new tables. The server uses service_role, while browser clients
-- never access these tables directly.
alter table public.institutions enable row level security;
alter table public.offers enable row level security;
alter table public.need_requests enable row level security;
alter table public.need_responses enable row level security;
alter table public.free_interests enable row level security;
alter table public.item_saves enable row level security;
alter table public.notifications enable row level security;
alter table public.referral_events enable row level security;
alter table public.reward_ledger enable row level security;
alter table public.reward_catalog enable row level security;
alter table public.reward_redemptions enable row level security;
alter table public.ambassadors enable row level security;
alter table public.reviews enable row level security;

-- Do not create permissive anon policies. All application access is server-side through service_role.
-- This preserves VICX and keeps secrets out of the frontend.
