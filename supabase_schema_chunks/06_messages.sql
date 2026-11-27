create index idx_messages_conversation on public.messages(from_id, to_id, created_at);

-- Execute each statement one at a time

create index idx_messages_unread on public.messages(to_id, read) where (read = false);
