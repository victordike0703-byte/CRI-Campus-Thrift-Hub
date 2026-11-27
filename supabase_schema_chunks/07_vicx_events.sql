create index idx_vicx_profile on public.vicx_events(profile_id, at desc);

-- Execute each statement one at a time

create index idx_vicx_ip on public.vicx_events(ip);

-- Execute each statement one at a time

create index idx_vicx_device_id on public.vicx_events(device_id);

-- Execute each statement one at a time

create index idx_vicx_event on public.vicx_events(event);

-- Execute each statement one at a time

create index idx_vicx_at on public.vicx_events(at desc);
