"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowUp, Ghost } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useApp } from "@/components/AppProvider";
import { PostComposer } from "@/components/PostComposer";
import { PostCard } from "@/components/PostCard";
import { SkeletonCard } from "@/components/SkeletonCard";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { FeedPost } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 20;

export default function HomePage() {
  const { user, openAuthModal, configured } = useApp();
  const [tab, setTab] = useState<"all" | "following">("all");
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [loading, setLoading] = useState(configured);
  const [hasMore, setHasMore] = useState(false);
  const [pendingNew, setPendingNew] = useState(0);

  const loadPosts = useCallback(
    async (reset = true) => {
      const supabase = getSupabaseBrowser();
      if (!supabase) {
        setLoading(false);
        return;
      }

      if (reset) setLoading(true);
      const offset = reset ? 0 : posts.length;

      let query = supabase
        .from("posts_public")
        .select("*")
        .is("parent_id", null)
        .order("created_at", { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1);

      if (tab === "following") {
        if (!user) {
          setPosts([]);
          setHasMore(false);
          setLoading(false);
          return;
        }
        const { data: follows } = await supabase
          .from("follows")
          .select("following_id")
          .eq("follower_id", user.id);
        const ids = (follows ?? []).map((f) => f.following_id);
        if (ids.length === 0) {
          setPosts([]);
          setHasMore(false);
          setLoading(false);
          return;
        }
        query = query.in("author_id", ids).eq("is_anonymous", false);
      }

      const { data } = await query;
      const next = (data ?? []) as FeedPost[];
      setPosts((prev) => (reset ? next : [...prev, ...next]));
      setHasMore(next.length === PAGE_SIZE);
      if (reset) setPendingNew(0);
      setLoading(false);
    },
    [tab, user, posts.length],
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void loadPosts(true);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, user?.id]);

  // Live "New posts" pill when someone else publishes a top-level post
  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase || tab !== "all") return;
    const channel = supabase
      .channel("feed:new-posts")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "posts" },
        (payload) => {
          const row = payload.new as { parent_id?: string | null; author_id?: string };
          if (!row.parent_id && row.author_id !== user?.id) {
            setPendingNew((c) => c + 1);
          }
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [tab, user?.id]);

  return (
    <div>
      {/* Sticky header with For You / Following tabs */}
      <header className="sticky top-0 z-30 border-b border-neutral-800 bg-black/85 backdrop-blur">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2 font-semibold text-lg tracking-tight">
            <Ghost className="h-5 w-5" />
            GhostPost
          </div>
          {!user && (
            <button
              onClick={openAuthModal}
              className="rounded-xl border border-neutral-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-neutral-900 transition cursor-pointer"
            >
              Sign in
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 text-sm">
          {(["all", "following"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn(
                "py-2.5 font-medium transition relative cursor-pointer",
                tab === t ? "text-white" : "text-neutral-500 hover:text-neutral-300",
              )}
            >
              {t === "all" ? "For You" : "Following"}
              {tab === t && (
                <span className="absolute inset-x-10 bottom-0 h-0.5 rounded-full bg-white" />
              )}
            </button>
          ))}
        </div>
      </header>

      <PostComposer onPosted={() => void loadPosts(true)} />

      <AnimatePresence>
        {pendingNew > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            className="sticky top-[102px] z-20 flex justify-center pt-3 pointer-events-none"
          >
            <button
              onClick={() => {
                window.scrollTo({ top: 0, behavior: "smooth" });
                void loadPosts(true);
              }}
              className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-xs font-semibold text-black shadow-xl hover:bg-neutral-200 active:scale-95 transition cursor-pointer"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              {pendingNew} new {pendingNew === 1 ? "post" : "posts"}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="p-3 sm:p-4 space-y-3">
        {loading ? (
          <>
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </>
        ) : posts.length === 0 ? (
          <div className="rounded-2xl border border-neutral-800 bg-neutral-950 p-10 text-center text-sm text-neutral-400">
            {tab === "following"
              ? "Follow someone to see their non-anonymous posts here."
              : configured
                ? "No posts yet. Drop the first ghost thought."
                : "Connect Supabase to start posting and seeing the live feed."}
          </div>
        ) : (
          posts.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              onDeleted={(id) => setPosts((prev) => prev.filter((p) => p.id !== id))}
            />
          ))
        )}

        {hasMore && !loading && (
          <button
            onClick={() => void loadPosts(false)}
            className="w-full rounded-xl border border-neutral-800 py-2.5 text-sm text-neutral-300 hover:bg-neutral-950 hover:text-white transition cursor-pointer"
          >
            Load more
          </button>
        )}
      </div>
    </div>
  );
}
