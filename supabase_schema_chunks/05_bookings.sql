create index idx_bookings_buyer on public.bookings(buyer_id, created_at desc);

-- Execute each statement one at a time

create index idx_bookings_seller on public.bookings(seller_id, created_at desc);

-- Execute each statement one at a time

create index idx_bookings_status on public.bookings(status);

-- Execute each statement one at a time

create index idx_bookings_item on public.bookings(item_id);
