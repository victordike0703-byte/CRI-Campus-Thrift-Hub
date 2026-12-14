-- CRI Campus Thrift Hub — phone lock-screen Web Push migration
--
-- Additive and idempotent. Run this in the SAME Supabase project as SUPABASE_URL
-- after reviewing it in staging. It stores browser push subscriptions only;
-- it does not store notification contents, passwords, VAPID private keys or
-- payment data, and it never sends a notification by itself.
--
-- The Node server sends Web Push through the configured provider using the
-- PUSH_VAPID_* environment variables. The private VAPID key must remain in
-- Render environment variables and must never be placed in this SQL file.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  expiration_time bigint default null,
  user_agent text not null default '',
  enabled boolean not null default true,
  last_success_at timestamptz default null,
  last_error_at timestamptz default null,
  last_error text default null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(profile_id, endpoint)
);

create index if not exists idx_push_subscriptions_profile_enabled
  on public.push_subscriptions(profile_id, enabled, updated_at desc);

create index if not exists idx_push_subscriptions_last_error
  on public.push_subscriptions(enabled, last_error_at desc);

comment on table public.push_subscriptions is
  'Per-device Web Push subscriptions for opt-in CRI phone lock-screen notifications.';
comment on column public.push_subscriptions.endpoint is
  'Browser push-service endpoint; never display it to members or place it in a URL generated from user text.';
comment on column public.push_subscriptions.p256dh is
  'Public encryption key supplied by the browser Push API.';
comment on column public.push_subscriptions.auth is
  'Browser Push API authentication secret required for Web Push encryption.';
comment on column public.push_subscriptions.last_error is
  'Redacted delivery state; must not contain VAPID keys or notification secrets.';

alter table public.push_subscriptions enable row level security;

-- The Node server uses the Supabase service-role key. No permissive anonymous
-- policy is added; browsers call the server endpoints, never this table.
