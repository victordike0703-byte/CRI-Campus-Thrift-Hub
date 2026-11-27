create index idx_items_seller on public.items(seller_id);

-- Execute each statement one at a time

create index idx_items_status on public.items(status);

-- Execute each statement one at a time

create index idx_items_created_at on public.items(created_at desc);
