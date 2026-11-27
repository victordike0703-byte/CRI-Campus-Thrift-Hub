create index idx_profiles_email on public.profiles(email);

-- Execute each statement one at a time

create index idx_profiles_role on public.profiles(role);

-- Execute each statement one at a time

create index idx_profiles_suspended on public.profiles(suspended);
