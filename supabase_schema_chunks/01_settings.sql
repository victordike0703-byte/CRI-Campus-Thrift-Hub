insert into public.settings (key, value)
values ('commission_rate', '{"rate": 10}'::jsonb)
on conflict (key) do nothing;
