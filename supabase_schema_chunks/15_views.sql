create view public.booking_summary as
select
  b.id,
  b.item_id,
  i.title as item_title,
  b.buyer_id,
  bp.name as buyer_name,
  b.seller_id,
  sp.name as seller_name,
  b.price,
  b.commission,
  b.total,
  b.status,
  b.expires_at,
  b.paid_at,
  b.delivered_at,
  b.delivery_details,
  b.delivery_deadline,
  b.overdue_at,
  b.refund_requested_at,
  b.created_at
from public.bookings b
join public.items i on i.id = b.item_id
join public.profiles bp on bp.id = b.buyer_id
join public.profiles sp on sp.id = b.seller_id;
