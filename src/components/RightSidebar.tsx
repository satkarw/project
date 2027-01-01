"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Hash, Sparkles } from "lucide-react";
import { useApp } from "./AppProvider";
import { Avatar } from "./Avatar";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { sendPushEvent } from "@/lib/push";
import type { Profile } from "@/lib/supabase/types";
import { getTrendingTags } from "@/lib/utils";

export function RightSidebar() {
  const { user, openAuthModal, toast } = useApp();
  const [trending, setTrending] = useState<Array<{ tag: string; count: number }>>([]);
  const [suggested, setSuggested] = useState<Profile[]>([]);
  const [followedIds, setFollowedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const load = async () => {
      const [{ data: recentPosts }, { data: profiles }] = await Promise.all([
        supabase
          .from("posts_public")
          .select("body")
          .is("parent_id", null)
          .order("created_at", { ascending: false })
          .limit(40),
        supabase
          .from("profiles")
          .select("id, ghost_name, bio, avatar_url, created_at")
          .order("created_at", { ascending: false })
          .limit(12),
      ]);

      setTrending(
        getTrendingTags(((recentPosts ?? []) as Array<{ body: string }>).map((p) => p.body), 6),
      );

      let followingSet = new Set<string>();
      if (user) {
        const { data: fRows } = await supabase
          .from("follows")
          .select("following_id")
          .eq("follower_id", user.id);
        followingSet = new Set((fRows ?? []).map((f) => f.following_id));
      }

      const candidates = ((profiles ?? []) as Profile[])
        .filter((p) => p.id !== user?.id && !followingSet.has(p.id))
        .slice(0, 4);
      setSuggested(candidates);
    };

    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [user]);

  const handleFollow = async (target: Profile) => {
    if (!user) {
      openAuthModal();
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const isNow = !followedIds.has(target.id);
    setFollowedIds((prev) => {
      const next = new Set(prev);
      if (isNow) next.add(target.id);
      else next.delete(target.id);
      return next;
    });

    if (isNow) {
      await supabase.from("follows").insert({ follower_id: user.id, following_id: target.id });
      const { data: notif } = await supabase
        .from("notifications")
        .insert({
          user_id: target.id,
          actor_id: user.id,
          type: "follow",
        })
        .select("id")
        .single();
      if (notif?.id) sendPushEvent("notification", notif.id);
      toast(`Following @${target.ghost_name}`);
    } else {
      await supabase
        .from("follows")
        .delete()
        .eq("follower_id", user.id)
        .eq("following_id", target.id);
    }
  };

  if (trending.length === 0 && suggested.length === 0) return null;

  return (
    <aside className="hidden lg:flex flex-col gap-4 w-64 shrink-0 pl-5 py-5 sticky top-0 h-dvh overflow-y-auto no-scrollbar">
      {trending.length > 0 && (
        <section className="rounded-2xl border border-neutral-800 bg-neutral-950/80 p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-400 mb-3">
            <Hash className="h-3.5 w-3.5" />
            Trending
          </div>
          <div className="space-y-2">
            {trending.map(({ tag, count }) => (
              <Link
                key={tag}
                href={`/explore?q=${encodeURIComponent(`#${tag}`)}`}
                className="flex items-center justify-between rounded-lg px-2 py-1.5 text-sm hover:bg-neutral-900 transition"
              >
                <span className="font-medium text-neutral-200 truncate">#{tag}</span>
                <span className="text-xs text-neutral-600 shrink-0">{count}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {suggested.length > 0 && (
        <section className="rounded-2xl border border-neutral-800 bg-neutral-950/80 p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-400 mb-3">
            <Sparkles className="h-3.5 w-3.5" />
            Who to follow
          </div>
          <div className="space-y-3">
            {suggested.map((p) => {
              const followed = followedIds.has(p.id);
              return (
                <div key={p.id} className="flex items-center gap-2.5">
                  <Link href={`/profile/${p.ghost_name}`} className="shrink-0">
                    <Avatar src={p.avatar_url} alt={p.ghost_name} size="sm" />
                  </Link>
                  <Link
                    href={`/profile/${p.ghost_name}`}
                    className="flex-1 min-w-0 text-sm font-medium text-white hover:underline truncate"
                  >
                    @{p.ghost_name}
                  </Link>
                  <button
                    onClick={() => void handleFollow(p)}
                    className={
                      followed
                        ? "rounded-lg border border-neutral-700 px-2.5 py-1 text-[11px] font-medium text-neutral-300 cursor-pointer"
                        : "rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-black hover:bg-neutral-200 transition cursor-pointer"
                    }
                  >
                    {followed ? "Following" : "Follow"}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </aside>
  );
}
