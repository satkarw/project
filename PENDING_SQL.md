# Pending SQL to Run in Supabase

When you're back, open your Supabase project's **SQL Editor**, paste the entire contents of [`supabase/migrations/20261222_v2_features.sql`](./supabase/migrations/20261222_v2_features.sql), and click **Run**.

It is fully idempotent (safe to run even if you already ran `20261222_dm_images.sql`) and enables:
1. **Post editing** (`posts.edited_at` + `posts_update_own` RLS policy)
2. **Custom profile banners & pinned post** (`profiles.banner_url`, `profiles.pinned_post_id`)
3. **Bookmarks** (`public.bookmarks`, owner-only RLS)
4. **Reposts** (`public.reposts`, public read / owner toggle + `'repost'` notification type)
5. **DM photo uploads** (`messages.image_url` + updated check constraint)
6. **Upgraded `posts_public` view** (`edited_at`, `repost_count`, `reposted_by_me`, `bookmarked_by_me`)
7. **Live "New posts" pill** (`posts` added to `supabase_realtime` publication)

Once you've run it, you can delete this file.
