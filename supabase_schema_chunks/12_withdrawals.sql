create index idx_withdrawals_profile on public.withdrawals(profile_id, requested_at desc);

-- Execute each statement one at a time

create index idx_withdrawals_status on public.withdrawals(status);
