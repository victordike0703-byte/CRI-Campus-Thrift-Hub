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
