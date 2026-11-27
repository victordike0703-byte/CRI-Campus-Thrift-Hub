create index idx_fraud_cases_status on public.fraud_cases(status);

-- Execute each statement one at a time

create index idx_fraud_cases_accused on public.fraud_cases(accused_id);

-- Execute each statement one at a time

create index idx_fraud_cases_reporter on public.fraud_cases(reporter_id);
