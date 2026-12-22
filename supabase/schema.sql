-- GhostPost v2 — Supabase Schema & RLS
-- Run this once in your Supabase project's SQL Editor.

-- 1. Public profiles (NEVER stores email or real name)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  ghost_name text not null unique check (ghost_name ~ '^[a-zA-Z0-9_]{3,24}$'),
  bio text not null default '' check (char_length(bio) <= 200),
  avatar_url text,
  created_at timestamptz not null default now()
);

-- 2. Posts & replies (replies reuse parent_id)
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(trim(body)) > 0 and char_length(body) <= 1000),
  image_url text,
  is_anonymous boolean not null default false,
  parent_id uuid references public.posts (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists posts_created_at_idx on public.posts (created_at desc);
create index if not exists posts_parent_id_idx on public.posts (parent_id);
create index if not exists posts_author_id_idx on public.posts (author_id);

-- 3. Likes
create table if not exists public.likes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

-- 4. Follows (one-way social graph)
create table if not exists public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  following_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, following_id),
  check (follower_id <> following_id)
);

-- 5. Direct messages (1:1 live chat with optional image)
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  body text not null default '',
  image_url text,
  created_at timestamptz not null default now(),
  check (sender_id <> recipient_id),
  check ((char_length(trim(body)) > 0 or image_url is not null) and char_length(body) <= 1000)
);

create index if not exists messages_pair_idx on public.messages (sender_id, recipient_id, created_at desc);

-- 6. Notifications
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  type text not null check (type in ('like', 'reply', 'follow', 'message')),
  post_id uuid references public.posts (id) on delete cascade,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

-- 7. Abuse reports
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  post_id uuid not null references public.posts (id) on delete cascade,
  reason text not null default 'spam' check (char_length(reason) <= 300),
  created_at timestamptz not null default now()
);

-- Public view that hides author_id when is_anonymous = true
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
  ) as liked_by_me
from public.posts po
join public.profiles pr on pr.id = po.author_id;

-- Row-Level Security
alter table public.profiles enable row level security;
alter table public.posts enable row level security;
alter table public.likes enable row level security;
alter table public.follows enable row level security;
alter table public.messages enable row level security;
alter table public.notifications enable row level security;
alter table public.reports enable row level security;

-- Profiles: public read, owner insert/update
create policy "profiles_read" on public.profiles for select using (true);
create policy "profiles_insert_own" on public.profiles for insert with check (auth.uid() = id);
create policy "profiles_update_own" on public.profiles for update using (auth.uid() = id);

-- Posts: public read (via posts_public in app), auth insert, owner delete
create policy "posts_read" on public.posts for select using (true);
create policy "posts_insert_own" on public.posts for insert with check (auth.uid() = author_id);
create policy "posts_delete_own" on public.posts for delete using (auth.uid() = author_id);

-- Likes: public read, owner toggle
create policy "likes_read" on public.likes for select using (true);
create policy "likes_insert_own" on public.likes for insert with check (auth.uid() = user_id);
create policy "likes_delete_own" on public.likes for delete using (auth.uid() = user_id);

-- Follows: public read, owner toggle
create policy "follows_read" on public.follows for select using (true);
create policy "follows_insert_own" on public.follows for insert with check (auth.uid() = follower_id);
create policy "follows_delete_own" on public.follows for delete using (auth.uid() = follower_id);

-- Messages: only sender & recipient can read; only sender can insert
create policy "messages_read_pair" on public.messages
  for select using (auth.uid() = sender_id or auth.uid() = recipient_id);
create policy "messages_insert_sender" on public.messages
  for insert with check (auth.uid() = sender_id);

-- Notifications: only owner reads/updates; authenticated users can create
create policy "notifications_read_own" on public.notifications
  for select using (auth.uid() = user_id);
create policy "notifications_update_own" on public.notifications
  for update using (auth.uid() = user_id);
create policy "notifications_insert_auth" on public.notifications
  for insert with check (auth.uid() = actor_id);

-- Reports: reporter can insert own report
create policy "reports_insert_own" on public.reports
  for insert with check (auth.uid() = reporter_id);

-- Realtime publications for live DMs & notifications
alter publication supabase_realtime add table public.messages;
alter publication supabase_realtime add table public.notifications;

-- Storage bucket for compressed post/avatar images (1 GB free on Supabase)
insert into storage.buckets (id, name, public)
values ('media', 'media', true)
on conflict (id) do nothing;

create policy "media_public_read" on storage.objects
  for select using (bucket_id = 'media');

create policy "media_auth_upload_own_folder" on storage.objects
  for insert with check (
    bucket_id = 'media'
    and auth.uid()::text = (storage.foldername(name))[1]
  );

create policy "media_auth_delete_own_folder" on storage.objects
  for delete using (
    bucket_id = 'media'
    and auth.uid()::text = (storage.foldername(name))[1]
  );
