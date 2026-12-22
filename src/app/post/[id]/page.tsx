"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PostCard } from "@/components/PostCard";
import { PostComposer } from "@/components/PostComposer";
import { SkeletonCard } from "@/components/SkeletonCard";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { FeedPost } from "@/lib/supabase/types";

export default function PostDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [post, setPost] = useState<FeedPost | null>(null);
  const [replies, setReplies] = useState<FeedPost[]>([]);
  const [loading, setLoading] = useState(true);

  const loadThread = useCallback(async () => {
    const supabase = getSupabaseBrowser();
    if (!supabase || !id) {
      setLoading(false);
      return;
    }

    const [{ data: mainPost }, { data: replyRows }] = await Promise.all([
      supabase.from("posts_public").select("*").eq("id", id).maybeSingle(),
      supabase
        .from("posts_public")
        .select("*")
        .eq("parent_id", id)
        .order("created_at", { ascending: true }),
    ]);

    setPost((mainPost as FeedPost) ?? null);
    setReplies((replyRows ?? []) as FeedPost[]);
    setLoading(false);
  }, [id]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadThread();
    }, 0);
    return () => clearTimeout(t);
  }, [loadThread]);

  return (
    <div>
      <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-neutral-800 bg-black/85 px-4 py-3 backdrop-blur">
        <button
          onClick={() => router.back()}
          aria-label="Back"
          className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <h1 className="font-semibold text-base">Post</h1>
      </header>

      <div className="p-3 sm:p-4">
        {loading ? (
          <SkeletonCard />
        ) : !post ? (
          <div className="rounded-2xl border border-neutral-800 bg-neutral-950 p-10 text-center text-sm text-neutral-400">
            Post not found or was deleted.
          </div>
        ) : (
          <PostCard
            post={post}
            disableLink
            onDeleted={() => router.push("/")}
          />
        )}
      </div>

      {post && (
        <>
          <PostComposer
            parentId={post.id}
            placeholder="Write a reply..."
            onPosted={() => void loadThread()}
          />

          <div className="p-3 sm:p-4 space-y-3">
            {replies.length === 0 ? (
              <p className="text-center text-xs text-neutral-500 py-6">
                No replies yet. Be the first.
              </p>
            ) : (
              replies.map((reply) => (
                <PostCard
                  key={reply.id}
                  post={reply}
                  onDeleted={(replyId) =>
                    setReplies((prev) => prev.filter((r) => r.id !== replyId))
                  }
                />
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
