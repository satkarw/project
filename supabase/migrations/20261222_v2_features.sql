-- GhostPost v2 — Feature Pack Migration
-- Run this ENTIRE file once in Supabase SQL Editor.
-- Safe to re-run (uses IF NOT EXISTS / DROP IF EXISTS).

-- 1. Edit support on posts
alter table public.posts add column if not exists edited_at timestamptz;

drop policy if exists "posts_update_own" on public.posts;
create policy "posts_update_own" on public.posts
  for update using (auth.uid() = author_id)
  with check (auth.uid() = author_id);

-- 2. Custom profile banner & pinned post
alter table public.profiles add column if not exists banner_url text;
alter table public.profiles add column if not exists pinned_post_id uuid references public.posts (id) on delete set null;

-- 3. Bookmarks (private to owner)
create table if not exists public.bookmarks (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

alter table public.bookmarks enable row level security;

drop policy if exists "bookmarks_read_own" on public.bookmarks;
create policy "bookmarks_read_own" on public.bookmarks
  for select using (auth.uid() = user_id);

drop policy if exists "bookmarks_insert_own" on public.bookmarks;
create policy "bookmarks_insert_own" on public.bookmarks
  for insert with check (auth.uid() = user_id);

drop policy if exists "bookmarks_delete_own" on public.bookmarks;
create policy "bookmarks_delete_own" on public.bookmarks
  for delete using (auth.uid() = user_id);

-- 4. Reposts (echoes)
create table if not exists public.reposts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

alter table public.reposts enable row level security;

drop policy if exists "reposts_read" on public.reposts;
create policy "reposts_read" on public.reposts
  for select using (true);

drop policy if exists "reposts_insert_own" on public.reposts;
create policy "reposts_insert_own" on public.reposts
  for insert with check (auth.uid() = user_id);

drop policy if exists "reposts_delete_own" on public.reposts;
create policy "reposts_delete_own" on public.reposts
  for delete using (auth.uid() = user_id);

-- 5. Allow 'repost' and 'mention' in notifications
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('like', 'reply', 'follow', 'message', 'repost', 'mention'));

-- 6. DM image column (idempotent, in case you haven't run 20261222_dm_images.sql yet)
alter table public.messages add column if not exists image_url text;
alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check (
    (char_length(trim(body)) > 0 or image_url is not null)
    and char_length(body) <= 1000
  );

-- 7. Upgrade posts_public view (new columns MUST be appended at the end for CREATE OR REPLACE VIEW)
create or replace view public.posts_public
with (security_invoker = true) as
select
  po.id,
  po.body,
  po.image_url,
  po.is_anonymous,
  po.parent_id,
  po.created_at,
  case when po.is_anonymous then null else po.author_id end as author_id,
  case when po.is_anonymous then 'Anonymous Ghost' else pr.ghost_name end as author_ghost_name,
  case when po.is_anonymous then null else pr.avatar_url end as author_avatar_url,
  (po.author_id = auth.uid()) as is_owner,
  (select count(*)::int from public.likes l where l.post_id = po.id) as like_count,
  (select count(*)::int from public.posts r where r.parent_id = po.id) as reply_count,
  exists (
    select 1 from public.likes l
    where l.post_id = po.id and l.user_id = auth.uid()
  ) as liked_by_me,
  po.edited_at,
  (select count(*)::int from public.reposts rp where rp.post_id = po.id) as repost_count,
  exists (
    select 1 from public.reposts rp
    where rp.post_id = po.id and rp.user_id = auth.uid()
  ) as reposted_by_me,
  exists (
    select 1 from public.bookmarks b
    where b.post_id = po.id and b.user_id = auth.uid()
  ) as bookmarked_by_me
from public.posts po
join public.profiles pr on pr.id = po.author_id;

-- 8. Enable Realtime on posts for the live "New posts" pill
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'posts'
  ) then
    alter publication supabase_realtime add table public.posts;
  end if;
end $$;
