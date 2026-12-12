-- CRI Campus Thrift Hub — low-noise notifications migration
-- Run this once in the SAME Supabase project used by SUPABASE_URL.
-- It is safe to run before the larger SUPABASE_MIGRATION_V2.sql; every
-- statement is additive and idempotent.

-- Nearby alerts use broad, non-sensitive location fields only.
alter table public.profiles add column if not exists country text not null default 'Nigeria';
alter table public.profiles add column if not exists state text default '';
alter table public.profiles add column if not exists institution text default '';
alter table public.profiles add column if not exists campus text default '';

alter table public.profiles
  add column if not exists notification_preferences jsonb not null default
  '{"messages":true,"transactions":true,"offers":true,"newItems":true,"freeCorner":true,"needs":true,"rewards":true,"appUpdates":true,"browser":false,"quietStart":"22:00","quietEnd":"07:00"}'::jsonb;

update public.profiles
set notification_preferences =
  '{"messages":true,"transactions":true,"offers":true,"newItems":true,"freeCorner":true,"needs":true,"rewards":true,"appUpdates":true,"browser":false,"quietStart":"22:00","quietEnd":"07:00"}'::jsonb
  || coalesce(notification_preferences, '{}'::jsonb);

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

create index if not exists idx_notifications_profile
  on public.notifications(profile_id, read, created_at desc);
create index if not exists idx_notifications_profile_type_time
  on public.notifications(profile_id, type, created_at desc);

alter table public.notifications enable row level security;

-- The Node server uses the service-role key. No anonymous policy is added.
