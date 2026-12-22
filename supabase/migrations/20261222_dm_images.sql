-- Run this in Supabase SQL Editor to enable photo messages in existing GhostPost v2 DBs.
alter table public.messages add column if not exists image_url text;

alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check (
    (char_length(trim(body)) > 0 or image_url is not null)
    and char_length(body) <= 1000
  );
