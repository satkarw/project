"use client";

import { useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { Flag, Heart, Loader2, MessageSquare, Share2, Trash2 } from "lucide-react";
import { SpotlightCard } from "./SpotlightCard";
import { Avatar } from "./Avatar";
import { ImageLightbox } from "./ImageLightbox";
import { useApp } from "./AppProvider";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import type { FeedPost } from "@/lib/supabase/types";
import { cn, formatRelativeTime } from "@/lib/utils";

interface PostCardProps {
  post: FeedPost;
  onDeleted?: (postId: string) => void;
  disableLink?: boolean;
}

export function PostCard({ post, onDeleted, disableLink }: PostCardProps) {
  const { user, openAuthModal, toast } = useApp();
  const [liked, setLiked] = useState(post.liked_by_me);
  const [likeCount, setLikeCount] = useState(post.like_count);
  const [reported, setReported] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const handleLike = async () => {
    if (!user) {
      openAuthModal();
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const nextLiked = !liked;
    setLiked(nextLiked);
    setLikeCount((c) => c + (nextLiked ? 1 : -1));

    if (nextLiked) {
      const { error } = await supabase.from("likes").insert({
        user_id: user.id,
        post_id: post.id,
      });
      if (error) {
        setLiked(!nextLiked);
        setLikeCount((c) => c - 1);
        toast("Could not like post", "error");
        return;
      }
      if (post.author_id && post.author_id !== user.id) {
        await supabase.from("notifications").insert({
          user_id: post.author_id,
          actor_id: user.id,
          type: "like",
          post_id: post.id,
        });
      }
    } else {
      const { error } = await supabase
        .from("likes")
        .delete()
        .eq("user_id", user.id)
        .eq("post_id", post.id);
      if (error) {
        setLiked(!nextLiked);
        setLikeCount((c) => c + 1);
        toast("Could not unlike post", "error");
      }
    }
  };

  const handleDelete = async () => {
    if (!user || !post.is_owner || deleting) return;
    if (!confirm("Delete this post?")) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setDeleting(true);
    // Remove uploaded media file if stored in our media bucket
    if (post.image_url?.includes("/storage/v1/object/public/media/")) {
      const storagePath = post.image_url.split("/storage/v1/object/public/media/")[1];
      if (storagePath) await supabase.storage.from("media").remove([storagePath]);
    }

    const { error } = await supabase.from("posts").delete().eq("id", post.id);
    setDeleting(false);
    if (error) {
      toast("Could not delete post", "error");
      return;
    }
    toast("Post deleted");
    onDeleted?.(post.id);
  };

  const handleReport = async () => {
    if (!user) {
      openAuthModal();
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase || reported) return;
    const { error } = await supabase.from("reports").insert({
      reporter_id: user.id,
      post_id: post.id,
      reason: "user_report",
    });
    if (error) {
      toast("Could not submit report", "error");
      return;
    }
    setReported(true);
    toast("Post reported", "info");
  };

  const handleShare = async () => {
    const url = `${window.location.origin}/post/${post.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast("Link copied");
    } catch {
      toast("Could not copy link", "error");
    }
  };

  return (
    <>
      <motion.div
        layout
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
      >
        <SpotlightCard className="p-4">
          <div className="flex gap-3">
            {post.is_anonymous ? (
              <Avatar anonymous alt="Anonymous Ghost" />
            ) : (
              <Link href={`/profile/${post.author_ghost_name}`}>
                <Avatar src={post.author_avatar_url} alt={post.author_ghost_name} />
              </Link>
            )}

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {post.is_anonymous ? (
                    <span className="font-semibold text-neutral-200 truncate">
                      Anonymous Ghost
                    </span>
                  ) : (
                    <Link
                      href={`/profile/${post.author_ghost_name}`}
                      className="font-semibold text-white hover:underline truncate"
                    >
                      @{post.author_ghost_name}
                    </Link>
                  )}
                  <span className="text-xs text-neutral-500 shrink-0">
                    {formatRelativeTime(post.created_at)}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {post.is_owner ? (
                    <button
                      onClick={() => void handleDelete()}
                      disabled={deleting}
                      title="Delete post"
                      aria-label="Delete post"
                      className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-900 hover:text-red-400 transition disabled:opacity-50 cursor-pointer"
                    >
                      {deleting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Trash2 className="h-4 w-4" />
                      )}
                    </button>
                  ) : (
                    <button
                      onClick={() => void handleReport()}
                      title={reported ? "Reported" : "Report post"}
                      aria-label="Report post"
                      className={cn(
                        "rounded-lg p-1.5 transition cursor-pointer",
                        reported
                          ? "text-amber-400"
                          : "text-neutral-600 hover:bg-neutral-900 hover:text-amber-400",
                      )}
                    >
                      <Flag className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {disableLink ? (
                <p className="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-neutral-100">
                  {post.body}
                </p>
              ) : (
                <Link href={`/post/${post.id}`} className="block mt-2">
                  <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-neutral-100">
                    {post.body}
                  </p>
                </Link>
              )}

              {post.image_url && (
                <button
                  type="button"
                  onClick={() => setLightboxSrc(post.image_url)}
                  className="mt-3 block w-full overflow-hidden rounded-xl border border-neutral-800 cursor-zoom-in"
                >
                  <img
                    src={post.image_url}
                    alt="Post attachment"
                    loading="lazy"
                    className="max-h-[420px] w-full object-cover"
                  />
                </button>
              )}

              <div className="mt-3 flex items-center gap-5 pt-2 border-t border-neutral-900">
                <button
                  onClick={() => void handleLike()}
                  aria-label={liked ? "Unlike" : "Like"}
                  className={cn(
                    "flex items-center gap-1.5 text-xs transition cursor-pointer",
                    liked ? "text-rose-400" : "text-neutral-500 hover:text-rose-400",
                  )}
                >
                  <Heart className={cn("h-4 w-4", liked && "fill-current")} />
                  <span>{likeCount > 0 ? likeCount : ""}</span>
                </button>

                <Link
                  href={`/post/${post.id}`}
                  className="flex items-center gap-1.5 text-xs text-neutral-500 hover:text-white transition"
                >
                  <MessageSquare className="h-4 w-4" />
                  <span>{post.reply_count > 0 ? post.reply_count : ""}</span>
                </Link>

                <button
                  onClick={() => void handleShare()}
                  title="Copy link"
                  aria-label="Copy link"
                  className="ml-auto flex items-center gap-1.5 text-xs text-neutral-500 hover:text-white transition cursor-pointer"
                >
                  <Share2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </SpotlightCard>
      </motion.div>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />
    </>
  );
}
