"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bookmark,
  Heart,
  Loader2,
  MessageSquare,
  Pencil,
  Pin,
  Repeat2,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import { SpotlightCard } from "./SpotlightCard";
import { Avatar } from "./Avatar";
import { ImageLightbox } from "./ImageLightbox";
import { LazyImage } from "./LazyImage";
import { PostText } from "./PostText";
import { ShareModal } from "./ShareModal";
import { useApp } from "./AppProvider";
import { getSupabaseBrowser } from "@/lib/supabase/client";
import { sendPushEvent } from "@/lib/push";
import type { FeedPost, Profile } from "@/lib/supabase/types";
import { cn, formatRelativeTime } from "@/lib/utils";

interface PostCardProps {
  post: FeedPost;
  onDeleted?: (postId: string) => void;
  disableLink?: boolean;
  isPinned?: boolean;
  onTogglePin?: (postId: string) => void;
}

export function PostCard({ post, onDeleted, disableLink, isPinned, onTogglePin }: PostCardProps) {
  const router = useRouter();
  const { user, openAuthModal, toast } = useApp();
  const [body, setBody] = useState(post.body);
  const [editedAt, setEditedAt] = useState(post.edited_at ?? null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(post.body);
  const [savingEdit, setSavingEdit] = useState(false);

  const [liked, setLiked] = useState(post.liked_by_me);
  const [likeCount, setLikeCount] = useState(post.like_count);
  const [reposted, setReposted] = useState(Boolean(post.reposted_by_me));
  const [repostCount, setRepostCount] = useState(post.repost_count ?? 0);
  const [bookmarked, setBookmarked] = useState(Boolean(post.bookmarked_by_me));
  const [deleting, setDeleting] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [likesModalOpen, setLikesModalOpen] = useState(false);
  const [likers, setLikers] = useState<Profile[]>([]);
  const [loadingLikers, setLoadingLikers] = useState(false);

  const openLikesModal = async () => {
    if (likeCount <= 0) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;
    setLikesModalOpen(true);
    setLoadingLikers(true);
    const { data: likeRows } = await supabase
      .from("likes")
      .select("user_id")
      .eq("post_id", post.id)
      .limit(50);
    const ids = (likeRows ?? []).map((r) => r.user_id);
    if (ids.length === 0) {
      setLikers([]);
    } else {
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, ghost_name, bio, avatar_url, created_at")
        .in("id", ids);
      setLikers((profs ?? []) as Profile[]);
    }
    setLoadingLikers(false);
  };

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
        const { data: notif } = await supabase
          .from("notifications")
          .insert({
            user_id: post.author_id,
            actor_id: user.id,
            type: "like",
            post_id: post.id,
          })
          .select("id")
          .single();
        if (notif?.id) sendPushEvent("notification", notif.id);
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

  const handleRepost = async () => {
    if (!user) {
      openAuthModal();
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const next = !reposted;
    setReposted(next);
    setRepostCount((c) => c + (next ? 1 : -1));

    const { error } = next
      ? await supabase.from("reposts").insert({ user_id: user.id, post_id: post.id })
      : await supabase.from("reposts").delete().eq("user_id", user.id).eq("post_id", post.id);

    if (error) {
      setReposted(!next);
      setRepostCount((c) => c + (next ? -1 : 1));
      toast("Run PENDING_SQL.md migration to enable reposts", "error");
      return;
    }

    if (next) {
      toast("Reposted");
      if (post.author_id && post.author_id !== user.id) {
        const { data: notif } = await supabase
          .from("notifications")
          .insert({
            user_id: post.author_id,
            actor_id: user.id,
            type: "repost",
            post_id: post.id,
          })
          .select("id")
          .single();
        if (notif?.id) sendPushEvent("notification", notif.id);
      }
    }
  };

  const handleBookmark = async () => {
    if (!user) {
      openAuthModal();
      return;
    }
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    const next = !bookmarked;
    setBookmarked(next);

    const { error } = next
      ? await supabase.from("bookmarks").insert({ user_id: user.id, post_id: post.id })
      : await supabase.from("bookmarks").delete().eq("user_id", user.id).eq("post_id", post.id);

    if (error) {
      setBookmarked(!next);
      toast("Run PENDING_SQL.md migration to enable bookmarks", "error");
      return;
    }
    toast(next ? "Saved to bookmarks" : "Removed from bookmarks", "info");
  };

  const handleSaveEdit = async () => {
    const trimmed = draft.trim();
    if (!user || !post.is_owner || !trimmed || savingEdit) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setSavingEdit(true);
    const now = new Date().toISOString();
    const { error } = await supabase
      .from("posts")
      .update({ body: trimmed, edited_at: now })
      .eq("id", post.id);
    setSavingEdit(false);

    if (error) {
      toast("Run PENDING_SQL.md migration to enable editing", "error");
      return;
    }
    setBody(trimmed);
    setEditedAt(now);
    setEditing(false);
    toast("Post updated");
  };

  const handleDelete = async () => {
    if (!user || !post.is_owner || deleting) return;
    if (!confirm("Delete this post?")) return;
    const supabase = getSupabaseBrowser();
    if (!supabase) return;

    setDeleting(true);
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

  return (
    <>
      <motion.div
        layout
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
      >
        <SpotlightCard className="p-4">
          {isPinned && (
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-neutral-400">
              <Pin className="h-3 w-3" />
              Pinned
            </div>
          )}
          <div className="flex gap-3">
            {post.is_anonymous ? (
              <Avatar anonymous alt="Anonymous Ghost" />
            ) : (
              <Link href={`/profile/${post.author_ghost_name}`} className="shrink-0">
                <Avatar src={post.author_avatar_url} alt={post.author_ghost_name} />
              </Link>
            )}

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  {post.is_anonymous ? (
                    <span className="font-semibold text-neutral-200 truncate">
                      Anonymous Ghost
                    </span>
                  ) : (
                    <Link
                      href={`/profile/${post.author_ghost_name}`}
                      className="font-semibold text-white hover:underline truncate"
                    >
                      {post.author_ghost_name}
                    </Link>
                  )}
                  <span className="text-xs text-neutral-500 shrink-0">
                    {formatRelativeTime(post.created_at)}
                  </span>
                  {editedAt && (
                    <span className="text-[11px] text-neutral-600 shrink-0">(edited)</span>
                  )}
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  {post.is_owner && (
                    <>
                      {onTogglePin && !post.is_anonymous && !post.parent_id && (
                        <button
                          onClick={() => onTogglePin(post.id)}
                          title={isPinned ? "Unpin post" : "Pin to profile"}
                          aria-label={isPinned ? "Unpin post" : "Pin to profile"}
                          className={cn(
                            "rounded-lg p-1.5 transition cursor-pointer",
                            isPinned
                              ? "text-white hover:bg-neutral-900"
                              : "text-neutral-500 hover:bg-neutral-900 hover:text-white",
                          )}
                        >
                          <Pin className={cn("h-3.5 w-3.5", isPinned && "fill-current")} />
                        </button>
                      )}
                      <button
                        onClick={() => {
                          setDraft(body);
                          setEditing((v) => !v);
                        }}
                        title="Edit post"
                        aria-label="Edit post"
                        className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-900 hover:text-white transition cursor-pointer"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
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
                    </>
                  )}
                </div>
              </div>

              {editing ? (
                <div className="mt-2 space-y-2">
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    maxLength={1000}
                    rows={3}
                    className="w-full rounded-xl border border-neutral-700 bg-black px-3 py-2 text-sm text-white focus:border-white focus:outline-none"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void handleSaveEdit()}
                      disabled={savingEdit || !draft.trim()}
                      className="flex items-center gap-1 rounded-lg bg-white px-3 py-1 text-xs font-semibold text-black disabled:opacity-50 cursor-pointer"
                    >
                      {savingEdit && <Loader2 className="h-3 w-3 animate-spin" />}
                      Save
                    </button>
                    <button
                      onClick={() => setEditing(false)}
                      className="rounded-lg border border-neutral-700 px-3 py-1 text-xs text-neutral-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : disableLink ? (
                <PostText
                  text={body}
                  className="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-neutral-100"
                />
              ) : (
                <div
                  role="link"
                  tabIndex={0}
                  onClick={() => router.push(`/post/${post.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      router.push(`/post/${post.id}`);
                    }
                  }}
                  className="block mt-2 cursor-pointer"
                >
                  <PostText
                    text={body}
                    className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-neutral-100"
                  />
                </div>
              )}

              {post.image_url && (
                <button
                  type="button"
                  onClick={() => setLightboxSrc(post.image_url)}
                  className="mt-3 flex w-full justify-center overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950 cursor-zoom-in"
                >
                  <LazyImage
                    src={post.image_url}
                    alt="Post attachment"
                    className="max-h-[460px] w-auto max-w-full object-contain"
                  />
                </button>
              )}

              <div className="mt-3 flex items-center gap-4 sm:gap-5 pt-2 border-t border-neutral-900">
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => void handleLike()}
                    aria-label={liked ? "Unlike" : "Like"}
                    className={cn(
                      "flex items-center text-xs transition active:scale-90 cursor-pointer",
                      liked ? "text-rose-400" : "text-neutral-500 hover:text-rose-400",
                    )}
                  >
                    <Heart className={cn("h-4 w-4", liked && "fill-current")} />
                  </button>
                  {likeCount > 0 && (
                    <button
                      onClick={() => void openLikesModal()}
                      title="See who liked"
                      className="text-xs text-neutral-500 hover:text-white hover:underline tabular-nums cursor-pointer"
                    >
                      {likeCount}
                    </button>
                  )}
                </div>

                <Link
                  href={`/post/${post.id}`}
                  aria-label="Reply"
                  className="flex items-center gap-1.5 text-xs text-neutral-500 hover:text-white transition active:scale-95"
                >
                  <MessageSquare className="h-4 w-4" />
                  <span>{post.reply_count > 0 ? post.reply_count : ""}</span>
                </Link>

                <button
                  onClick={() => void handleRepost()}
                  aria-label={reposted ? "Undo repost" : "Repost"}
                  className={cn(
                    "flex items-center gap-1.5 text-xs transition active:scale-95 cursor-pointer",
                    reposted ? "text-emerald-400" : "text-neutral-500 hover:text-emerald-400",
                  )}
                >
                  <Repeat2 className="h-4 w-4" />
                  <span>{repostCount > 0 ? repostCount : ""}</span>
                </button>

                <div className="ml-auto flex items-center gap-3">
                  <button
                    onClick={() => void handleBookmark()}
                    title={bookmarked ? "Remove bookmark" : "Bookmark"}
                    aria-label={bookmarked ? "Remove bookmark" : "Bookmark"}
                    className={cn(
                      "transition active:scale-95 cursor-pointer",
                      bookmarked ? "text-amber-300" : "text-neutral-500 hover:text-amber-300",
                    )}
                  >
                    <Bookmark className={cn("h-4 w-4", bookmarked && "fill-current")} />
                  </button>

                  <button
                    onClick={() => setShareOpen(true)}
                    title="Share post"
                    aria-label="Share post"
                    className="text-neutral-500 hover:text-white transition active:scale-95 cursor-pointer"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </SpotlightCard>
      </motion.div>

      <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />

      <ShareModal
        open={shareOpen}
        postId={post.id}
        postPreview={body}
        onClose={() => setShareOpen(false)}
      />

      {/* Who liked modal */}
      <AnimatePresence>
        {likesModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setLikesModalOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
                <h2 className="font-semibold text-sm">Liked by</h2>
                <button
                  onClick={() => setLikesModalOpen(false)}
                  aria-label="Close"
                  className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-900 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="max-h-72 overflow-y-auto no-scrollbar divide-y divide-neutral-900">
                {loadingLikers ? (
                  <div className="flex justify-center py-8 text-neutral-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                  </div>
                ) : likers.length === 0 ? (
                  <p className="py-8 text-center text-sm text-neutral-500">No likes yet.</p>
                ) : (
                  likers.map((p) => (
                    <Link
                      key={p.id}
                      href={`/profile/${p.ghost_name}`}
                      onClick={() => setLikesModalOpen(false)}
                      className="flex items-center gap-3 px-4 py-2.5 hover:bg-neutral-900/60 transition"
                    >
                      <Avatar src={p.avatar_url} alt={p.ghost_name} size="sm" />
                      <span className="text-sm font-medium text-white truncate">
                        {p.ghost_name}
                      </span>
                    </Link>
                  ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
