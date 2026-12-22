# GhostPost v2

A modern, portfolio-ready pseudonymous social feed built with **Next.js (App Router, TypeScript)**, **Tailwind CSS**, **Framer Motion**, and **Supabase** (Auth, Postgres + RLS, Realtime, Storage).

## Features
- Pure-black minimalist UI with `SpotlightCard` radial hover glow
- Google OAuth sign-in with private emails and unique `@ghost_name` handles
- **For You** and **Following** feeds with pagination
- Optional **"Post anonymously"** toggle (`posts_public` Postgres view hides `author_id` from clients)
- Client-side WebP **photo compression & upload** (keeps Supabase's 1 GB free bucket stretching to thousands of photos)
- Replies (`/post/[id]`), optimistic likes, abuse reporting, owner delete (cleans up storage object)
- Profiles (`/profile/[ghostName]`) with bio edit, avatar upload, and Follow/Unfollow
- Live **1:1 DMs** (`/messages`) and real-time notifications (`/notifications`)

## Setup (Free Tier)
1. Create a free project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** and run [`supabase/schema.sql`](./supabase/schema.sql).
3. In Supabase **Authentication → Providers**, enable **Google** and add your local/Vercel redirect URL.
4. Copy `.env.example` to `.env.local` and fill in `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
5. Run locally:
   ```bash
   npm install
   npm run dev
   ```

## Deploy
Push this folder as its own GitHub repo and import it into Vercel with the same two `NEXT_PUBLIC_SUPABASE_*` env vars. Your original v1 Firebase deployment remains completely untouched.
