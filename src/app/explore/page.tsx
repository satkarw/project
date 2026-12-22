"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Hash, Search, X } from "lucide-react";
import { PostCard } from "@/components/PostCard";
import { Avatar } from "@/components/Avatar";
import { SkeletonCard } from "@/components/SkeletonCard";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { FeedPost, Profile } from "@/lib/supabase/types";
import { cn, getTrendingTags } from "@/lib/utils";

function ExploreInner() {
  const params = useSearchParams();
  const router = useRouter();
  const initialQ = params.get("q") ?? "";

  const [query, setQuery] = useState(initialQ);
  const [tab, setTab] = useState<"posts" | "ghosts">("posts");
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [ghosts, setGhosts] = useState<Profile[]>([]);
  const [trending, setTrending] = useState<Array<{ tag: string; count: number }>>([]);
  const [loading, setLoading] = useState(true);

  const runSearch = useCallback(async (q: string) => {
    const supabase = getSupabaseBrowser();
    if (!supabase) {
      setLoading(false);
      return;
    }

    setLoading(true);
    const trimmed = q.trim();

    if (!trimmed) {
      const [{ data: recentPosts }, { data: recentGhosts }] = await Promise.all([
        supabase
          .from("posts_public")
          .select("*")
          .is("parent_id", null)
          .order("created_at", { ascending: false })
          .limit(30),
        supabase
          .from("profiles")
          .select("id, ghost_name, bio, avatar_url, created_at")
          .order("created_at", { ascending: false })
          .limit(20),
      ]);
      const pList = (recentPosts ?? []) as FeedPost[];
      setPosts(pList);
      setGhosts((recentGhosts ?? []) as Profile[]);
      setTrending(getTrendingTags(pList.map((p) => p.body)));
    } else {
      const ghostTerm = trimmed.replace(/^@/, "");
      const [{ data: foundPosts }, { data: foundGhosts }] = await Promise.all([
        supabase
          .from("posts_public")
          .select("*")
          .is("parent_id", null)
          .ilike("body", `%${trimmed}%`)
          .order("created_at", { ascending: false })
          .limit(30),
        supabase
          .from("profiles")
          .select("id, ghost_name, bio, avatar_url, created_at")
          .ilike("ghost_name", `%${ghostTerm}%`)
          .limit(20),
      ]);
      setPosts((foundPosts ?? []) as FeedPost[]);
      setGhosts((foundGhosts ?? []) as Profile[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(initialQ);
      void runSearch(initialQ);
    }, 0);
    return () => clearTimeout(t);
  }, [initialQ, runSearch]);

  const submitSearch = (nextQ: string) => {
    setQuery(nextQ);
    const url = nextQ.trim()
      ? `/explore?q=${encodeURIComponent(nextQ.trim())}`
      : "/explore";
    router.replace(url);
    void runSearch(nextQ);
  };

  return (
    <div>
      <header className="sticky top-0 z-30 border-b border-neutral-800 bg-black/85 backdrop-blur">
        <div className="px-4 py-3">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitSearch(query);
            }}
            className="flex items-center gap-2 rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2 focus-within:border-neutral-600 transition"
          >
            <Search className="h-4 w-4 text-neutral-500 shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search posts, #hashtags, or @ghosts..."
              className="w-full bg-transparent text-sm text-white placeholder-neutral-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => submitSearch("")}
                aria-label="Clear search"
                className="text-neutral-500 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </form>
        </div>

        <div className="grid grid-cols-2 text-sm">
          {(["posts", "ghosts"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn(
                "py-2.5 font-medium transition relative cursor-pointer capitalize",
                tab === t ? "text-white" : "text-neutral-500 hover:text-neutral-300",
              )}
            >
              {t}
              {tab === t && (
                <span className="absolute inset-x-10 bottom-0 h-0.5 rounded-full bg-white" />
              )}
            </button>
          ))}
        </div>
      </header>

      {/* Trending hashtag chips */}
      {trending.length > 0 && !initialQ && tab === "posts" && (
        <div className="border-b border-neutral-900 px-4 py-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
          <Hash className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
          {trending.map(({ tag, count }) => (
            <button
              key={tag}
              onClick={() => submitSearch(`#${tag}`)}
              className="shrink-0 rounded-full border border-neutral-800 bg-neutral-950 px-3 py-1 text-xs text-neutral-300 hover:border-neutral-600 hover:text-white transition cursor-pointer"
            >
              #{tag} <span className="text-neutral-600">{count}</span>
            </button>
          ))}
        </div>
      )}

      <div className="p-3 sm:p-4 space-y-3">
        {loading ? (
          <>
            <SkeletonCard />
            <SkeletonCard />
          </>
        ) : tab === "posts" ? (
          posts.length === 0 ? (
            <p className="py-12 text-center text-sm text-neutral-500">
              No posts matched {initialQ ? `"${initialQ}"` : "yet"}.
            </p>
          ) : (
            posts.map((post) => (
              <PostCard
                key={post.id}
                post={post}
                onDeleted={(id) => setPosts((prev) => prev.filter((p) => p.id !== id))}
              />
            ))
          )
        ) : ghosts.length === 0 ? (
          <p className="py-12 text-center text-sm text-neutral-500">
            No ghosts matched {initialQ ? `"${initialQ}"` : "yet"}.
          </p>
        ) : (
          <div className="space-y-2">
            {ghosts.map((g) => (
              <Link
                key={g.id}
                href={`/profile/${g.ghost_name}`}
                className="flex items-center gap-3 rounded-2xl border border-neutral-800 bg-neutral-950/90 p-3.5 hover:border-neutral-700 transition"
              >
                <Avatar src={g.avatar_url} alt={g.ghost_name} />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-sm text-white truncate">@{g.ghost_name}</p>
                  {g.bio && (
                    <p className="text-xs text-neutral-400 truncate mt-0.5">{g.bio}</p>
                  )}
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function ExplorePage() {
  return (
    <Suspense
      fallback={
        <div className="p-4 space-y-3">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      }
    >
      <ExploreInner />
    </Suspense>
  );
}
