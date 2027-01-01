-- Add message replies and permanent unsend (sender DELETE RLS)
alter table public.messages
  add column if not exists reply_to_id uuid references public.messages (id) on delete set null;

create index if not exists messages_reply_to_id_idx
  on public.messages (reply_to_id);

drop policy if exists "messages_delete_sender" on public.messages;
create policy "messages_delete_sender" on public.messages
  for delete to authenticated
  using ((select auth.uid()) = sender_id);
